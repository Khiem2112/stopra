"""PostGIS candidate lookup and isolated, audited tourism-content publication."""

import json
from typing import Any

from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from app.repositories.trip_repository import _decode_json_field
from app.schemas.tourism import TourismMetadata, TourismPlace

_PLACE_COLUMNS = """
    p.id, p.name, ST_Y(p.location::geometry) AS lat, ST_X(p.location::geometry) AS lng,
    nullif(concat_ws(', ', p.house_number, p.street, p.ward, p.district), '') AS address,
    p.data_source, p.osm_type, p.osm_id, c.published,
    COALESCE((SELECT jsonb_agg(jsonb_build_object(
        'source', s.source, 'source_id', s.source_id, 'release', s.source_release,
        'licenses', (SELECT string_agg(DISTINCT entry->>'license', ', ')
                     FROM jsonb_array_elements(CASE
                         WHEN jsonb_typeof(s.properties->'sources') = 'array'
                         THEN s.properties->'sources' ELSE '[]'::jsonb END) entry)))
        FROM place_sources s WHERE s.place_id = p.id), '[]') AS provenance
"""


def _to_place(row: Any) -> TourismPlace:
    provenance = _decode_json_field(row["provenance"])
    if row["osm_id"] is not None:
        provenance.append({
            "source": "osm", "source_id": f"{row['osm_type']}/{row['osm_id']}",
            "licenses": "ODbL; OpenStreetMap contributors",
        })
    return TourismPlace(
        id=row["id"], name=row["name"], lat=row["lat"], lng=row["lng"],
        address=row["address"], data_source=row["data_source"], provenance=provenance,
        metadata=TourismMetadata.model_validate(_decode_json_field(row["published"])),
    )


class TourismRepository:
    def __init__(self, session: AsyncSession) -> None:
        self.session = session

    async def get_places(self, ids: list[int]) -> list[TourismPlace]:
        rows = (await self.session.execute(text(f"""
            SELECT {_PLACE_COLUMNS} FROM places p JOIN tourism_content c ON c.place_id = p.id
            WHERE p.id = ANY(:ids) AND c.published IS NOT NULL AND NOT c.disabled
        """), {"ids": ids})).mappings().all()
        return [_to_place(row) for row in rows]

    async def candidates(self, start: TourismPlace, limit: int = 30) -> list[TourismPlace]:
        rows = (await self.session.execute(text(f"""
            SELECT {_PLACE_COLUMNS} FROM places p JOIN tourism_content c ON c.place_id = p.id
            WHERE c.published IS NOT NULL AND NOT c.disabled
              AND (c.published->>'in_hcmc')::boolean
              AND ST_DWithin(p.location,
                  ST_SetSRID(ST_MakePoint(:lng, :lat),4326)::geography, 30000)
            ORDER BY p.location <-> ST_SetSRID(ST_MakePoint(:lng, :lat),4326)::geography, p.id
            LIMIT :limit
        """), {"lng": start.lng, "lat": start.lat, "limit": limit})).mappings().all()
        return [_to_place(row) for row in rows]

    async def search(self, query: str) -> list[TourismPlace]:
        rows = (await self.session.execute(text(f"""
            SELECT {_PLACE_COLUMNS} FROM places p JOIN tourism_content c ON c.place_id = p.id
            WHERE c.published IS NOT NULL AND NOT c.disabled
              AND (c.published->>'in_hcmc')::boolean
              AND p.normalized_name LIKE lower(immutable_unaccent(:q)) ESCAPE '\\'
            ORDER BY p.normalized_name, p.id LIMIT 20
        """), {"q": "%" + query.lower().replace("\\", "\\\\").replace("%", "\\%")
               .replace("_", "\\_") + "%"})).mappings().all()
        return [_to_place(row) for row in rows]

    async def content(self, place_id: int) -> dict[str, Any] | None:
        row = (await self.session.execute(text("""
            SELECT * FROM tourism_content WHERE place_id=:place_id
        """), {"place_id": place_id})).mappings().one_or_none()
        if row is None:
            return None
        result = dict(row)
        for key in ("draft", "published"):
            if result[key] is not None:
                result[key] = _decode_json_field(result[key])
        return result

    async def draft(
        self, place_id: int, metadata: TourismMetadata, expected: int, actor: str,
    ) -> bool:
        exists = await self.session.scalar(text("SELECT id FROM places WHERE id=:id"),
                                           {"id": place_id})
        if exists is None:
            return False
        row = (await self.session.execute(text("""
            INSERT INTO tourism_content(place_id,draft,revision,edited_by)
            SELECT :id,CAST(:payload AS jsonb),1,:actor WHERE :expected=0
            ON CONFLICT(place_id) DO UPDATE SET draft=EXCLUDED.draft,
                revision=tourism_content.revision+1, edited_by=:actor, updated_at=now()
            WHERE tourism_content.revision=:expected
            RETURNING revision
        """), {"id": place_id, "payload": metadata.model_dump_json(),
               "actor": actor, "expected": expected})).scalar_one_or_none()
        # Existing records use a CAS update when no INSERT row was selected.
        if row is None and expected > 0:
            row = (await self.session.execute(text("""
                UPDATE tourism_content SET draft=CAST(:payload AS jsonb), revision=revision+1,
                    edited_by=:actor, updated_at=now() WHERE place_id=:id AND revision=:expected
                RETURNING revision
            """), {"id": place_id, "payload": metadata.model_dump_json(),
                   "actor": actor, "expected": expected})).scalar_one_or_none()
        if row is None:
            await self.session.rollback()
            return False
        await self._audit(place_id, row, "draft", metadata.model_dump_json(), actor)
        await self.session.commit()
        return True

    async def publish(self, place_id: int, expected: int, actor: str, suspend: bool) -> bool:
        row = (await self.session.execute(text("""
            UPDATE tourism_content SET published=CASE WHEN :suspend THEN published ELSE draft END,
                disabled=:suspend, revision=revision+1, published_by=:actor, updated_at=now()
            WHERE place_id=:id AND revision=:expected RETURNING revision,draft
        """), {"id": place_id, "expected": expected, "actor": actor,
               "suspend": suspend})).mappings().one_or_none()
        if row is None:
            await self.session.rollback()
            return False
        await self._audit(place_id, row["revision"], "suspend" if suspend else "publish",
                          json.dumps(_decode_json_field(row["draft"])), actor)
        await self.session.commit()
        return True

    async def _audit(self, place_id: int, revision: int, action: str,
                     payload: str, actor: str) -> None:
        await self.session.execute(text("""
            INSERT INTO tourism_revisions(place_id,revision,action,content,actor)
            VALUES(:id,:revision,:action,CAST(:payload AS jsonb),:actor)
        """), {"id": place_id, "revision": revision, "action": action,
               "payload": payload, "actor": actor})

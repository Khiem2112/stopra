"""Owner-scoped immutable snapshots, stable search and revocable public snapshots."""

from __future__ import annotations

import json
from datetime import date, datetime
from typing import Any
from uuid import UUID, uuid4

from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from app.repositories.trip_repository import _decode_json_field
from app.schemas.tourism import DayAlternative, DayPlanRequest


def _record(row: Any) -> dict[str, Any] | None:
    if row is None:
        return None
    result = dict(row)
    for key in ("snapshot", "request_payload", "alternatives"):
        if key in result:
            result[key] = _decode_json_field(result[key])
    return result


class HistoryRepository:
    def __init__(self, session: AsyncSession) -> None:
        self.session = session

    async def store_plan(self, request: DayPlanRequest, alternatives: list[DayAlternative],
                         token_hash: str) -> UUID:
        plan_id = uuid4()
        await self.session.execute(text("""
            INSERT INTO day_plans(id,token_hash,request_payload,alternatives)
            VALUES(:id,:hash,CAST(:request AS jsonb),CAST(:alternatives AS jsonb))
        """), {"id": plan_id, "hash": token_hash, "request": request.model_dump_json(),
               "alternatives": json.dumps([item.model_dump(mode="json") for item in alternatives])})
        await self.session.commit()
        return plan_id

    async def save_plan(self, owner: UUID, name: str, plan_id: UUID, token_hash: str,
                        alternative_id: str) -> dict[str, Any] | None:
        plan = (await self.session.execute(text("""
            SELECT request_payload,alternatives FROM day_plans
            WHERE id=:id AND token_hash=:hash AND expires_at>now()
        """), {"id": plan_id, "hash": token_hash})).mappings().one_or_none()
        decoded = _record(plan)
        if decoded is None:
            return None
        option = next((item for item in decoded["alternatives"] if item["id"] == alternative_id), None)
        if option is None:
            return None
        trip_id = uuid4()
        search_text = " ".join([name, *[visit["place"]["name"] for visit in option["visits"]]])
        await self.session.execute(text("""
            INSERT INTO saved_trips(id,owner_id,name,request_payload,snapshot,search_text)
            VALUES(:id,:owner,:name,CAST(:request AS jsonb),CAST(:snapshot AS jsonb),:search)
        """), {"id": trip_id, "owner": owner, "name": name,
               "request": json.dumps(decoded["request_payload"]),
               "snapshot": json.dumps(option), "search": search_text})
        await self.session.commit()
        return await self.get(owner, trip_id)

    async def get(self, owner: UUID, trip_id: UUID, *, lock: bool = False) -> dict[str, Any] | None:
        query = "SELECT * FROM saved_trips WHERE id=:id AND owner_id=:owner"
        if lock:
            query += " FOR UPDATE"
        row = (await self.session.execute(text(query), {"id": trip_id, "owner": owner}))
        return _record(row.mappings().one_or_none())

    async def list(self, owner: UUID, query: str, from_date: date | None, to_date: date | None,
                   archived: bool, cursor_at: datetime | None, cursor_id: UUID | None,
                   limit: int) -> list[dict[str, Any]]:
        # Dynamic predicates are fixed literals; user values are always bind parameters.
        clauses = ["owner_id=:owner", "archived=:archived"]
        values: dict[str, Any] = {"owner": owner, "archived": archived, "limit": limit + 1}
        if query:
            clauses.append("lower(immutable_unaccent(search_text)) LIKE "
                           "lower(immutable_unaccent(:q)) ESCAPE '\\'")
            values["q"] = "%" + query.replace("\\", "\\\\").replace("%", "\\%") \
                .replace("_", "\\_") + "%"
        if from_date:
            clauses.append("created_at >= (CAST(:from_date AS date) + time '00:00') "
                           "AT TIME ZONE 'Asia/Ho_Chi_Minh'")
            values["from_date"] = from_date
        if to_date:
            clauses.append("created_at < ((CAST(:to_date AS date) + 1) + time '00:00') "
                           "AT TIME ZONE 'Asia/Ho_Chi_Minh'")
            values["to_date"] = to_date
        if cursor_at:
            clauses.append("(created_at,id)<(:cursor_at,:cursor_id)")
            values.update(cursor_at=cursor_at, cursor_id=cursor_id)
        rows = (await self.session.execute(text(
            "SELECT id,name,created_at,updated_at,archived FROM saved_trips WHERE "
            + " AND ".join(clauses) + " ORDER BY created_at DESC,id DESC LIMIT :limit"
        ), values)).mappings().all()
        return [dict(row) for row in rows]

    async def update(self, owner: UUID, trip_id: UUID, name: str | None,
                     archived: bool | None) -> dict[str, Any] | None:
        record = await self.get(owner, trip_id, lock=True)
        if record is None:
            return None
        actual_name = name if name is not None else record["name"]
        search = " ".join([actual_name, *[v["place"]["name"] for v in record["snapshot"]["visits"]]])
        await self.session.execute(text("""
            UPDATE saved_trips SET name=:name,archived=:archived,search_text=:search,updated_at=now()
            WHERE id=:id AND owner_id=:owner
        """), {"id": trip_id, "owner": owner, "name": actual_name, "search": search,
               "archived": record["archived"] if archived is None else archived})
        if archived is True:
            await self.session.execute(text("""
                UPDATE trip_shares SET revoked_at=now() WHERE trip_id=:id AND revoked_at IS NULL
            """), {"id": trip_id})
        await self.session.commit()
        return await self.get(owner, trip_id)

    async def shares(self, owner: UUID, trip_id: UUID) -> list[dict[str, Any]] | None:
        if await self.get(owner, trip_id) is None:
            return None
        rows = (await self.session.execute(text("""
            SELECT id,expires_at,revoked_at,created_at FROM trip_shares
            WHERE trip_id=:id ORDER BY created_at DESC,id DESC
        """), {"id": trip_id})).mappings().all()
        return [dict(row) for row in rows]

    async def create_share(self, owner: UUID, trip_id: UUID, token_hash: str,
                           snapshot: dict[str, Any]) -> dict[str, Any] | None:
        record = await self.get(owner, trip_id, lock=True)
        if record is None or record["archived"]:
            return None
        row = (await self.session.execute(text("""
            INSERT INTO trip_shares(id,trip_id,token_hash,snapshot)
            VALUES(:id,:trip_id,:hash,CAST(:snapshot AS jsonb)) RETURNING id,expires_at
        """), {"id": uuid4(), "trip_id": trip_id, "hash": token_hash,
               "snapshot": json.dumps(snapshot)})).mappings().one()
        await self.session.commit()
        return dict(row)

    async def revoke(self, owner: UUID, trip_id: UUID, share_id: UUID) -> bool:
        record = await self.get(owner, trip_id, lock=True)
        if record is None:
            return False
        result = await self.session.scalar(text("""
            UPDATE trip_shares SET revoked_at=COALESCE(revoked_at,now())
            WHERE id=:id AND trip_id=:trip_id RETURNING id
        """), {"id": share_id, "trip_id": trip_id})
        await self.session.commit()
        return result is not None

    async def public(self, token_hash: str) -> dict[str, Any] | None:
        row = (await self.session.execute(text("""
            SELECT sh.snapshot,sh.expires_at FROM trip_shares sh
            JOIN saved_trips t ON t.id=sh.trip_id
            WHERE sh.token_hash=:hash AND sh.revoked_at IS NULL AND sh.expires_at>now()
              AND NOT t.archived
        """), {"hash": token_hash})).mappings().one_or_none()
        return _record(row)

"""PostGIS and pg_trgm repository for Ho Chi Minh City places and spatial queries."""

from __future__ import annotations

import re
from hashlib import sha256

from sqlalchemy import text
from sqlalchemy.engine import RowMapping
from sqlalchemy.ext.asyncio import AsyncSession

from app.schemas.geocoding import PlaceCandidate, PlaceSource

# Central Ho Chi Minh City (District 1) anchor used strictly as a deterministic tie-breaker
# when multiple districts or neighboring towns share identical street names.
_HCMC_CENTER_LAT = 10.7769
_HCMC_CENTER_LNG = 106.7009

_NAME_TAG_RANKING_WEIGHTS: dict[str, float] = {
    # Legacy name confidence signals.
    "name_similarity_weight": 0.60,
    "name_word_similarity_weight": 0.40,
    "prefix_similarity_weight": 0.55,
    "prefix_word_similarity_weight": 0.45,
    "token_similarity_weight": 0.48,
    "token_word_similarity_weight": 0.38,
    "token_match_bonus": 0.14,
    # Combine independent location confidence and maximum matching tag relevance.
    "rank_name_weight": 1.0,
    "rank_tag_weight": 0.25,
    "specific_tag_score": 1.0,
    "parent_tag_score": 0.35,
    "fallback_street_word_weight": 0.85,
}


_DIRECT_SEARCH_SQL = text(
    """
    WITH name_queries AS (
        SELECT *
        FROM (VALUES
            (CAST(:query AS text), CAST(:prefix_like AS text), CAST(:token_like AS text), true),
            (CAST(:name_query AS text), :name_prefix_like, :name_token_like, false)
        ) AS names(query, prefix_like, token_like, is_full)
        WHERE query IS NOT NULL
    ),
    name_signals AS (
        SELECT
            p.id,
            names.is_full,
            p.normalized_name = names.query AS exact_name,
            p.normalized_name LIKE names.prefix_like AS is_prefix,
            p.normalized_name LIKE names.token_like AS is_token_match,
            similarity(p.normalized_name, names.query) AS name_sim,
            word_similarity(names.query, p.normalized_name) AS name_wsim
        FROM name_queries names
        JOIN places p ON (
            p.normalized_name = names.query
            OR (
                CAST(:house_number AS text) IS NULL
                -- The type phrase alone cannot supply fuzzy name evidence for a mixed query.
                AND (NOT names.is_full OR CAST(:name_query AS text) IS NULL)
                AND (
                    p.normalized_name % names.query
                    OR p.normalized_name LIKE names.token_like
                    OR p.normalized_name %> names.query
                )
            )
        )
    ),
    name_scores AS (
        SELECT *,
            :name_similarity_weight * name_sim + :name_word_similarity_weight * name_wsim
                AS blended_score
        FROM name_signals
    ),
    names AS (
        SELECT
            id,
            bool_or(is_full AND exact_name) AS exact_name,
            max(CASE
                WHEN exact_name THEN 1.0
                WHEN is_prefix THEN GREATEST(
                    0.84, :prefix_similarity_weight * name_sim
                        + :prefix_word_similarity_weight * name_wsim
                )
                WHEN is_token_match THEN LEAST(
                    0.95, :token_similarity_weight * name_sim
                        + :token_word_similarity_weight * name_wsim + :token_match_bonus
                )
                ELSE blended_score
            END) AS confidence
        FROM name_scores
        WHERE exact_name OR is_token_match OR blended_score >= :min_sim
        GROUP BY id
    ),
    address_signals AS (
        SELECT
            p.id,
            lower(immutable_unaccent(p.street)) = COALESCE(:street_query, :query) AS exact_address,
            similarity(
                lower(immutable_unaccent(p.street)), COALESCE(:street_query, :query)
            ) AS street_sim,
            COALESCE(
                word_similarity(lower(immutable_unaccent(p.street)), :street_query),
                0.0
            ) AS street_wsim
        FROM places p
        WHERE p.house_number IS NOT NULL
            AND p.street IS NOT NULL
            AND lower(trim(p.house_number)) = CAST(:house_number AS text)
    ),
    addresses AS (
        SELECT id, exact_address,
            CASE
                WHEN street_sim >= 0.85 THEN 0.98
                WHEN street_wsim >= 0.70 THEN 0.92
                ELSE 0.84 + 0.10 * street_sim
            END AS confidence
        FROM address_signals
        WHERE street_sim >= 0.35 OR street_wsim >= 0.70
    ),
    tags AS (
        SELECT place_id AS id, max(CASE
            WHEN tag = ANY(CAST(:specific_tags AS text[]))
                THEN CAST(:specific_tag_score AS double precision)
            ELSE CAST(:parent_tag_score AS double precision)
        END) AS relevance
        FROM place_search_tags
        WHERE tag = ANY(CAST(:specific_tags AS text[]))
            OR tag = ANY(CAST(:parent_tags AS text[]))
        GROUP BY place_id
    ),
    signals (id, exact_name, exact_address, address_match, confidence, tag_relevance) AS (
        SELECT id, exact_name, false, false, confidence, CAST(NULL AS double precision) FROM names
        UNION ALL
        SELECT id, false, exact_address, true, confidence, NULL FROM addresses
        UNION ALL
        SELECT id, false, false, false, 0.0, relevance FROM tags
    ),
    matches AS (
        SELECT id,
            bool_or(exact_name) AS exact_name,
            bool_or(exact_address) AS exact_address,
            bool_or(address_match) AS address_match,
            max(confidence) AS location_confidence,
            max(tag_relevance) AS tag_relevance
        FROM signals
        GROUP BY id
    ),
    scored AS (
        SELECT
            p.id, p.name, p.category, p.house_number, p.street, p.ward, p.district, p.city,
            p.location,
            m.exact_name, m.exact_address, m.address_match, m.location_confidence,
            m.tag_relevance IS NOT NULL AS tag_match,
            COALESCE(m.tag_relevance, 0.0) AS tag_relevance,
            (
                p.district IS NOT NULL AND COALESCE(
                    lower(immutable_unaccent(p.district)) IN (
                        CAST(:district_hint AS text), CAST(:district_short AS text)
                    ),
                    false
                )
            ) AS district_match
        FROM matches m
        JOIN places p USING (id)
        WHERE CAST(:category AS text) IS NULL OR p.category = CAST(:category AS text)
    ),
    ranked AS (
        SELECT *, LEAST(
            1.0, location_confidence + CASE
                WHEN district_match AND location_confidence > 0 THEN 0.02 ELSE 0.0
            END
        ) AS confidence
        FROM scored
    )
    SELECT
        id, name, category, house_number, street, ward, district, city, confidence, tag_match,
        ST_Y(CAST(location AS geometry)) AS lat,
        ST_X(CAST(location AS geometry)) AS lng
    FROM ranked
    ORDER BY
        CASE WHEN :category_only THEN tag_relevance ELSE 0.0 END DESC,
        exact_name DESC,
        exact_address DESC,
        address_match DESC,
        -- Keep independently resolvable matches inside the limit even with a large tag weight.
        (round(CAST(confidence AS numeric), 4) >= :min_confidence) DESC,
        district_match DESC,
        (:rank_name_weight * confidence + :rank_tag_weight * tag_relevance) DESC,
        CASE category
            WHEN 'landmark' THEN 0
            WHEN 'address' THEN 1
            WHEN 'street' THEN 2
            ELSE 3
        END,
        ST_Distance(
            location,
            CAST(ST_SetSRID(ST_MakePoint(:center_lng, :center_lat), 4326) AS geography)
        ),
        id
    LIMIT :limit
    """
)



_STREET_FALLBACK_SQL = text(
    """
    WITH matched AS (
        SELECT
            p.id,
            p.name,
            p.category,
            p.house_number,
            p.street,
            p.ward,
            p.district,
            p.city,
            ST_Y(CAST(p.location AS geometry)) AS lat,
            ST_X(CAST(p.location AS geometry)) AS lng,
            ST_Distance(
                p.location,
                CAST(ST_SetSRID(ST_MakePoint(:center_lng, :center_lat), 4326) AS geography)
            ) AS dist_to_center,
            GREATEST(
                similarity(p.normalized_name, :street_query),
                CASE
                    WHEN p.street IS NOT NULL THEN
                        similarity(lower(immutable_unaccent(p.street)), :street_query)
                    ELSE 0.0
                END
            ) AS street_sim,
            GREATEST(
                word_similarity(p.normalized_name, :street_query),
                CASE
                    WHEN p.street IS NOT NULL THEN
                        word_similarity(lower(immutable_unaccent(p.street)), :street_query)
                    ELSE 0.0
                END
            ) AS street_wsim,
            (
                p.normalized_name = :street_query
                OR lower(immutable_unaccent(COALESCE(p.street, ''))) = :street_query
            ) AS exact_street,
            (
                CAST(:district_hint AS text) IS NOT NULL
                AND p.district IS NOT NULL
                AND (
                    lower(immutable_unaccent(p.district)) = CAST(:district_hint AS text)
                    OR (
                        CAST(:district_short AS text) IS NOT NULL
                        AND lower(immutable_unaccent(p.district)) = CAST(:district_short AS text)
                    )
                )
            ) AS district_match
        FROM places p
        WHERE
            (p.category = 'street' OR p.street IS NOT NULL)
            AND (
                p.normalized_name = :street_query
                OR p.normalized_name % :street_query
                OR p.normalized_name LIKE :street_like
                OR p.normalized_name <% :street_query
                OR (
                    p.street IS NOT NULL
                    AND (
                        lower(immutable_unaccent(p.street)) = :street_query
                        OR lower(immutable_unaccent(p.street)) LIKE :street_like
                    )
                )
            )
    )
    SELECT
        id,
        name,
        category,
        house_number,
        street,
        ward,
        district,
        city,
        lat,
        lng,
        LEAST(
            0.72,
            CASE
                WHEN exact_street THEN 0.72
                ELSE 0.35 + 0.35 * GREATEST(
                    street_sim, :fallback_street_word_weight * street_wsim
                )
            END
        ) AS confidence
    FROM matched
    WHERE exact_street OR GREATEST(street_sim, street_wsim) >= :min_sim
    ORDER BY
        district_match DESC,
        exact_street DESC,
        (category = 'street') DESC,
        confidence DESC,
        dist_to_center ASC,
        id ASC
    LIMIT :limit
    """
)

_NEARBY_CATEGORY_SQL = text(
    """
    WITH target AS (
        SELECT CAST(ST_SetSRID(ST_MakePoint(:lng, :lat), 4326) AS geography) AS ref_point
    )
    SELECT
        p.id,
        p.name,
        p.category,
        p.house_number,
        p.street,
        p.ward,
        p.district,
        p.city,
        ST_Y(CAST(p.location AS geometry)) AS lat,
        ST_X(CAST(p.location AS geometry)) AS lng,
        ST_Distance(p.location, target.ref_point) AS distance_meters
    FROM places p
    CROSS JOIN target
    WHERE
        p.category = :category
        AND ST_DWithin(p.location, target.ref_point, :radius_meters)
    ORDER BY
        distance_meters ASC,
        p.id ASC
    LIMIT :limit
    """
)


def _clamp_confidence(value: float) -> float:
    return max(0.0, min(1.0, round(float(value), 4)))


def _format_address(
    house_number: str | None,
    street: str | None,
    ward: str | None,
    district: str | None,
    city: str | None,
) -> str | None:
    """Build a concise human-readable address without duplicating house number or street."""
    parts: list[str] = []
    clean_house = house_number.strip() if house_number else ""
    clean_street = street.strip() if street else ""

    if clean_house and clean_street:
        street_lower = clean_street.lower()
        house_lower = clean_house.lower()
        if street_lower == house_lower or street_lower.startswith(f"{house_lower} "):
            parts.append(clean_street)
        else:
            parts.append(f"{clean_house} {clean_street}")
    elif clean_street:
        parts.append(clean_street)
    elif clean_house:
        parts.append(clean_house)

    seen = {part.lower() for part in parts}
    for segment in (ward, district, city):
        if segment:
            cleaned = segment.strip()
            if cleaned and cleaned.lower() not in seen:
                parts.append(cleaned)
                seen.add(cleaned.lower())

    return ", ".join(parts) if parts else None


def _build_token_like(normalized_query: str) -> str:
    tokens = [tok for tok in normalized_query.split() if tok]
    if not tokens:
        return "%"
    return "%" + "%".join(tokens) + "%"


def _short_district_alias(district_hint: str | None) -> str | None:
    if not district_hint:
        return None
    match = re.match(r"^quan\s+(\d{1,2})$", district_hint.strip())
    if match:
        return f"q{match.group(1)}"
    return None


def _row_to_candidate(
    row: RowMapping,
    *,
    confidence: float,
    source: PlaceSource,
    distance_meters: float | None = None,
) -> PlaceCandidate:
    return PlaceCandidate(
        id=int(row["id"]) if row.get("id") is not None else None,
        name=str(row["name"]),
        category=str(row["category"]) if row.get("category") is not None else None,
        address=_format_address(
            row.get("house_number"),
            row.get("street"),
            row.get("ward"),
            row.get("district"),
            row.get("city"),
        ),
        lat=float(row["lat"]),
        lng=float(row["lng"]),
        confidence=_clamp_confidence(confidence),
        tag_match=bool(row.get("tag_match", False)),
        distance_meters=(
            round(float(distance_meters), 2) if distance_meters is not None else None
        ),
        source=source,
    )


class PlaceRepository:
    """Async repository encapsulating parameterized PostGIS and pg_trgm place lookups."""

    def __init__(self, session: AsyncSession) -> None:
        self._session = session

    async def search_cache_version(self) -> str:
        """Version cache keys by the committed tags and ranking configuration."""
        revision = await self._session.scalar(
            text("SELECT revision FROM place_search_tag_revision WHERE singleton")
        )
        weights = sha256(repr(sorted(_NAME_TAG_RANKING_WEIGHTS.items())).encode()).hexdigest()[:12]
        return f"{revision}:{weights}"

    async def search_places(
        self,
        normalized_query: str,
        *,
        house_number: str | None = None,
        street_query: str | None = None,
        district_hint: str | None = None,
        limit: int = 5,
        category: str | None = None,
        min_similarity: float = 0.2,
        min_confidence: float = 0.5,
        name_query: str | None = None,
        specific_tags: tuple[str, ...] = (),
        parent_tags: tuple[str, ...] = (),
        category_only: bool = False,
    ) -> list[PlaceCandidate]:
        """Rank name, address, and taxonomy matches in PostGIS."""
        cleaned_query = " ".join(normalized_query.strip().split())
        if not cleaned_query or limit <= 0:
            return []

        safe_limit = min(max(1, int(limit)), 25)
        clean_house = house_number.strip().lower() if house_number else None
        clean_street = " ".join(street_query.strip().split()) if street_query else None
        clean_district = " ".join(district_hint.strip().split()) if district_hint else None

        direct_rows = (
            await self._session.execute(
                _DIRECT_SEARCH_SQL,
                {
                    **_NAME_TAG_RANKING_WEIGHTS,
                    "query": cleaned_query,
                    "house_number": clean_house,
                    "street_query": clean_street,
                    "prefix_like": f"{cleaned_query}%",
                    "token_like": _build_token_like(cleaned_query),
                    "name_query": name_query,
                    "name_prefix_like": f"{name_query}%" if name_query else None,
                    "name_token_like": _build_token_like(name_query) if name_query else None,
                    "specific_tags": list(specific_tags),
                    "parent_tags": list(parent_tags),
                    "category_only": category_only,
                    "district_hint": clean_district,
                    "district_short": _short_district_alias(clean_district),
                    "category": category,
                    "min_sim": float(min_similarity),
                    "min_confidence": float(min_confidence),
                    "center_lat": _HCMC_CENTER_LAT,
                    "center_lng": _HCMC_CENTER_LNG,
                    "limit": safe_limit,
                },
            )
        ).mappings().all()

        candidates: list[PlaceCandidate] = [
            _row_to_candidate(
                row,
                confidence=float(row["confidence"]),
                source="postgis_direct",
            )
            for row in direct_rows
        ]

        has_strong_direct = any(cand.confidence >= 0.80 for cand in candidates)
        if clean_house and clean_street and not has_strong_direct and category is None:
            fallback_rows = (
                await self._session.execute(
                    _STREET_FALLBACK_SQL,
                    {
                        "street_query": clean_street,
                        "street_like": _build_token_like(clean_street),
                        "district_hint": clean_district,
                        "district_short": _short_district_alias(clean_district),
                        "min_sim": float(min_similarity),
                        "center_lat": _HCMC_CENTER_LAT,
                        "center_lng": _HCMC_CENTER_LNG,
                        "limit": safe_limit,
                        "fallback_street_word_weight": _NAME_TAG_RANKING_WEIGHTS[
                            "fallback_street_word_weight"
                        ],
                    },
                )
            ).mappings().all()

            seen_keys = {
                (cand.id, round(cand.lat, 6), round(cand.lng, 6)) for cand in candidates
            }
            for row in fallback_rows:
                fallback_cand = _row_to_candidate(
                    row,
                    confidence=min(0.72, float(row["confidence"])),
                    source="postgis_street_fallback",
                )
                dedup_key = (
                    fallback_cand.id,
                    round(fallback_cand.lat, 6),
                    round(fallback_cand.lng, 6),
                )
                if dedup_key not in seen_keys:
                    candidates.append(fallback_cand)
                    seen_keys.add(dedup_key)

            candidates.sort(key=lambda cand: cand.confidence, reverse=True)
        return candidates[:safe_limit]

    async def search_category_near_point(
        self,
        category: str,
        *,
        lat: float,
        lng: float,
        radius_meters: int = 1000,
        limit: int = 5,
    ) -> list[PlaceCandidate]:
        """Find nearby places of a canonical category within a PostGIS ST_DWithin radius."""
        clean_category = category.strip().lower()
        if not clean_category or radius_meters <= 0 or limit <= 0:
            return []

        safe_limit = min(max(1, int(limit)), 25)
        safe_radius = int(radius_meters)

        rows = (
            await self._session.execute(
                _NEARBY_CATEGORY_SQL,
                {
                    "category": clean_category,
                    "lat": float(lat),
                    "lng": float(lng),
                    "radius_meters": safe_radius,
                    "limit": safe_limit,
                },
            )
        ).mappings().all()

        results: list[PlaceCandidate] = []
        for row in rows:
            dist = float(row["distance_meters"])
            confidence = _clamp_confidence(1.0 - (dist / max(safe_radius, 1)) * 0.40)
            results.append(
                _row_to_candidate(
                    row,
                    confidence=max(0.50, confidence),
                    source="postgis_category_nearby",
                    distance_meters=dist,
                )
            )
        return results

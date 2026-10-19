"""Vietnamese query normalization and resilient PostGIS + Redis geocoding service."""

from __future__ import annotations

import re
import time
import unicodedata

import structlog

from app.clients.redis_client import RedisCacheClient
from app.core.config import settings
from app.repositories.place_repository import PlaceRepository
from app.schemas.geocoding import (
    CategoryNearbyResult,
    GeocodeSearchResult,
    PlaceCandidate,
)

logger = structlog.get_logger(__name__)

# Larger POI catalogs produce incidental word matches; keep weak hits as suggestions.
DEFAULT_MIN_CONFIDENCE = 0.50
DEFAULT_MIN_CANDIDATE_FLOOR = 0.25

_VIETNAMESE_D_MAP = str.maketrans({"đ": "d", "Đ": "D"})

_CATEGORY_ALIASES: dict[str, str] = {
    "cafe": "cafe",
    "ca phe": "cafe",
    "quan ca phe": "cafe",
    "tiem ca phe": "cafe",
    "coffee": "cafe",
    "coffee shop": "cafe",
    "tra sua": "cafe",
    "milk tea": "cafe",
    "cay xang": "gas_station",
    "tram xang": "gas_station",
    "do xang": "gas_station",
    "xang dau": "gas_station",
    "gas": "gas_station",
    "gas station": "gas_station",
    "fuel": "gas_station",
    "petrol": "gas_station",
    "nha thuoc": "pharmacy",
    "hieu thuoc": "pharmacy",
    "tiem thuoc": "pharmacy",
    "quay thuoc": "pharmacy",
    "pharmacy": "pharmacy",
    "drugstore": "pharmacy",
    "benh vien": "hospital",
    "phong kham": "hospital",
    "tram y te": "hospital",
    "hospital": "hospital",
    "clinic": "hospital",
    "sieu thi": "supermarket",
    "supermarket": "supermarket",
    "cua hang tien loi": "convenience",
    "tien loi": "convenience",
    "convenience": "convenience",
    "convenience store": "convenience",
    "ngan hang": "bank",
    "bank": "bank",
    "atm": "atm",
    "cay atm": "atm",
    "rut tien": "atm",
    "nha hang": "restaurant",
    "quan an": "restaurant",
    "quan com": "restaurant",
    "quan pho": "restaurant",
    "an uong": "restaurant",
    "restaurant": "restaurant",
    "cho": "market",
    "market": "market",
    "trung tam thuong mai": "mall",
    "tttm": "mall",
    "mall": "mall",
    "shopping mall": "mall",
    "cong vien": "park",
    "park": "park",
    "khach san": "hotel",
    "hotel": "hotel",
    "bai do xe": "parking",
    "gui xe": "parking",
    "parking": "parking",
    "tiem banh": "bakery",
    "bakery": "bakery",
    "nha sach": "bookstore",
    "hieu sach": "bookstore",
    "bookstore": "bookstore",
    "truong hoc": "school",
    "school": "school",
    "dai hoc": "university",
    "university": "university",
    "ben xe": "transit",
    "nha ga": "transit",
    "san bay": "transit",
    "transit": "transit",
}

# Taxonomy labels are separate from the canonical categories used by nearby search.
_TAXONOMY_TAGS: dict[str, tuple[tuple[str, ...], tuple[str, ...]]] = {
    "sushi": (("sushi", "sushi_restaurant"), ("restaurant",)),
    "restaurant": (("restaurant",), ()),
    "cafe": (("cafe", "coffee_shop"), ()),
    "bubble_tea_shop": (("bubble_tea_shop",), ("cafe",)),
    "gas_station": (("gas_station",), ()),
    "pharmacy": (("pharmacy", "drugstore"), ()),
    "hospital": (("hospital", "clinic"), ()),
    "supermarket": (("supermarket",), ()),
    "convenience": (("convenience_store",), ()),
    "park": (("park",), ()),
    "hotel": (("hotel",), ()),
    "bakery": (("bakery",), ()),
}
_TAXONOMY_ALIASES = {
    **{
        alias: category for alias, category in _CATEGORY_ALIASES.items()
        if category in _TAXONOMY_TAGS
    },
    **dict.fromkeys(
        ("sushi", "quan sushi", "nha hang sushi", "tiem sushi", "sushi restaurant"),
        "sushi",
    ),
    **dict.fromkeys(("tra sua", "quan tra sua", "tiem tra sua", "milk tea"), "bubble_tea_shop"),
}
_TAXONOMY_PATTERN = re.compile(
    r"(?<!\S)("
    + "|".join(map(re.escape, sorted(_TAXONOMY_ALIASES, key=len, reverse=True)))
    + r")(?!\S)"
)

_HOUSE_NUMBER_PATTERN = re.compile(r"^(\d+[a-z]?(?:/\d+[a-z]?)*)\s+(.+)$")
_TRAILING_ADMIN_PATTERN = re.compile(
    r"(?:\s+(?:thanh pho\s+)?ho chi minh|\s+quan\s+\d{1,2}|\s+phuong\s+\d{1,2})+$"
)
_DISTRICT_HINT_PATTERN = re.compile(
    r"\b("
    r"quan\s+\d{1,2}"
    r"|binh\s+thanh|thu\s+duc|phu\s+nhuan|tan\s+binh|go\s+vap"
    r"|binh\s+tan|tan\s+phu|nha\s+be|binh\s+chanh|hoc\s+mon|cu\s+chi|can\s+gio"
    r")\b"
)


def strip_vietnamese_accents(text: str) -> str:
    """Remove Vietnamese diacritics while mapping d-stroke characters to ASCII d."""
    mapped = text.translate(_VIETNAMESE_D_MAP)
    decomposed = unicodedata.normalize("NFKD", mapped)
    return "".join(ch for ch in decomposed if unicodedata.category(ch) != "Mn")


def normalize_vietnamese_query(query: str) -> str:
    """Normalize accents, punctuation, and common Vietnamese address abbreviations."""
    if not query:
        return ""

    text = strip_vietnamese_accents(query).lower().strip()
    text = re.sub(r"\btp\.?\s*ho\s+chi\s+minh\b", "ho chi minh", text)
    text = re.sub(r"\btp\.?\s*hcm\b|\btphcm\b", "ho chi minh", text)
    text = re.sub(r"\bq\.?\s*(\d{1,2})\b", r"quan \1", text)
    text = re.sub(r"\bp\.\s*([a-z0-9]+)", r"phuong \1", text)
    text = re.sub(r"\bp\s+(\d{1,2})\b", r"phuong \1", text)
    text = re.sub(r"\bd\.\s*", "duong ", text)
    text = re.sub(r"\btx\.?\s+", "thi xa ", text)
    text = re.sub(r"\btt\.?\s+", "thi tran ", text)

    # Preserve slash inside house numbers like 120/5 while normalizing general punctuation.
    text = re.sub(r"(?<!\d)/|/(?!\d)", " ", text)
    text = re.sub(r"[^a-z0-9/\s]", " ", text)
    text = " ".join(text.split())
    return text


def extract_district_hint(normalized_query: str) -> str | None:
    """Extract an optional Ho Chi Minh City district phrase from a normalized query."""
    matches = _DISTRICT_HINT_PATTERN.findall(normalized_query)
    if not matches:
        return None
    return " ".join(matches[-1].split())


def parse_address_query(normalized_query: str) -> tuple[str | None, str | None]:
    """Extract a leading house number and street phrase from a normalized query."""
    cleaned = " ".join(normalized_query.strip().split())
    if not cleaned:
        return None, None

    match = _HOUSE_NUMBER_PATTERN.match(cleaned)
    if not match:
        return None, None

    house_number = match.group(1).strip()
    remainder = match.group(2).strip()
    remainder = re.sub(r"^duong\s+", "", remainder).strip()
    stripped_admin = _TRAILING_ADMIN_PATTERN.sub("", remainder).strip()
    street_query = stripped_admin or remainder
    if not street_query:
        return None, None
    return house_number, street_query


def normalize_category(category: str) -> str:
    """Map Vietnamese and English POI category phrases onto canonical Stopra categories."""
    cleaned = normalize_vietnamese_query(category)
    if not cleaned:
        return ""
    if cleaned in _CATEGORY_ALIASES:
        return _CATEGORY_ALIASES[cleaned]

    for alias, canonical in _CATEGORY_ALIASES.items():
        if alias in cleaned:
            return canonical

    return cleaned.replace(" ", "_")


def _taxonomy_query(
    query: str, district_hint: str | None
) -> tuple[str | None, tuple[str, ...], tuple[str, ...]]:
    """Return the residual name and exact taxonomy labels for a recognized type phrase."""
    match = max(_TAXONOMY_PATTERN.finditer(query), key=lambda hit: len(hit[0]), default=None)
    if match is None:
        return None, (), ()
    name = " ".join((query[:match.start()] + " " + query[match.end():]).split())
    specific, parent = _TAXONOMY_TAGS[_TAXONOMY_ALIASES[match[0]]]
    return name if name and name != district_hint else None, specific, parent


def _needs_disambiguation(candidates: list[PlaceCandidate]) -> bool:
    if len(candidates) < 2:
        return False
    first, second = candidates[0], candidates[1]
    if first.confidence >= 0.85:
        return False
    return (
        abs(first.confidence - second.confidence) <= 0.05
        and first.name.strip().lower() != second.name.strip().lower()
    )


class GeocodingService:
    """Service coordinating query normalization, Redis caching, and PostGIS lookups."""

    def __init__(
        self,
        repository: PlaceRepository,
        cache_client: RedisCacheClient | None = None,
        cache_ttl_seconds: int | None = None,
        min_confidence: float = DEFAULT_MIN_CONFIDENCE,
    ) -> None:
        self._repository = repository
        self._cache_client = cache_client
        self._cache_ttl_seconds = (
            cache_ttl_seconds
            if cache_ttl_seconds is not None
            else settings.geocode_cache_ttl_seconds
        )
        self._min_confidence = float(min_confidence)

    async def _cache_prefix(self) -> str:
        version = await self._repository.search_cache_version()
        return f"geocode:v3:{version}:{self._min_confidence}"

    async def search_place(
        self,
        query: str,
        *,
        limit: int = 5,
        request_id: str | None = None,
    ) -> GeocodeSearchResult:
        """Geocode a direct place, landmark, or street address in Ho Chi Minh City."""
        started = time.perf_counter()
        normalized = normalize_vietnamese_query(query)
        safe_limit = min(max(1, int(limit)), 25)

        if not normalized:
            return GeocodeSearchResult(
                query=query,
                normalized_query="",
                candidates=[],
                resolved=False,
                best_match=None,
                cache_hit=False,
                needs_disambiguation=False,
            )

        cache_key = None
        if self._cache_client is not None:
            cache_key = f"{await self._cache_prefix()}:q:{normalized}:{safe_limit}"
            cached_payload = await self._cache_client.get_json(
                cache_key,
                request_id=request_id,
            )
            if isinstance(cached_payload, dict):
                try:
                    cached_result = GeocodeSearchResult.model_validate(cached_payload)
                    result = cached_result.model_copy(update={"cache_hit": True})
                    logger.info(
                        "geocode_search_completed",
                        request_id=request_id,
                        normalized_query=normalized,
                        resolved=result.resolved,
                        cache_hit=True,
                        duration_ms=round((time.perf_counter() - started) * 1000, 2),
                    )
                    return result
                except ValueError as exc:
                    logger.warning(
                        "geocode_cache_invalid_payload",
                        request_id=request_id,
                        key=cache_key,
                        error=str(exc),
                    )

        house_number, street_query = parse_address_query(normalized)
        district_hint = extract_district_hint(normalized)
        name_query, specific_tags, parent_tags = (
            _taxonomy_query(normalized, district_hint) if house_number is None else (None, (), ())
        )
        known_category_only = bool(specific_tags and name_query is None)
        raw_tag = None
        if house_number is None and not specific_tags and len(normalized) <= 128:
            raw_tag = normalized.replace(" ", "_")
        raw_candidates = await self._repository.search_places(
            normalized,
            house_number=house_number,
            street_query=street_query,
            district_hint=district_hint,
            limit=safe_limit,
            min_confidence=self._min_confidence,
            name_query=name_query,
            specific_tags=(raw_tag,) if raw_tag else specific_tags,
            parent_tags=parent_tags,
            category_only=known_category_only or raw_tag is not None,
        )

        # Also attempt lookup without leading "duong " when user queried a bare street name.
        if not raw_candidates and house_number is None and normalized.startswith("duong "):
            bare_street = normalized[len("duong ") :].strip()
            if bare_street:
                raw_candidates = await self._repository.search_places(
                    bare_street,
                    limit=safe_limit,
                    min_confidence=self._min_confidence,
                )

        location_candidates = [
            cand for cand in raw_candidates if cand.confidence >= DEFAULT_MIN_CANDIDATE_FLOOR
        ]
        filtered_candidates = [
            cand for cand in raw_candidates
            if cand.tag_match or cand.confidence >= DEFAULT_MIN_CANDIDATE_FLOOR
        ]
        category_only = known_category_only or (
            raw_tag is not None and any(cand.tag_match for cand in raw_candidates)
        )
        best_match = None if category_only else next(
            (cand for cand in location_candidates if cand.confidence >= self._min_confidence),
            None,
        )
        resolved = best_match is not None
        disambiguate = resolved and _needs_disambiguation(location_candidates)

        result = GeocodeSearchResult(
            query=query,
            normalized_query=normalized,
            candidates=filtered_candidates,
            resolved=resolved,
            best_match=best_match,
            cache_hit=False,
            needs_disambiguation=disambiguate,
        )

        if self._cache_client is not None and cache_key is not None:
            await self._cache_client.set_json(
                cache_key,
                result.model_dump(mode="json"),
                self._cache_ttl_seconds,
                request_id=request_id,
            )

        logger.info(
            "geocode_search_completed",
            request_id=request_id,
            normalized_query=normalized,
            resolved=resolved,
            candidate_count=len(filtered_candidates),
            cache_hit=False,
            duration_ms=round((time.perf_counter() - started) * 1000, 2),
        )
        return result

    async def search_category_near_landmark(
        self,
        category: str,
        landmark_query: str,
        *,
        radius_meters: int = 1000,
        limit: int = 5,
        request_id: str | None = None,
    ) -> CategoryNearbyResult:
        """Locate a landmark first, then find matching category POIs within radius_meters."""
        started = time.perf_counter()
        norm_category = normalize_category(category)
        norm_landmark = normalize_vietnamese_query(landmark_query)
        safe_radius = max(1, int(radius_meters))
        safe_limit = min(max(1, int(limit)), 25)

        if not norm_category or not norm_landmark:
            return CategoryNearbyResult(
                category=norm_category or category.strip().lower(),
                landmark_query=landmark_query,
                landmark=None,
                candidates=[],
                resolved=False,
                best_match=None,
                radius_meters=safe_radius,
                cache_hit=False,
            )

        cache_key = None
        if self._cache_client is not None:
            prefix = await self._cache_prefix()
            cache_key = f"{prefix}:nearby:{norm_category}:{norm_landmark}:{safe_radius}:{safe_limit}"
            cached_payload = await self._cache_client.get_json(
                cache_key,
                request_id=request_id,
            )
            if isinstance(cached_payload, dict):
                try:
                    cached_result = CategoryNearbyResult.model_validate(cached_payload)
                    result = cached_result.model_copy(update={"cache_hit": True})
                    logger.info(
                        "geocode_nearby_completed",
                        request_id=request_id,
                        category=norm_category,
                        landmark_query=norm_landmark,
                        resolved=result.resolved,
                        cache_hit=True,
                        duration_ms=round((time.perf_counter() - started) * 1000, 2),
                    )
                    return result
                except ValueError as exc:
                    logger.warning(
                        "geocode_nearby_cache_invalid_payload",
                        request_id=request_id,
                        key=cache_key,
                        error=str(exc),
                    )

        landmark_search = await self.search_place(
            landmark_query,
            limit=3,
            request_id=request_id,
        )
        if not landmark_search.resolved or landmark_search.best_match is None:
            unresolved_result = CategoryNearbyResult(
                category=norm_category,
                landmark_query=landmark_query,
                landmark=None,
                candidates=[],
                resolved=False,
                best_match=None,
                radius_meters=safe_radius,
                cache_hit=False,
            )
            if self._cache_client is not None and cache_key is not None:
                await self._cache_client.set_json(
                    cache_key,
                    unresolved_result.model_dump(mode="json"),
                    self._cache_ttl_seconds,
                    request_id=request_id,
                )
            logger.info(
                "geocode_nearby_completed",
                request_id=request_id,
                category=norm_category,
                landmark_query=norm_landmark,
                resolved=False,
                reason="landmark_unresolved",
                cache_hit=False,
                duration_ms=round((time.perf_counter() - started) * 1000, 2),
            )
            return unresolved_result

        landmark = landmark_search.best_match
        nearby_candidates = await self._repository.search_category_near_point(
            norm_category,
            lat=landmark.lat,
            lng=landmark.lng,
            radius_meters=safe_radius,
            limit=safe_limit,
        )

        resolved = len(nearby_candidates) > 0
        best_match = nearby_candidates[0] if nearby_candidates else None
        result = CategoryNearbyResult(
            category=norm_category,
            landmark_query=landmark_query,
            landmark=landmark,
            candidates=nearby_candidates,
            resolved=resolved,
            best_match=best_match,
            radius_meters=safe_radius,
            cache_hit=False,
        )

        if self._cache_client is not None and cache_key is not None:
            await self._cache_client.set_json(
                cache_key,
                result.model_dump(mode="json"),
                self._cache_ttl_seconds,
                request_id=request_id,
            )

        logger.info(
            "geocode_nearby_completed",
            request_id=request_id,
            category=norm_category,
            landmark_query=norm_landmark,
            resolved=resolved,
            candidate_count=len(nearby_candidates),
            cache_hit=False,
            duration_ms=round((time.perf_counter() - started) * 1000, 2),
        )
        return result

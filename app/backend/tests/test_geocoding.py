"""Unit and live integration tests for Vietnamese geocoding and spatial lookups."""

from __future__ import annotations

from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from typing import Any

import httpx
import pytest
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine
from structlog.testing import capture_logs

from app.api.v1.router import get_redis_client
from app.clients.redis_client import RedisCacheClient
from app.core.config import settings
from app.core.database import get_db_session
from app.main import app
from app.repositories.place_repository import (
    _NAME_TAG_RANKING_WEIGHTS,
    PlaceRepository,
    _format_address,
)
from app.schemas.geocoding import PlaceCandidate
from app.services.geocoding_service import (
    GeocodingService,
    normalize_category,
    normalize_vietnamese_query,
    parse_address_query,
    strip_vietnamese_accents,
)


class InMemoryRedisStub(RedisCacheClient):
    """In-memory RedisCacheClient stand-in for deterministic unit testing."""

    def __init__(self) -> None:
        self.store: dict[str, Any] = {}
        self.get_calls: list[str] = []
        self.set_calls: list[str] = []

    async def get_json(
        self,
        key: str,
        *,
        request_id: str | None = None,
    ) -> Any | None:
        self.get_calls.append(key)
        return self.store.get(key)

    async def set_json(
        self,
        key: str,
        value: Any,
        ttl_seconds: int,
        *,
        request_id: str | None = None,
    ) -> bool:
        self.set_calls.append(key)
        self.store[key] = value
        return True

    async def increment_with_expiry(
        self, key: str, window_seconds: int, *, request_id: str | None = None,
    ) -> int:
        return 1


class FakePlaceRepository:
    """Stub repository recording calls and returning canned candidates."""

    def __init__(
        self,
        *,
        place_results: dict[str, list[PlaceCandidate]] | None = None,
        nearby_results: list[PlaceCandidate] | None = None,
    ) -> None:
        self._place_results = place_results or {}
        self._nearby_results = nearby_results or []
        self.search_calls: list[tuple[str, str | None, str | None]] = []
        self.nearby_calls: list[tuple[str, float, float, int]] = []

    async def search_cache_version(self) -> str:
        return "0:test"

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
        self.search_calls.append((normalized_query, house_number, street_query))
        return list(self._place_results.get(normalized_query, []))[:limit]

    async def search_category_near_point(
        self,
        category: str,
        *,
        lat: float,
        lng: float,
        radius_meters: int = 1000,
        limit: int = 5,
    ) -> list[PlaceCandidate]:
        self.nearby_calls.append((category, lat, lng, radius_meters))
        return list(self._nearby_results)[:limit]


class _FakeResultMapping:
    def __init__(self, rows: list[dict[str, Any]]) -> None:
        self._rows = rows

    def all(self) -> list[dict[str, Any]]:
        return self._rows


class _FakeExecuteResult:
    def __init__(self, rows: list[dict[str, Any]]) -> None:
        self._rows = rows

    def mappings(self) -> _FakeResultMapping:
        return _FakeResultMapping(self._rows)


class _FakeAsyncSession:
    def __init__(self, responses: list[list[dict[str, Any]]]) -> None:
        self._responses = list(responses)
        self.calls: list[dict[str, Any]] = []

    async def execute(self, statement: Any, params: dict[str, Any]) -> _FakeExecuteResult:
        self.calls.append(params)
        rows = self._responses.pop(0) if self._responses else []
        return _FakeExecuteResult(rows)


def _local_ipv4_url(url: str) -> str:
    return url.replace("://localhost:", "://127.0.0.1:").replace("@localhost:", "@127.0.0.1:")


@asynccontextmanager
async def _live_session() -> AsyncIterator[AsyncSession]:
    engine = create_async_engine(_local_ipv4_url(settings.database_url), pool_pre_ping=True)
    session_factory = async_sessionmaker(
        bind=engine,
        class_=AsyncSession,
        expire_on_commit=False,
    )
    try:
        async with session_factory() as session:
            yield session
    finally:
        await engine.dispose()


@pytest.fixture
async def taxonomy_session() -> AsyncIterator[AsyncSession]:
    async with _live_session() as session:
        for table in ("places", "place_sources", "place_search_tags", "place_search_tag_revision"):
            await session.execute(text(
                f"CREATE TEMP TABLE {table} (LIKE public.{table} INCLUDING ALL) ON COMMIT DROP"
            ))
        await session.execute(text("INSERT INTO place_search_tag_revision DEFAULT VALUES"))
        await session.execute(text("""
            INSERT INTO places (id, osm_type, osm_id, name, category, house_number, street, location)
            SELECT id, 'node', id, name, category, house, street,
                CAST(ST_SetSRID(ST_MakePoint(106.70, 10.77), 4326) AS geography)
            FROM (VALUES
                (1, 'Nhà thờ Đức Bà', 'landmark', NULL, NULL),
                (2, 'Điểm nhận bưu kiện', 'address', '120', 'Nguyễn Huệ'),
                (3, 'Aoba', 'restaurant', NULL, NULL),
                (4, 'Kumo', 'restaurant', NULL, NULL),
                (5, 'Midori', 'restaurant', NULL, NULL),
                (6, 'Midori Moon', 'restaurant', NULL, NULL),
                (7, 'Quán sushi Midori', 'restaurant', NULL, NULL),
                (8, 'Một góc nhỏ', 'cafe', NULL, NULL),
                (9, 'Điểm giao hàng', 'address', '120', 'Nguyễn Huy'),
                (10, 'Midori Star', 'restaurant', NULL, NULL),
                (11, 'Căn nhà xưa', 'landmark', NULL, NULL)
            ) AS fixture(id, name, category, house, street)
        """))
        await session.execute(text("""
            INSERT INTO place_sources
                (source, source_id, place_id, source_release, match_method, properties)
            SELECT 'test', CAST(place_id AS text), place_id, 'test', 'name_distance',
                jsonb_build_object(
                    'taxonomy', jsonb_build_object(
                        'primary', label,
                        'alternates', CASE WHEN place_id = 10 THEN jsonb_build_array('sushi') END
                    ),
                    'basic_category', CASE WHEN place_id = 11 THEN 'museum' ELSE 'restaurant' END
                )
            FROM (VALUES
                (3, 'restaurant'), (4, 'sushi_restaurant'), (5, 'restaurant'),
                (6, 'sushi_restaurant'), (10, 'sushi_restaurant'), (11, 'history_museum')
            ) AS fixture(place_id, label)
        """))
        await session.execute(text("SELECT refresh_place_search_tags()"))
        yield session


def test_vietnamese_normalization_and_abbreviations() -> None:
    assert strip_vietnamese_accents("Đường Nguyễn Huệ, Đức Bà") == "Duong Nguyen Hue, Duc Ba"
    assert (
        normalize_vietnamese_query("120 Nguyễn Huệ, Q.1, TP.HCM")
        == "120 nguyen hue quan 1 ho chi minh"
    )
    assert normalize_vietnamese_query("Đ. Lê Lợi, P. Bến Nghé, Q1") == (
        "duong le loi phuong ben nghe quan 1"
    )
    assert normalize_vietnamese_query("79 Tạ Hiện, P.2, Q.12, TPHCM") == (
        "79 ta hien phuong 2 quan 12 ho chi minh"
    )


def test_parse_address_query_extracts_house_number_and_street() -> None:
    assert parse_address_query("120 nguyen hue quan 1 ho chi minh") == ("120", "nguyen hue")
    assert parse_address_query("79 ta hien cat lai") == ("79", "ta hien cat lai")
    assert parse_address_query("120/5b duong nguyen hue") == ("120/5b", "nguyen hue")
    assert parse_address_query("landmark 81") == (None, None)


def test_normalize_category_maps_vietnamese_aliases() -> None:
    assert normalize_category("quán cà phê") == "cafe"
    assert normalize_category("trà sữa") == "cafe"
    assert normalize_category("cây xăng") == "gas_station"
    assert normalize_category("nhà thuốc") == "pharmacy"
    assert normalize_category("bệnh viện") == "hospital"
    assert normalize_category("siêu thị") == "supermarket"
    assert normalize_category("cửa hàng tiện lợi") == "convenience"
    assert normalize_category("ngân hàng") == "bank"
    assert normalize_category("quán ăn") == "restaurant"


def test_format_address_avoids_duplicate_house_number() -> None:
    assert (
        _format_address("120", "120 Nguyễn Huệ", "Bến Nghé", "Quận 1", "Ho Chi Minh City")
        == "120 Nguyễn Huệ, Bến Nghé, Quận 1, Ho Chi Minh City"
    )
    assert (
        _format_address("120", "Nguyễn Huệ", None, "Quận 1", "Ho Chi Minh City")
        == "120 Nguyễn Huệ, Quận 1, Ho Chi Minh City"
    )


async def test_repository_triggers_street_fallback_and_clamps_confidence() -> None:
    fake_session = _FakeAsyncSession(
        responses=[
            [],
            [
                {
                    "id": 42,
                    "name": "Nguyễn Huệ",
                    "category": "street",
                    "house_number": None,
                    "street": "Nguyễn Huệ",
                    "ward": "Bến Nghé",
                    "district": "Quận 1",
                    "city": "Ho Chi Minh City",
                    "lat": 10.7745,
                    "lng": 106.7035,
                    "confidence": 0.95,
                }
            ],
        ]
    )
    repo = PlaceRepository(fake_session)  # type: ignore[arg-type]
    results = await repo.search_places(
        "120 nguyen hue",
        house_number="120",
        street_query="nguyen hue",
        limit=5,
    )

    assert len(fake_session.calls) == 2
    assert len(results) == 1
    assert results[0].source == "postgis_street_fallback"
    assert results[0].confidence == 0.72
    assert results[0].address == "Nguyễn Huệ, Bến Nghé, Quận 1, Ho Chi Minh City"


async def test_geocoding_service_caches_and_hits_redis() -> None:
    candidate = PlaceCandidate(
        id=1,
        name="Landmark 81",
        category="landmark",
        address="720A Điện Biên Phủ, Bình Thạnh, Ho Chi Minh City",
        lat=10.7950,
        lng=106.7218,
        confidence=0.98,
        source="postgis_direct",
    )
    repo = FakePlaceRepository(place_results={"landmark 81": [candidate]})
    cache = InMemoryRedisStub()
    service = GeocodingService(repository=repo, cache_client=cache, cache_ttl_seconds=3600)  # type: ignore[arg-type]

    first = await service.search_place("Landmark 81", limit=5, request_id="req-1")
    second = await service.search_place("  landmark   81 ", limit=5, request_id="req-2")

    assert first.resolved is True
    assert first.cache_hit is False
    assert first.best_match is not None
    assert first.best_match.name == "Landmark 81"
    assert second.resolved is True
    assert second.cache_hit is True
    assert len(repo.search_calls) == 1
    assert len(cache.get_calls) == 2
    assert len(cache.set_calls) == 1


async def test_geocoding_service_unresolved_never_fabricates_coordinates() -> None:
    weak_candidate = PlaceCandidate(
        id=99,
        name="Random Place",
        category="place",
        lat=10.75,
        lng=106.66,
        confidence=0.22,
        source="postgis_direct",
    )
    repo = FakePlaceRepository(
        place_results={
            "dia chi khong ton tai xyz": [weak_candidate],
            "khong ton tai": [],
        }
    )
    service = GeocodingService(repository=repo, cache_client=None)  # type: ignore[arg-type]

    unresolved_direct = await service.search_place("Địa chỉ không tồn tại XYZ")
    assert unresolved_direct.resolved is False
    assert unresolved_direct.best_match is None
    assert unresolved_direct.candidates == []

    unresolved_nearby = await service.search_category_near_landmark(
        "quán cà phê",
        "Không tồn tại",
        radius_meters=1000,
    )
    assert unresolved_nearby.resolved is False
    assert unresolved_nearby.landmark is None
    assert unresolved_nearby.best_match is None
    assert repo.nearby_calls == []


@pytest.mark.parametrize("confidence", [0.35, 0.4031, 0.49])
async def test_incidental_word_matches_remain_suggestions(confidence: float) -> None:
    candidate = PlaceCandidate(
        id=99,
        name="A restaurant sharing only some query words",
        category="restaurant",
        lat=10.77,
        lng=106.70,
        confidence=confidence,
        source="postgis_direct",
    )
    query = "Unrecognized destination with incidental words"
    normalized = normalize_vietnamese_query(query)
    repo = FakePlaceRepository(place_results={normalized: [candidate]})
    cache = InMemoryRedisStub()
    cache.store[f"geocode:v2:q:{normalized}:5"] = {
        "query": query,
        "normalized_query": normalized,
        "resolved": True,
        "candidates": [candidate.model_dump()],
        "best_match": candidate.model_dump(),
    }
    service = GeocodingService(repository=repo, cache_client=cache)  # type: ignore[arg-type]
    result = await service.search_place(query)
    assert result.cache_hit is False
    assert result.resolved is False and result.best_match is None
    assert result.candidates == [candidate]
    nearby = await service.search_category_near_landmark("cafe", query)
    assert nearby.resolved is False and nearby.landmark is None
    assert repo.nearby_calls == []


async def test_geocoding_service_flags_ambiguous_close_candidates() -> None:
    cand_a = PlaceCandidate(
        id=10,
        name="Chợ Bến Thành",
        category="market",
        lat=10.7725,
        lng=106.6980,
        confidence=0.72,
        source="postgis_direct",
    )
    cand_b = PlaceCandidate(
        id=11,
        name="Bến Thành Station",
        category="transit",
        lat=10.7719,
        lng=106.6985,
        confidence=0.69,
        source="postgis_direct",
    )
    repo = FakePlaceRepository(place_results={"ben thanh": [cand_a, cand_b]})
    service = GeocodingService(repository=repo, cache_client=None)  # type: ignore[arg-type]

    result = await service.search_place("Bến Thành")
    assert result.resolved is True
    assert result.needs_disambiguation is True
    assert result.best_match is not None
    assert result.best_match.id == 10


async def test_geocoding_service_category_near_landmark_resolves_with_stub() -> None:
    landmark = PlaceCandidate(
        id=5,
        name="Nhà thờ Đức Bà",
        category="landmark",
        lat=10.7798,
        lng=106.6990,
        confidence=0.95,
        source="postgis_direct",
    )
    cafe = PlaceCandidate(
        id=105,
        name="Highlands Coffee",
        category="cafe",
        lat=10.7804,
        lng=106.6996,
        confidence=0.92,
        distance_meters=94.0,
        source="postgis_category_nearby",
    )
    repo = FakePlaceRepository(
        place_results={"nha tho duc ba": [landmark]},
        nearby_results=[cafe],
    )
    cache = InMemoryRedisStub()
    service = GeocodingService(repository=repo, cache_client=cache, cache_ttl_seconds=3600)  # type: ignore[arg-type]

    first = await service.search_category_near_landmark(
        "quán cà phê",
        "Nhà thờ Đức Bà",
        radius_meters=1000,
    )
    second = await service.search_category_near_landmark(
        "cafe",
        "Nha tho Duc Ba",
        radius_meters=1000,
    )

    assert first.resolved is True
    assert first.cache_hit is False
    assert first.landmark is not None
    assert first.landmark.name == "Nhà thờ Đức Bà"
    assert first.best_match is not None
    assert first.best_match.name == "Highlands Coffee"
    assert first.best_match.distance_meters == 94.0
    assert second.cache_hit is True
    assert len(repo.nearby_calls) == 1


async def test_geocode_api_ranks_taxonomy_and_refreshes_cached_results(
    taxonomy_session: AsyncSession, monkeypatch: pytest.MonkeyPatch,
) -> None:
    cache = InMemoryRedisStub()

    async def use_taxonomy_session() -> AsyncIterator[AsyncSession]:
        yield taxonomy_session

    monkeypatch.setitem(app.dependency_overrides, get_db_session, use_taxonomy_session)
    monkeypatch.setitem(app.dependency_overrides, get_redis_client, lambda: cache)
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://testserver"
    ) as client:
        for query in ("Nhà thờ Đức Bà", "Nha tho Duc Ba", "120 Nguyễn Huệ"):
            result = await client.get("/api/v1/geocode", params={"q": query})
            assert result.status_code == 200
            payload = result.json()
            expected_id = 2 if query.startswith("120") else 1
            assert payload["best_match"]["id"] == payload["candidates"][0]["id"] == expected_id
            assert payload["best_match"]["tag_match"] is False

        payload = (await client.get("/api/v1/geocode", params={"q": "quán sushi"})).json()
        assert payload["resolved"] is False and payload["best_match"] is None
        assert {item["id"] for item in payload["candidates"][:3]} == {4, 6, 10}
        assert payload["candidates"][3]["id"] in {3, 5}
        kumo = next(item for item in payload["candidates"] if item["id"] == 4)
        assert kumo["confidence"] == 0 and kumo["tag_match"] is True
        cached = (await client.get("/api/v1/geocode", params={"q": "quan sushi"})).json()
        assert cached["cache_hit"] is True and cached["candidates"] == payload["candidates"]

        mixed = (await client.get("/api/v1/geocode", params={"q": "Midori quán sushi"})).json()
        assert mixed["best_match"] is not None
        ids = [item["id"] for item in mixed["candidates"]]
        assert ids.index(6) < ids.index(10) < ids.index(5)

        nearby = (await client.get("/api/v1/geocode", params={
            "category": "quán cà phê", "landmark": "Nhà thờ Đức Bà"
        })).json()
        assert nearby["landmark"]["id"] == 1 and nearby["best_match"]["id"] == 8

        raw_tag = (await client.get("/api/v1/geocode", params={"q": "history_museum"})).json()
        assert raw_tag["best_match"] is None and raw_tag["candidates"][0]["id"] == 11

        await taxonomy_session.execute(text(
            "UPDATE place_sources SET properties = jsonb_build_object('basic_category', 'restaurant') "
            "WHERE place_id = 4"
        ))
        assert await taxonomy_session.scalar(text("SELECT refresh_place_search_tags()")) == 1
        refreshed = (await client.get("/api/v1/geocode", params={"q": "quán sushi"})).json()
        assert refreshed["cache_hit"] is False
        assert {item["id"] for item in refreshed["candidates"][:2]} == {6, 10}


async def test_tag_weight_changes_rank_within_group_without_changing_resolution(
    taxonomy_session: AsyncSession, monkeypatch: pytest.MonkeyPatch,
) -> None:
    service = GeocodingService(PlaceRepository(taxonomy_session), InMemoryRedisStub())
    query = "quán sushi Midori"
    unknown = "quán sushi zzzqxx"

    monkeypatch.setitem(_NAME_TAG_RANKING_WEIGHTS, "rank_tag_weight", 0.0)
    name_ranked = await service.search_place(query, limit=10)
    assert [item.id for item in name_ranked.candidates[:2]] == [7, 5]
    unresolved = await service.search_place(unknown)
    assert unresolved.best_match is None and unresolved.candidates

    monkeypatch.setitem(_NAME_TAG_RANKING_WEIGHTS, "rank_tag_weight", 0.5)
    tag_ranked = await service.search_place(query, limit=10)
    assert tag_ranked.cache_hit is False
    assert [item.id for item in tag_ranked.candidates[:3]] == [7, 6, 10]
    assert name_ranked.best_match == tag_ranked.best_match
    assert {item.id: item.confidence for item in name_ranked.candidates} == {
        item.id: item.confidence for item in tag_ranked.candidates
    }
    assert (await service.search_place(unknown)).best_match is None


@pytest.mark.asyncio
async def test_live_postgis_direct_queries_and_redis_cache() -> None:
    redis_client = RedisCacheClient(_local_ipv4_url(settings.redis_url))
    test_keys: list[str] = []
    try:
        async with _live_session() as session:
            service = GeocodingService(
                repository=PlaceRepository(session),
                cache_client=redis_client,
                cache_ttl_seconds=120,
            )
            prefix = await service._cache_prefix()
            test_keys = [f"{prefix}:q:{query}:5" for query in (
                "120 nguyen hue quan 1", "landmark 81"
            )]
            await redis_client._client.delete(*test_keys)

            nguyen_hue = await service.search_place("120 Nguyễn Huệ, Q.1", limit=5)
            assert nguyen_hue.resolved is True
            assert nguyen_hue.cache_hit is False
            assert nguyen_hue.best_match is not None
            assert 10.75 <= nguyen_hue.best_match.lat <= 10.80
            assert 106.68 <= nguyen_hue.best_match.lng <= 106.72
            assert 0.35 <= nguyen_hue.best_match.confidence <= 1.0

            nguyen_hue_cached = await service.search_place("120 Nguyen Hue, Q1", limit=5)
            assert nguyen_hue_cached.resolved is True
            assert nguyen_hue_cached.cache_hit is True

            landmark_81 = await service.search_place("Landmark 81", limit=5)
            assert landmark_81.resolved is True
            assert landmark_81.best_match is not None
            assert 10.78 <= landmark_81.best_match.lat <= 10.81
            assert 106.71 <= landmark_81.best_match.lng <= 106.74
            assert landmark_81.best_match.confidence >= 0.50
    finally:
        if test_keys:
            await redis_client._client.delete(*test_keys)
        await redis_client.close()


@pytest.mark.asyncio
async def test_live_postgis_category_near_landmark_nha_tho_duc_ba() -> None:
    redis_client = RedisCacheClient(_local_ipv4_url(settings.redis_url))
    test_keys: list[str] = []
    try:
        async with _live_session() as session:
            service = GeocodingService(
                repository=PlaceRepository(session),
                cache_client=redis_client,
                cache_ttl_seconds=120,
            )
            prefix = await service._cache_prefix()
            test_keys = [
                f"{prefix}:nearby:cafe:nha tho duc ba:1000:5",
                f"{prefix}:q:nha tho duc ba:3",
            ]
            await redis_client._client.delete(*test_keys)
            result = await service.search_category_near_landmark(
                "quán cà phê",
                "Nhà thờ Đức Bà",
                radius_meters=1000,
                limit=5,
            )

            assert result.resolved is True
            assert result.category == "cafe"
            assert result.landmark is not None
            assert 10.77 <= result.landmark.lat <= 10.79
            assert 106.69 <= result.landmark.lng <= 106.71
            assert result.best_match is not None
            assert result.best_match.source == "postgis_category_nearby"
            assert result.best_match.distance_meters is not None
            assert result.best_match.distance_meters <= 1000.0
            assert all(
                cand.distance_meters is not None and cand.distance_meters <= 1000.0
                for cand in result.candidates
            )
    finally:
        if test_keys:
            await redis_client._client.delete(*test_keys)
        await redis_client.close()


@pytest.mark.asyncio
async def test_live_unreachable_redis_logs_warning_and_succeeds() -> None:
    broken_redis = RedisCacheClient(
        "redis://127.0.0.1:16399/0",
        socket_connect_timeout=0.2,
        socket_timeout=0.2,
    )
    try:
        async with _live_session() as session:
            service = GeocodingService(
                repository=PlaceRepository(session),
                cache_client=broken_redis,
                cache_ttl_seconds=120,
            )

            with capture_logs() as cap_logs:
                result = await service.search_place("Landmark 81", limit=5, request_id="redis-down")

            assert result.resolved is True
            assert result.cache_hit is False
            assert result.best_match is not None
            assert 10.78 <= result.best_match.lat <= 10.81
            assert 106.71 <= result.best_match.lng <= 106.74

            warning_events = [
                entry
                for entry in cap_logs
                if entry.get("log_level") == "warning"
                and entry.get("event") == "redis_cache_bypass"
            ]
            assert len(warning_events) >= 1
    finally:
        await broken_redis.close()

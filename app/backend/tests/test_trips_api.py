"""Integration and unit tests for FastAPI trip planning, geocoding, rate limiting, and metrics."""

from __future__ import annotations

import json
import uuid
from typing import Any

import httpx
import pytest
from fastapi.testclient import TestClient
from sqlalchemy import text

from app.api.v1.router import (
    get_llm_client,
    get_osrm_client,
    get_redis_client,
)
from app.clients.llm_client import LLMClient, LLMErrorCode, LLMParserError
from app.clients.osrm_client import OSRMClient, OSRMClientError
from app.clients.redis_client import RedisCacheClient
from app.core.config import settings
from app.core.database import async_session_factory, close_database_engine
from app.core.logging import configure_logging
from app.main import app
from app.schemas.prompt_parser import (
    LLMAddStopParseResult,
    LLMParseResult,
    ParsedAddStopIntent,
    ParsedStopIntent,
    ParsedTripIntent,
)


class _StubLLMClient(LLMClient):
    """Deterministic LLMClient stub returning a fixed intent or raising a domain error."""

    def __init__(
        self,
        *,
        intent: ParsedTripIntent | None = None,
        add_stop_intent: ParsedAddStopIntent | None = None,
        error: LLMParserError | None = None,
    ) -> None:
        super().__init__(providers=[], total_timeout_seconds=5.0)
        self._intent = intent
        self._add_stop_intent = add_stop_intent
        self._error = error

    async def parse_trip_prompt(
        self,
        prompt: str,
        *,
        request_id: str | None = None,
    ) -> LLMParseResult:
        if self._error is not None:
            raise self._error
        assert self._intent is not None
        return LLMParseResult(
            intent=self._intent,
            provider_name="stub-llm",
            model="stub-model",
            latency_ms=4.2,
        )

    async def parse_add_stop_prompt(
        self,
        prompt: str,
        *,
        existing_stop_labels: Any = (),
        request_id: str | None = None,
    ) -> LLMAddStopParseResult:
        if self._error is not None:
            raise self._error
        assert self._add_stop_intent is not None
        return LLMAddStopParseResult(
            intent=self._add_stop_intent,
            provider_name="stub-llm",
            model="stub-model",
            latency_ms=3.1,
        )


class _FailingOSRMClient(OSRMClient):
    """OSRMClient stub simulating an OSRM outage."""

    def __init__(self) -> None:
        super().__init__(base_url="http://127.0.0.1:5999", timeout_seconds=0.2)

    async def route(self, stops: Any) -> Any:
        raise OSRMClientError("Simulated OSRM outage", status_code=503, is_timeout=True)

    async def trip(
        self,
        stops: Any,
        *,
        roundtrip: bool = False,
        fix_destination: bool = False,
    ) -> Any:
        raise OSRMClientError("Simulated OSRM outage", status_code=503, is_timeout=True)


async def _delete_trip_row(trip_id: str) -> None:
    async with async_session_factory() as session:
        await session.execute(
            text("DELETE FROM trips WHERE id = CAST(:id AS uuid)"),
            {"id": trip_id},
        )
        await session.commit()
    await close_database_engine()


async def _clear_redis_keys(patterns: list[str]) -> None:
    redis_client = RedisCacheClient(settings.redis_url)
    try:
        for pattern in patterns:
            keys = [key async for key in redis_client._client.scan_iter(match=pattern)]
            if keys:
                await redis_client._client.delete(*keys)
    finally:
        await redis_client.close()


def test_plan_trip_from_prompt_live_postgis_osrm_redis_and_db_persistence() -> None:
    bruno_prompt = (
        "Xuất phát từ 79 Tạ Hiện Cát Lái, ghé mua cà phê gần Nhà thờ Đức Bà, "
        "giao hàng ở 120 Nguyễn Huệ và 45 Võ Văn Tần, cuối cùng về Landmark 81"
    )
    stub_intent = ParsedTripIntent(
        start=ParsedStopIntent(kind="direct_query", query="79 Tạ Hiện Cát Lái"),
        stops=[
            ParsedStopIntent(
                kind="category_near_landmark",
                category="cafe",
                landmark_query="Nhà thờ Đức Bà",
                radius_meters=1000,
            ),
            ParsedStopIntent(kind="direct_query", query="120 Nguyễn Huệ"),
            ParsedStopIntent(kind="direct_query", query="45 Võ Văn Tần"),
        ],
        end=ParsedStopIntent(kind="direct_query", query="Landmark 81"),
        return_to_start=False,
    )

    created_trip_ids: list[str] = []
    app.dependency_overrides[get_llm_client] = lambda: _StubLLMClient(intent=stub_intent)
    try:
        import asyncio

        asyncio.run(_clear_redis_keys(["route:v1:*", "ratelimit:v1:*"]))

        with TestClient(app) as client:
            registered = client.post("/api/v1/accounts/register", json={
                "email": f"route-owner-{uuid.uuid4().hex}@example.test",
                "password": "valid-route-owner-password",
            })
            assert registered.status_code == 201
            first_resp = client.post(
                "/api/v1/trips/plan",
                json={"prompt": bruno_prompt},
                headers={"X-Request-ID": "test-prompt-1"},
            )
            assert first_resp.status_code == 200
            first_data = first_resp.json()
            assert first_resp.headers.get("X-Request-ID") == "test-prompt-1"
            assert first_data["status"] == "planned"
            assert first_data["routing_mode"] == "osrm"
            assert first_data["cache_hit"] is False
            assert first_data["llm_provider"] == "stub-llm"
            assert first_data["duration_ms"] >= 0.0
            assert set(first_data["stage_timings_ms"].keys()) == {
                "llm_parse",
                "geocode",
                "routing",
                "db_persist",
            }
            assert first_data["trip_id"] is not None
            created_trip_ids.append(first_data["trip_id"])

            stops = first_data["stops"]
            assert len(stops) == 5
            assert stops[0]["is_start"] is True
            assert stops[-1]["is_end"] is True
            assert stops[0]["order_index"] == 1
            assert stops[-1]["order_index"] == 5
            assert "Landmark 81" in stops[-1]["label"]

            geometry = first_data["geometry"]
            assert geometry["type"] == "LineString"
            assert len(geometry["coordinates"]) >= 5
            for lng, lat in geometry["coordinates"]:
                assert 106.4 <= lng <= 107.1
                assert 10.5 <= lat <= 11.1

            second_resp = client.post(
                "/api/v1/trips/plan",
                json={"prompt": bruno_prompt},
                headers={"X-Request-ID": "test-prompt-2"},
            )
            assert second_resp.status_code == 200
            second_data = second_resp.json()
            assert second_data["status"] == "planned"
            assert second_data["cache_hit"] is True
            assert second_data["trip_id"] is not None
            created_trip_ids.append(second_data["trip_id"])

            detail_resp = client.get(f"/api/v1/trips/{first_data['trip_id']}")
            assert detail_resp.status_code == 200
            detail_data = detail_resp.json()
            assert detail_data["trip_id"] == first_data["trip_id"]
            assert detail_data["raw_prompt"] == bruno_prompt
            assert detail_data["routing_mode"] == "osrm"
            assert len(detail_data["stops"]) == 5
    finally:
        app.dependency_overrides.clear()
        import asyncio

        for tid in created_trip_ids:
            asyncio.run(_delete_trip_row(tid))
        asyncio.run(_clear_redis_keys(["route:v1:*", "ratelimit:v1:*"]))


def test_plan_trip_explicit_stops_pin_end_and_roundtrip() -> None:
    explicit_stops = [
        {
            "id": "ben-thanh",
            "label": "Chợ Bến Thành",
            "lat": 10.7725,
            "lng": 106.6980,
            "is_start": True,
        },
        {
            "id": "nguyen-hue",
            "label": "120 Nguyễn Huệ",
            "lat": 10.7745,
            "lng": 106.7035,
        },
        {
            "id": "landmark-81",
            "label": "Landmark 81",
            "lat": 10.7950,
            "lng": 106.7218,
        },
    ]

    created_trip_ids: list[str] = []
    try:
        with TestClient(app) as client:
            pinned_resp = client.post(
                "/api/v1/trips/plan",
                json={"stops": explicit_stops, "pin_end": True},
            )
            assert pinned_resp.status_code == 200
            pinned_data = pinned_resp.json()
            assert pinned_data["status"] == "planned"
            assert pinned_data["routing_mode"] == "osrm"
            assert pinned_data["stops"][0]["id"] == "ben-thanh"
            assert pinned_data["stops"][-1]["id"] == "landmark-81"
            created_trip_ids.append(pinned_data["trip_id"])

            roundtrip_resp = client.post(
                "/api/v1/trips/plan",
                json={"stops": explicit_stops, "return_to_start": True},
            )
            assert roundtrip_resp.status_code == 200
            roundtrip_data = roundtrip_resp.json()
            assert roundtrip_data["status"] == "planned"
            assert roundtrip_data["stops"][0]["id"] == "ben-thanh"
            assert roundtrip_data["stops"][-1]["id"] == "ben-thanh"
            assert len(roundtrip_data["stops"]) == 4
            created_trip_ids.append(roundtrip_data["trip_id"])
    finally:
        import asyncio

        for tid in created_trip_ids:
            asyncio.run(_delete_trip_row(tid))
        asyncio.run(_clear_redis_keys(["route:v1:*", "ratelimit:v1:*"]))


def test_plan_trip_osrm_failure_falls_back_to_haversine() -> None:
    explicit_stops = [
        {"id": "s1", "label": "Bến Thành", "lat": 10.7725, "lng": 106.6980, "is_start": True},
        {"id": "s2", "label": "Đức Bà", "lat": 10.7798, "lng": 106.6990},
        {"id": "s3", "label": "Landmark 81", "lat": 10.7950, "lng": 106.7218, "is_end": True},
    ]
    created_trip_ids: list[str] = []
    app.dependency_overrides[get_osrm_client] = lambda: _FailingOSRMClient()
    try:
        import asyncio

        asyncio.run(_clear_redis_keys(["route:v1:*", "ratelimit:v1:*"]))

        with TestClient(app) as client:
            resp = client.post("/api/v1/trips/plan", json={"stops": explicit_stops})
            assert resp.status_code == 200
            data = resp.json()
            assert data["status"] == "planned"
            assert data["routing_mode"] == "fallback_haversine"
            assert data["warning"] is not None
            assert "đường thẳng" in data["warning"].lower()
            assert data["total_distance_meters"] > 0.0
            assert data["geometry"]["type"] == "LineString"
            assert len(data["geometry"]["coordinates"]) == 3
            created_trip_ids.append(data["trip_id"])

            metrics_resp = client.get("/api/v1/metrics")
            assert metrics_resp.status_code == 200
            assert metrics_resp.json()["trip_plan_fallback_haversine_total"] >= 1
    finally:
        app.dependency_overrides.clear()
        import asyncio

        for tid in created_trip_ids:
            asyncio.run(_delete_trip_row(tid))
        asyncio.run(_clear_redis_keys(["ratelimit:v1:registration:testclient"]))


def test_plan_trip_unresolved_stop_returns_needs_disambiguation() -> None:
    intent = ParsedTripIntent(
        start=ParsedStopIntent(kind="direct_query", query="Landmark 81"),
        stops=[ParsedStopIntent(kind="direct_query", query="Địa chỉ không tồn tại XYZ 99999")],
        end=None,
    )
    app.dependency_overrides[get_llm_client] = lambda: _StubLLMClient(intent=intent)
    try:
        with TestClient(app) as client:
            resp = client.post(
                "/api/v1/trips/plan",
                json={"prompt": "Từ Landmark 81 đến Địa chỉ không tồn tại XYZ 99999"},
            )
            assert resp.status_code == 200
            data = resp.json()
            assert data["status"] == "needs_disambiguation"
            assert data["trip_id"] is None
            assert data["geometry"] is None
            assert data["routing_mode"] is None
            assert len(data["resolved_stops"]) == 1
            assert "Landmark 81" in data["resolved_stops"][0]["label"]
            assert len(data["unresolved_stops"]) == 1
            assert data["unresolved_stops"][0]["reason"] == "not_found"

            metrics_resp = client.get("/api/v1/metrics")
            assert metrics_resp.status_code == 200
            assert metrics_resp.json()["trip_plan_unresolved_total"] >= 1
    finally:
        app.dependency_overrides.clear()


def test_plan_trip_missing_start_and_current_location_prompts_user() -> None:
    intent = ParsedTripIntent(
        start=None,
        stops=[
            ParsedStopIntent(kind="direct_query", query="120 Nguyễn Huệ"),
            ParsedStopIntent(kind="direct_query", query="Landmark 81"),
        ],
        end=None,
    )
    app.dependency_overrides[get_llm_client] = lambda: _StubLLMClient(intent=intent)
    try:
        with TestClient(app) as client:
            missing_gps_resp = client.post(
                "/api/v1/trips/plan",
                json={"prompt": "Đi 120 Nguyễn Huệ rồi qua Landmark 81"},
            )
            assert missing_gps_resp.status_code == 200
            missing_data = missing_gps_resp.json()
            assert missing_data["status"] == "needs_disambiguation"
            assert any(
                item["reason"] == "missing_start_location"
                for item in missing_data["unresolved_stops"]
            )

            with_gps_resp = client.post(
                "/api/v1/trips/plan",
                json={
                    "prompt": "Đi 120 Nguyễn Huệ rồi qua Landmark 81",
                    "current_location": {"lat": 10.7725, "lng": 106.6980, "label": "My GPS"},
                },
            )
            assert with_gps_resp.status_code == 200
            with_gps_data = with_gps_resp.json()
            assert with_gps_data["status"] == "planned"
            assert with_gps_data["stops"][0]["label"] == "My GPS"
            assert with_gps_data["stops"][0]["is_start"] is True
            tid = with_gps_data["trip_id"]
    finally:
        app.dependency_overrides.clear()

    if tid:
        import asyncio

        asyncio.run(_delete_trip_row(tid))


def test_plan_trip_llm_errors_return_clean_codes_and_hide_secrets(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    secret_value = "sk-super-secret-do-not-leak-12345"
    monkeypatch.setenv("STOPRA_TEST_SECRET_KEY", secret_value)

    async def _fail_transport(request: httpx.Request) -> httpx.Response:
        raise httpx.ConnectTimeout("Timed out connecting to provider", request=request)

    failing_llm = LLMClient(
        providers=[
            {
                "name": "test-provider",
                "base_url": "https://invalid.example.test/v1",
                "model": "test-model",
                "api_key_env": "STOPRA_TEST_SECRET_KEY",
                "timeout_seconds": 0.5,
                "max_retries": 0,
                "retry_backoff_seconds": 0.0,
            }
        ],
        total_timeout_seconds=1.0,
        http_client=httpx.AsyncClient(transport=httpx.MockTransport(_fail_transport)),
    )

    app.dependency_overrides[get_llm_client] = lambda: failing_llm
    try:
        with TestClient(app) as client:
            resp_503 = client.post("/api/v1/trips/plan", json={"prompt": "Đi từ Chợ Bến Thành đến Landmark 81"})
            assert resp_503.status_code == 503
            body_text = resp_503.text
            assert secret_value not in body_text
            assert resp_503.json()["code"] == "LLM_UNAVAILABLE"

        app.dependency_overrides[get_llm_client] = lambda: _StubLLMClient(
            error=LLMParserError(
                code=LLMErrorCode.STOP_COUNT_OUT_OF_RANGE,
                message="A trip must contain between 2 and 15 stops.",
                status_code=422,
            )
        )
        with TestClient(app) as client:
            resp_422 = client.post("/api/v1/trips/plan", json={"prompt": "Chỉ đi Landmark 81"})
            assert resp_422.status_code == 422
            assert resp_422.json()["code"] == "LLM_STOP_COUNT_OUT_OF_RANGE"

        app.dependency_overrides[get_llm_client] = lambda: _StubLLMClient(
            error=LLMParserError(
                code=LLMErrorCode.INVALID_SCHEMA,
                message="Invalid structure",
                status_code=502,
            )
        )
        with TestClient(app) as client:
            resp_schema = client.post("/api/v1/trips/plan", json={"prompt": "Đi từ A đến B"})
            assert resp_schema.status_code == 422
            assert resp_schema.json()["code"] == "LLM_INVALID_SCHEMA"
    finally:
        app.dependency_overrides.clear()


def test_geocode_endpoint_and_validation() -> None:
    with TestClient(app) as client:
        ok_resp = client.get("/api/v1/geocode", params={"q": "120 Nguyễn Huệ", "limit": 5})
        assert ok_resp.status_code == 200
        ok_data = ok_resp.json()
        assert ok_data["resolved"] is True
        assert ok_data["best_match"] is not None
        assert 10.74 <= ok_data["best_match"]["lat"] <= 10.80
        assert 106.68 <= ok_data["best_match"]["lng"] <= 106.73

        nearby_resp = client.get(
            "/api/v1/geocode",
            params={"category": "cafe", "landmark": "Nhà thờ Đức Bà", "limit": 5},
        )
        assert nearby_resp.status_code == 200
        assert nearby_resp.json()["resolved"] is True

        invalid_resp = client.get("/api/v1/geocode", params={"q": "   "})
        assert invalid_resp.status_code == 422
        assert invalid_resp.json()["code"] == "INVALID_GEOCODE_QUERY"

        limit_err = client.get("/api/v1/geocode", params={"q": "Landmark 81", "limit": 99})
        assert limit_err.status_code == 422


def test_rate_limiting_enforces_429_and_bypasses_when_redis_down(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(settings, "rate_limit_requests", 2)
    monkeypatch.setattr(settings, "rate_limit_window_seconds", 60)
    monkeypatch.setattr(
        settings,
        "trusted_proxy_ips",
        "127.0.0.1,::1,172.30.14.2,testclient",
    )
    unique_ip = f"10.20.30.{uuid.uuid4().int % 200 + 1}"

    try:
        with TestClient(app) as client:
            r1 = client.get(
                "/api/v1/geocode",
                params={"q": "Landmark 81"},
                headers={"X-Forwarded-For": unique_ip},
            )
            r2 = client.get(
                "/api/v1/geocode",
                params={"q": "Landmark 81"},
                headers={"X-Forwarded-For": unique_ip},
            )
            r3 = client.get(
                "/api/v1/geocode",
                params={"q": "Landmark 81"},
                headers={"X-Forwarded-For": unique_ip},
            )

            assert r1.status_code == 200
            assert r2.status_code == 200
            assert r3.status_code == 429
            assert r3.headers.get("Retry-After") == "60"
            assert r3.json()["code"] == "RATE_LIMIT_EXCEEDED"

            metrics = client.get("/api/v1/metrics").json()
            assert metrics["rate_limit_rejected_total"] >= 1

        broken_redis = RedisCacheClient(
            "redis://127.0.0.1:16399/0",
            socket_connect_timeout=0.1,
            socket_timeout=0.1,
        )
        app.dependency_overrides[get_redis_client] = lambda: broken_redis
        with TestClient(app) as client:
            bypass_resp = client.get(
                "/api/v1/geocode",
                params={"q": "Landmark 81"},
                headers={"X-Forwarded-For": unique_ip},
            )
            assert bypass_resp.status_code == 200
    finally:
        app.dependency_overrides.clear()
        import asyncio

        asyncio.run(broken_redis.close() if "broken_redis" in locals() else _noop())
        asyncio.run(_clear_redis_keys([f"ratelimit:v1:*:{unique_ip}"]))


async def _noop() -> None:
    return None


def test_get_trip_by_id_not_found_and_structured_logging(capsys: pytest.CaptureFixture[str]) -> None:
    configure_logging(settings.log_level, force=True)
    import asyncio

    asyncio.run(_clear_redis_keys(["ratelimit:v1:registration:testclient"]))
    try:
        with TestClient(app) as client:
            registered = client.post("/api/v1/accounts/register", json={
                "email": f"missing-trip-{uuid.uuid4().hex}@example.test",
                "password": "valid-route-owner-password",
            })
            assert registered.status_code == 201
            missing_resp = client.get("/api/v1/trips/00000000-0000-0000-0000-000000000000")
            assert missing_resp.status_code == 404
            assert missing_resp.json()["code"] == "TRIP_NOT_FOUND"

            metrics_resp = client.get("/api/v1/metrics")
            assert metrics_resp.status_code == 200
            metrics_data = metrics_resp.json()
            assert "GET /api/v1/trips/{trip_id} 404" in metrics_data["requests_total"]
            assert "stage_duration_ms_avg" in metrics_data
    finally:
        asyncio.run(_clear_redis_keys(["ratelimit:v1:registration:testclient"]))

    captured = capsys.readouterr()
    parsed_logs = [
        json.loads(line)
        for line in captured.out.splitlines()
        if line.strip().startswith("{")
    ]
    request_logs = [entry for entry in parsed_logs if entry.get("event") == "http_request_completed"]
    assert request_logs
    assert any(
        entry.get("status_code") == 404
        and "request_id" in entry
        and "timestamp" in entry
        and "level" in entry
        and "logger" in entry
        for entry in request_logs
    )


def _two_stop_ben_thanh_suoi_tien() -> list[dict[str, Any]]:
    return [
        {
            "id": "stop-ben-thanh",
            "label": "Chợ Bến Thành",
            "lat": 10.7725,
            "lng": 106.6980,
            "is_start": True,
            "is_end": False,
            "confidence": 0.99,
            "source": "postgis_direct",
            "address": "Lê Lợi, Quận 1",
        },
        {
            "id": "stop-suoi-tien",
            "label": "Suối Tiên",
            "lat": 10.8657,
            "lng": 106.8031,
            "is_start": False,
            "is_end": True,
            "confidence": 0.97,
            "source": "postgis_direct",
            "address": "120 Xa lộ Hà Nội, Thủ Đức",
        },
    ]


def test_add_stop_two_stop_route_before_destination_and_default_before_end() -> None:
    current_stops = _two_stop_ben_thanh_suoi_tien()
    before_intent = ParsedAddStopIntent(
        intent="add_stop",
        stop=ParsedStopIntent(kind="direct_query", query="Landmark 81 SkyView"),
        position="before_stop",
        reference_stop_query="Suối Tiên",
    )
    default_intent = ParsedAddStopIntent(
        intent="add_stop",
        stop=ParsedStopIntent(kind="direct_query", query="Landmark 81 SkyView"),
        position="before_end",
        reference_stop_query=None,
    )

    try:
        import asyncio

        asyncio.run(_clear_redis_keys(["route:v1:*", "ratelimit:v1:*"]))

        app.dependency_overrides[get_llm_client] = lambda: _StubLLMClient(
            add_stop_intent=before_intent
        )
        with TestClient(app) as client:
            resp_before = client.post(
                "/api/v1/trips/add-stop",
                json={
                    "current_stops": current_stops,
                    "prompt": "Ghé Landmark 81 trước khi đến Suối Tiên",
                },
            )
            assert resp_before.status_code == 200
            data_before = resp_before.json()
            assert data_before["status"] == "planned"
            assert data_before["inserted_index"] == 1
            assert len(data_before["stops"]) == 3
            assert data_before["stops"][0]["id"] == "stop-ben-thanh"
            assert data_before["stops"][0]["lat"] == 10.7725
            assert data_before["stops"][0]["lng"] == 106.6980
            assert "Landmark 81" in data_before["stops"][1]["label"]
            assert data_before["stops"][2]["id"] == "stop-suoi-tien"
            assert data_before["stops"][2]["lat"] == 10.8657
            assert data_before["stops"][2]["lng"] == 106.8031
            assert data_before["total_distance_meters"] > 0
            assert data_before["total_duration_seconds"] > 0
            assert len(data_before["legs"]) == 2

        app.dependency_overrides[get_llm_client] = lambda: _StubLLMClient(
            add_stop_intent=default_intent
        )
        with TestClient(app) as client:
            resp_default = client.post(
                "/api/v1/trips/add-stop",
                json={
                    "current_stops": current_stops,
                    "prompt": "Ghé Landmark 81 nữa",
                },
            )
            assert resp_default.status_code == 200
            data_default = resp_default.json()
            assert data_default["status"] == "planned"
            assert data_default["inserted_index"] == 1
            assert [s["id"] for s in data_default["stops"]] == [
                "stop-ben-thanh",
                data_default["added_stop_id"],
                "stop-suoi-tien",
            ]
    finally:
        app.dependency_overrides.clear()


def test_add_stop_multi_stop_preserves_existing_order_and_handles_ambiguous_or_conflicting_references() -> None:
    multi_stops = [
        {
            "id": "s-start",
            "label": "Chợ Bến Thành",
            "lat": 10.7725,
            "lng": 106.6980,
            "is_start": True,
            "is_end": False,
            "source": "postgis_direct",
            "confidence": 0.99,
        },
        {
            "id": "s-mid-1",
            "label": "Nhà thờ Đức Bà",
            "lat": 10.7798,
            "lng": 106.6990,
            "is_start": False,
            "is_end": False,
            "source": "postgis_direct",
            "confidence": 0.98,
        },
        {
            "id": "s-mid-2",
            "label": "Dinh Độc Lập",
            "lat": 10.7769,
            "lng": 106.6953,
            "is_start": False,
            "is_end": False,
            "source": "postgis_direct",
            "confidence": 0.98,
        },
        {
            "id": "s-end",
            "label": "Suối Tiên",
            "lat": 10.8657,
            "lng": 106.8031,
            "is_start": False,
            "is_end": True,
            "source": "postgis_direct",
            "confidence": 0.97,
        },
    ]

    try:
        # Insert after Nhà thờ Đức Bà -> index 2 (between s-mid-1 and s-mid-2).
        app.dependency_overrides[get_llm_client] = lambda: _StubLLMClient(
            add_stop_intent=ParsedAddStopIntent(
                intent="add_stop",
                stop=ParsedStopIntent(kind="direct_query", query="Landmark 81 SkyView"),
                position="after_stop",
                reference_stop_query="Nhà thờ Đức Bà",
            )
        )
        with TestClient(app) as client:
            resp_after = client.post(
                "/api/v1/trips/add-stop",
                json={
                    "current_stops": multi_stops,
                    "prompt": "Thêm Landmark 81 SkyView sau Nhà thờ Đức Bà",
                },
            )
            assert resp_after.status_code == 200
            data_after = resp_after.json()
            assert data_after["status"] == "planned"
            assert data_after["inserted_index"] == 2
            assert [s["id"] for s in data_after["stops"]] == [
                "s-start",
                "s-mid-1",
                data_after["added_stop_id"],
                "s-mid-2",
                "s-end",
            ]

        # Conflict: inserting before start stop requests clarification.
        app.dependency_overrides[get_llm_client] = lambda: _StubLLMClient(
            add_stop_intent=ParsedAddStopIntent(
                intent="add_stop",
                stop=ParsedStopIntent(kind="direct_query", query="Landmark 81 SkyView"),
                position="before_stop",
                reference_stop_query="Chợ Bến Thành",
            )
        )
        with TestClient(app) as client:
            resp_start_conflict = client.post(
                "/api/v1/trips/add-stop",
                json={
                    "current_stops": multi_stops,
                    "prompt": "Ghé Landmark 81 SkyView trước Chợ Bến Thành",
                },
            )
            assert resp_start_conflict.status_code == 200
            conflict_start = resp_start_conflict.json()
            assert conflict_start["status"] == "needs_placement_clarification"
            assert conflict_start["placement_clarification"]["reason"] == "reference_conflict_start"
            assert len(conflict_start["placement_clarification"]["options"]) == 3
            assert conflict_start["resolved_new_stop"] is not None

        # Conflict: inserting after end stop requests clarification.
        app.dependency_overrides[get_llm_client] = lambda: _StubLLMClient(
            add_stop_intent=ParsedAddStopIntent(
                intent="add_stop",
                stop=ParsedStopIntent(kind="direct_query", query="Landmark 81 SkyView"),
                position="after_stop",
                reference_stop_query="Suối Tiên",
            )
        )
        with TestClient(app) as client:
            resp_end_conflict = client.post(
                "/api/v1/trips/add-stop",
                json={
                    "current_stops": multi_stops,
                    "prompt": "Ghé Landmark 81 SkyView sau Suối Tiên",
                },
            )
            assert resp_end_conflict.status_code == 200
            assert (
                resp_end_conflict.json()["placement_clarification"]["reason"]
                == "reference_conflict_end"
            )

        # Missing reference stop requests clarification.
        app.dependency_overrides[get_llm_client] = lambda: _StubLLMClient(
            add_stop_intent=ParsedAddStopIntent(
                intent="add_stop",
                stop=ParsedStopIntent(kind="direct_query", query="Landmark 81 SkyView"),
                position="before_stop",
                reference_stop_query="Công viên Đầm Sen",
            )
        )
        with TestClient(app) as client:
            resp_missing = client.post(
                "/api/v1/trips/add-stop",
                json={
                    "current_stops": multi_stops,
                    "prompt": "Ghé Landmark 81 SkyView trước Công viên Đầm Sen",
                },
            )
            assert resp_missing.status_code == 200
            assert resp_missing.json()["placement_clarification"]["reason"] == "reference_not_found"

        # Ambiguous reference matching two existing stops requests clarification.
        ambiguous_stops = [
            multi_stops[0],
            {**multi_stops[1], "id": "hc-q1", "label": "Highlands Coffee Quận 1"},
            {**multi_stops[2], "id": "hc-bt", "label": "Highlands Coffee Bình Thạnh"},
            multi_stops[3],
        ]
        app.dependency_overrides[get_llm_client] = lambda: _StubLLMClient(
            add_stop_intent=ParsedAddStopIntent(
                intent="add_stop",
                stop=ParsedStopIntent(kind="direct_query", query="Landmark 81 SkyView"),
                position="before_stop",
                reference_stop_query="Highlands Coffee",
            )
        )
        with TestClient(app) as client:
            resp_ambiguous = client.post(
                "/api/v1/trips/add-stop",
                json={
                    "current_stops": ambiguous_stops,
                    "prompt": "Ghé Landmark 81 SkyView trước Highlands Coffee",
                },
            )
            assert resp_ambiguous.status_code == 200
            ambig_data = resp_ambiguous.json()
            assert ambig_data["status"] == "needs_placement_clarification"
            assert ambig_data["placement_clarification"]["reason"] == "reference_ambiguous"
            assert ambig_data["placement_clarification"]["matched_stop_ids"] == ["hc-q1", "hc-bt"]
    finally:
        app.dependency_overrides.clear()


def test_add_stop_unfound_and_duplicate_new_stop_returns_needs_disambiguation() -> None:
    current_stops = _two_stop_ben_thanh_suoi_tien()
    try:
        app.dependency_overrides[get_llm_client] = lambda: _StubLLMClient(
            add_stop_intent=ParsedAddStopIntent(
                intent="add_stop",
                stop=ParsedStopIntent(
                    kind="direct_query",
                    query="Địa điểm không tồn tại XYZ 99999",
                ),
                position="before_end",
            )
        )
        with TestClient(app) as client:
            resp_not_found = client.post(
                "/api/v1/trips/add-stop",
                json={
                    "current_stops": current_stops,
                    "prompt": "Ghé Địa điểm không tồn tại XYZ 99999 nữa",
                },
            )
            assert resp_not_found.status_code == 200
            nf_data = resp_not_found.json()
            assert nf_data["status"] == "needs_disambiguation"
            assert nf_data["inserted_index"] == 1
            assert nf_data["unresolved_stop"]["reason"] == "not_found"
            assert nf_data["stops"] == []
    finally:
        app.dependency_overrides.clear()


async def test_add_stop_duplicate_name_candidates_return_ambiguous_disambiguation() -> None:
    from app.schemas.geocoding import GeocodeSearchResult, PlaceCandidate
    from app.schemas.trip import AddStopToRouteRequest
    from app.services.trip_service import TripService

    class _DuplicateGeocodingStub:
        async def search_place(
            self,
            query: str,
            *,
            limit: int = 5,
            request_id: str | None = None,
        ) -> GeocodeSearchResult:
            branch_a = PlaceCandidate(
                id=101,
                name="Highlands Coffee",
                category="cafe",
                address="07 Công trường Lam Sơn, Quận 1",
                lat=10.7768,
                lng=106.7031,
                confidence=0.96,
                source="postgis_direct",
            )
            branch_b = PlaceCandidate(
                id=102,
                name="Highlands Coffee",
                category="cafe",
                address="720A Điện Biên Phủ, Bình Thạnh",
                lat=10.7949,
                lng=106.7219,
                confidence=0.95,
                source="postgis_direct",
            )
            return GeocodeSearchResult(
                query=query,
                normalized_query="highlands coffee",
                candidates=[branch_a, branch_b],
                resolved=True,
                best_match=branch_a,
                cache_hit=False,
                needs_disambiguation=False,
            )

    class _UnusedSession:
        def in_transaction(self) -> bool:
            return False

    service = TripService(
        session=_UnusedSession(),  # type: ignore[arg-type]
        geocoding_service=_DuplicateGeocodingStub(),  # type: ignore[arg-type]
        routing_service=None,
        trip_repository=None,  # type: ignore[arg-type]
        llm_client=_StubLLMClient(
            add_stop_intent=ParsedAddStopIntent(
                intent="add_stop",
                stop=ParsedStopIntent(kind="direct_query", query="Highlands Coffee"),
                position="before_end",
            )
        ),
    )
    req = AddStopToRouteRequest.model_validate(
        {
            "current_stops": _two_stop_ben_thanh_suoi_tien(),
            "prompt": "Ghé Highlands Coffee nữa",
        }
    )
    result = await service.add_stop_to_route(req, request_id="req-dup-test")
    assert result.status == "needs_disambiguation"
    assert result.inserted_index == 1
    assert result.stops == []
    assert result.unresolved_stop is not None
    assert result.unresolved_stop.reason == "ambiguous"
    assert len(result.unresolved_stop.candidates) == 2


def test_add_stop_explicit_works_during_llm_outage_and_enforces_15_stop_limit() -> None:
    current_stops = _two_stop_ben_thanh_suoi_tien()
    app.dependency_overrides[get_llm_client] = lambda: _StubLLMClient(
        error=LLMParserError(
            code=LLMErrorCode.UNAVAILABLE,
            message="AI parser is temporarily unavailable.",
            status_code=503,
        )
    )
    try:
        with TestClient(app) as client:
            # Prompt-based add-stop returns 503 LLM_UNAVAILABLE during AI outage.
            prompt_resp = client.post(
                "/api/v1/trips/add-stop",
                json={"current_stops": current_stops, "prompt": "Ghé Landmark 81 nữa"},
            )
            assert prompt_resp.status_code == 503
            assert prompt_resp.json()["code"] == "LLM_UNAVAILABLE"

            # Explicit coordinates from PlaceCard still succeed during AI outage.
            explicit_resp = client.post(
                "/api/v1/trips/add-stop",
                json={
                    "current_stops": current_stops,
                    "new_stop": {
                        "id": "search-81",
                        "label": "Landmark 81",
                        "lat": 10.7949,
                        "lng": 106.7219,
                        "source": "postgis_direct",
                        "confidence": 0.99,
                    },
                },
            )
            assert explicit_resp.status_code == 200
            explicit_data = explicit_resp.json()
            assert explicit_data["status"] == "planned"
            assert [s["id"] for s in explicit_data["stops"]] == [
                "stop-ben-thanh",
                "search-81",
                "stop-suoi-tien",
            ]
            assert explicit_data["stops"][1]["lat"] == 10.7949
            assert explicit_data["stops"][1]["lng"] == 106.7219

            # Route already at 15 stops is rejected cleanly before routing.
            fifteen_stops = [
                {
                    "id": f"stop-{idx}",
                    "label": f"Điểm {idx}",
                    "lat": 10.77 + idx * 0.002,
                    "lng": 106.69 + idx * 0.002,
                    "is_start": idx == 0,
                    "is_end": idx == 14,
                }
                for idx in range(15)
            ]
            max_resp = client.post(
                "/api/v1/trips/add-stop",
                json={
                    "current_stops": fifteen_stops,
                    "new_stop": {
                        "id": "stop-16",
                        "label": "Điểm vượt giới hạn",
                        "lat": 10.81,
                        "lng": 106.73,
                    },
                },
            )
            assert max_resp.status_code == 422
            assert max_resp.json()["code"] == "MAX_TRIP_STOPS_EXCEEDED"
    finally:
        app.dependency_overrides.clear()


def test_add_stop_osrm_outage_falls_back_preserving_order_and_never_overwrites_saved_trip() -> None:
    initial_stops = [
        {"id": "ben-thanh", "label": "Chợ Bến Thành", "lat": 10.7725, "lng": 106.6980, "is_start": True},
        {"id": "hang-xanh", "label": "Ngã tư Hàng Xanh", "lat": 10.8012, "lng": 106.7113, "is_end": True},
    ]
    created_trip_ids: list[str] = []
    try:
        with TestClient(app) as client:
            registered = client.post(
                "/api/v1/accounts/register",
                json={
                    "email": f"add-stop-owner-{uuid.uuid4().hex}@example.test",
                    "password": "valid-add-stop-password",
                },
            )
            assert registered.status_code == 201

            plan_resp = client.post(
                "/api/v1/trips/plan",
                json={"stops": initial_stops, "pin_end": True},
            )
            assert plan_resp.status_code == 200
            saved_trip_id = plan_resp.json()["trip_id"]
            assert saved_trip_id is not None
            created_trip_ids.append(saved_trip_id)

            # Now simulate OSRM outage and insert a stop that nearest-neighbor would otherwise reorder.
            app.dependency_overrides[get_osrm_client] = lambda: _FailingOSRMClient()
            add_resp = client.post(
                "/api/v1/trips/add-stop",
                json={
                    "current_stops": [
                        {
                            "id": "ben-thanh",
                            "label": "Chợ Bến Thành",
                            "lat": 10.7725,
                            "lng": 106.6980,
                            "is_start": True,
                            "is_end": False,
                        },
                        {
                            "id": "notre-dame",
                            "label": "Nhà thờ Đức Bà",
                            "lat": 10.7798,
                            "lng": 106.6990,
                            "is_start": False,
                            "is_end": False,
                        },
                        {
                            "id": "hang-xanh",
                            "label": "Ngã tư Hàng Xanh",
                            "lat": 10.8012,
                            "lng": 106.7113,
                            "is_start": False,
                            "is_end": True,
                        },
                    ],
                    "new_stop": {
                        "id": "landmark-81",
                        "label": "Landmark 81",
                        "lat": 10.7950,
                        "lng": 106.7218,
                    },
                    "insert_index": 1,
                },
            )
            assert add_resp.status_code == 200
            add_data = add_resp.json()
            assert add_data["status"] == "planned"
            assert add_data["routing_mode"] == "fallback_haversine"
            assert add_data["warning"] is not None
            assert "đường thẳng" in add_data["warning"].lower()
            assert [s["id"] for s in add_data["stops"]] == [
                "ben-thanh",
                "landmark-81",
                "notre-dame",
                "hang-xanh",
            ]

            # Original persisted trip snapshot remains completely unmodified.
            detail_resp = client.get(f"/api/v1/trips/{saved_trip_id}")
            assert detail_resp.status_code == 200
            detail_data = detail_resp.json()
            assert [s["id"] for s in detail_data["stops"]] == ["ben-thanh", "hang-xanh"]
    finally:
        app.dependency_overrides.clear()
        import asyncio

        for tid in created_trip_ids:
            asyncio.run(_delete_trip_row(tid))
        asyncio.run(_clear_redis_keys(["ratelimit:v1:registration:testclient"]))


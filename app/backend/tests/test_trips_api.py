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
from app.schemas.prompt_parser import LLMParseResult, ParsedStopIntent, ParsedTripIntent


class _StubLLMClient(LLMClient):
    """Deterministic LLMClient stub returning a fixed intent or raising a domain error."""

    def __init__(
        self,
        *,
        intent: ParsedTripIntent | None = None,
        error: LLMParserError | None = None,
    ) -> None:
        super().__init__(providers=[], total_timeout_seconds=5.0)
        self._intent = intent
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
            assert "straight-line" in data["warning"].lower()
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

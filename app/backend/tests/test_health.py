"""Smoke and degraded-mode tests for the backend health check endpoint."""

from fastapi.testclient import TestClient

from app.api.v1.router import get_db_health_checker, get_osrm_client, get_redis_client
from app.core.config import settings
from app.main import app


class _StubOSRMDown:
    async def check_health(self) -> bool:
        return False


class _StubRedisDown:
    async def check_health(self) -> bool:
        return False


def test_health_endpoint_returns_ok() -> None:
    with TestClient(app) as client:
        response = client.get("/api/v1/health")
    assert response.status_code == 200
    payload = response.json()
    assert payload["status"] == "ok"
    assert payload["service"] == "stopra-backend"
    assert payload["components"] == {
        "postgres": "ok",
        "redis": "ok",
        "osrm": "ok",
    }
    assert response.headers.get("X-Request-ID")


def test_health_endpoint_reports_degraded_when_dependencies_down() -> None:
    async def _db_down() -> bool:
        return False

    app.dependency_overrides[get_db_health_checker] = lambda: _db_down
    app.dependency_overrides[get_osrm_client] = lambda: _StubOSRMDown()
    app.dependency_overrides[get_redis_client] = lambda: _StubRedisDown()
    try:
        with TestClient(app) as client:
            response = client.get("/api/v1/health")
    finally:
        app.dependency_overrides.clear()

    assert response.status_code == 200
    payload = response.json()
    assert payload["status"] == "degraded"
    assert payload["service"] == "stopra-backend"
    assert payload["components"] == {
        "postgres": "down",
        "redis": "down",
        "osrm": "down",
    }


def test_live_endpoint_returns_ok_without_dependency_calls() -> None:
    def _unexpected_call() -> object:
        raise AssertionError("Liveness endpoint must not invoke dependency health checkers")

    app.dependency_overrides[get_db_health_checker] = _unexpected_call
    app.dependency_overrides[get_osrm_client] = _unexpected_call
    app.dependency_overrides[get_redis_client] = _unexpected_call
    try:
        with TestClient(app) as client:
            response = client.get("/api/v1/live")
    finally:
        app.dependency_overrides.clear()

    assert response.status_code == 200
    assert response.json() == {
        "status": "ok",
        "service": "stopra-backend",
        "environment": settings.app_env,
    }
    assert response.headers.get("X-Request-ID")

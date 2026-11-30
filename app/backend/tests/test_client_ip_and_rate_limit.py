"""Unit and HTTP integration tests for trusted-proxy client IP extraction and rate limiting."""

from __future__ import annotations

import uuid
from collections.abc import AsyncIterator
from typing import Any

import httpx
import pytest
from starlette.requests import Request

from app.api.v1.dependencies import get_client_ip, get_redis_client
from app.api.v1.router import get_llm_client
from app.clients.llm_client import LLMClient, LLMErrorCode, LLMParserError
from app.clients.redis_client import RedisCacheClient
from app.core.config import settings
from app.core.database import get_db_session
from app.main import create_app
from app.repositories.account_repository import AccountRepository
from app.repositories.agent_log_repository import AgentLogRepository


class _FakeRateLimitRedis(RedisCacheClient):
    """In-memory Redis stub tracking per-key request counters."""

    def __init__(self) -> None:
        self.counts: dict[str, int] = {}

    async def increment_with_expiry(
        self,
        key: str,
        window_seconds: int,
        *,
        request_id: str | None = None,
    ) -> int:
        _ = (window_seconds, request_id)
        self.counts[key] = self.counts.get(key, 0) + 1
        return self.counts[key]

    async def check_health(self) -> bool:
        return True

    async def close(self) -> None:
        return None


class _DummySession:
    async def commit(self) -> None:
        return None

    async def rollback(self) -> None:
        return None


def _build_request(
    *,
    client_host: str | None,
    headers: dict[str, str] | None = None,
) -> Request:
    raw_headers: list[tuple[bytes, bytes]] = []
    if headers:
        for key, value in headers.items():
            raw_headers.append((key.lower().encode("latin-1"), value.encode("latin-1")))
    scope: dict[str, Any] = {
        "type": "http",
        "method": "GET",
        "scheme": "http",
        "path": "/api/v1/geocode",
        "headers": raw_headers,
    }
    if client_host is not None:
        scope["client"] = (client_host, 12345)
    return Request(scope)


def test_get_client_ip_ignores_forwarded_headers_from_untrusted_peer(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(settings, "trusted_proxy_ips", "127.0.0.1,::1,172.30.14.2")
    request = _build_request(
        client_host="198.51.100.44",
        headers={
            "X-Forwarded-For": "203.0.113.99",
            "X-Real-IP": "203.0.113.88",
        },
    )
    assert get_client_ip(request) == "198.51.100.44"


def test_get_client_ip_resolves_right_to_left_from_trusted_proxy_and_cidr(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(settings, "trusted_proxy_ips", "172.30.14.0/28,10.0.0.5")
    request = _build_request(
        client_host="172.30.14.2",
        headers={
            "X-Forwarded-For": "198.51.100.1, 203.0.113.50, 10.0.0.5",
            "X-Real-IP": "192.0.2.10",
        },
    )
    assert get_client_ip(request) == "203.0.113.50"


def test_get_client_ip_handles_invalid_hops_x_real_ip_json_list_and_missing_client(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(settings, "trusted_proxy_ips", '["127.0.0.1", "172.30.14.2"]')

    bad_xff = _build_request(
        client_host="172.30.14.2",
        headers={
            "X-Forwarded-For": "not-an-ip, spoofed",
            "X-Real-IP": "203.0.113.77",
        },
    )
    assert get_client_ip(bad_xff) == "203.0.113.77"

    all_trusted = _build_request(
        client_host="172.30.14.2",
        headers={"X-Forwarded-For": "127.0.0.1, 172.30.14.2"},
    )
    assert get_client_ip(all_trusted) == "127.0.0.1"

    missing_client = _build_request(client_host=None)
    assert get_client_ip(missing_client) == "unknown"


async def test_untrusted_peer_cannot_bypass_rate_limits_with_random_xff(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(settings, "trusted_proxy_ips", "127.0.0.1,::1,172.30.14.2")
    monkeypatch.setattr(settings, "rate_limit_requests", 2)
    monkeypatch.setattr(settings, "rate_limit_window_seconds", 60)
    monkeypatch.setattr(settings, "admin_username", "secadmin")
    monkeypatch.setattr(settings, "admin_password", "correct-password")
    monkeypatch.setattr(settings, "admin_session_secret", "test-session-secret")

    fake_redis = _FakeRateLimitRedis()
    application = create_app()
    application.state.redis_client = fake_redis

    async def _override_session() -> AsyncIterator[_DummySession]:
        yield _DummySession()

    class _ErrorLLM(LLMClient):
        def __init__(self) -> None:
            super().__init__(providers=[], total_timeout_seconds=1.0)

        async def parse_trip_prompt(
            self,
            prompt: str,
            *,
            request_id: str | None = None,
        ) -> Any:
            _ = (prompt, request_id)
            raise LLMParserError(
                code=LLMErrorCode.EMPTY_PROMPT,
                message="empty",
                status_code=422,
            )

    async def _fake_register(self: AccountRepository, email: str, password_hash: str) -> uuid.UUID:
        _ = (self, email, password_hash)
        return uuid.uuid4()

    async def _fake_create_session(
        self: AccountRepository,
        user_id: uuid.UUID,
        token_hash: str,
        expires_at: Any,
    ) -> None:
        _ = (self, user_id, token_hash, expires_at)

    async def _fake_create_log(self: AgentLogRepository, **kwargs: Any) -> None:
        _ = (self, kwargs)

    monkeypatch.setattr(AccountRepository, "register", _fake_register)
    monkeypatch.setattr(AccountRepository, "create_session", _fake_create_session)
    monkeypatch.setattr(AgentLogRepository, "create_log", _fake_create_log)

    application.dependency_overrides[get_redis_client] = lambda: fake_redis
    application.dependency_overrides[get_db_session] = _override_session
    application.dependency_overrides[get_llm_client] = lambda: _ErrorLLM()

    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=application, client=("198.51.100.77", 12345)),
        base_url="http://testserver",
    ) as client:
        for attempt in range(3):
            resp = await client.post(
                "/api/v1/trips/plan",
                json={"prompt": "Đi từ Chợ Bến Thành đến Landmark 81"},
                headers={"X-Forwarded-For": f"203.0.113.{attempt + 10}"},
            )
            if attempt < 2:
                assert resp.status_code != 429
            else:
                assert resp.status_code == 429

        for attempt in range(11):
            resp = await client.post(
                "/api/v1/admin/login",
                json={"username": "secadmin", "password": "wrong"},
                headers={"X-Forwarded-For": f"203.0.113.{attempt + 30}"},
            )
            if attempt < 10:
                assert resp.status_code == 401
            else:
                assert resp.status_code == 429

        for attempt in range(6):
            resp = await client.post(
                "/api/v1/accounts/register",
                json={
                    "email": f"user-{attempt}-{uuid.uuid4().hex}@example.test",
                    "password": "valid-password-123",
                },
                headers={
                    "Origin": "http://testserver",
                    "X-Forwarded-For": f"203.0.113.{attempt + 60}",
                },
            )
            if attempt < 5:
                assert resp.status_code == 201
            else:
                assert resp.status_code == 429

    assert fake_redis.counts["ratelimit:v1:trips_plan:198.51.100.77"] == 3
    assert fake_redis.counts["ratelimit:v1:admin_login:198.51.100.77"] == 11
    assert fake_redis.counts["ratelimit:v1:registration:198.51.100.77"] == 6


async def test_trusted_proxy_isolates_rate_limit_buckets_per_forwarded_client(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(settings, "trusted_proxy_ips", "127.0.0.1,::1,172.30.14.2")
    monkeypatch.setattr(settings, "rate_limit_requests", 1)
    monkeypatch.setattr(settings, "rate_limit_window_seconds", 60)

    fake_redis = _FakeRateLimitRedis()
    application = create_app()
    application.state.redis_client = fake_redis

    async def _override_session() -> AsyncIterator[_DummySession]:
        yield _DummySession()

    application.dependency_overrides[get_redis_client] = lambda: fake_redis
    application.dependency_overrides[get_db_session] = _override_session

    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=application, client=("172.30.14.2", 54321)),
        base_url="http://testserver",
    ) as client:
        first_client_ok = await client.get(
            "/api/v1/geocode",
            params={"q": "   "},
            headers={"X-Forwarded-For": "203.0.113.10"},
        )
        first_client_limited = await client.get(
            "/api/v1/geocode",
            params={"q": "   "},
            headers={"X-Forwarded-For": "203.0.113.10"},
        )
        second_client_ok = await client.get(
            "/api/v1/geocode",
            params={"q": "   "},
            headers={"X-Forwarded-For": "203.0.113.11"},
        )

    assert first_client_ok.status_code == 422
    assert first_client_limited.status_code == 429
    assert second_client_ok.status_code == 422
    assert fake_redis.counts["ratelimit:v1:geocode:203.0.113.10"] == 2
    assert fake_redis.counts["ratelimit:v1:geocode:203.0.113.11"] == 1

"""Tests for agent trace logging, admin authentication, and log investigation endpoints."""

from __future__ import annotations

import asyncio
import hashlib
import json
import uuid
from typing import Any

import httpx
import pytest
from fastapi.testclient import TestClient
from sqlalchemy import text

from app.api.v1.router import get_llm_client
from app.clients.llm_client import LLMClient, LLMErrorCode, LLMParserError
from app.core.admin_auth import (
    ADMIN_SESSION_COOKIE_NAME,
    AdminAuthError,
    issue_admin_session_token,
    verify_admin_session_token,
)
from app.core.config import settings
from app.core.database import async_session_factory, close_database_engine
from app.main import app


def _openai_json_response(payload: dict[str, Any], status_code: int = 200) -> httpx.Response:
    return httpx.Response(
        status_code=status_code,
        json={
            "id": "chatcmpl-audit-test",
            "choices": [
                {
                    "index": 0,
                    "message": {
                        "role": "assistant",
                        "content": json.dumps(payload, ensure_ascii=False),
                    },
                }
            ],
        },
    )


async def _cleanup_records(
    *,
    trip_ids: list[str],
    request_ids: list[str],
) -> None:
    async with async_session_factory() as session:
        for req_id in request_ids:
            await session.execute(
                text("DELETE FROM agent_logs WHERE request_id = :request_id"),
                {"request_id": req_id},
            )
        for tid in trip_ids:
            await session.execute(
                text("DELETE FROM trips WHERE id = CAST(:id AS uuid)"),
                {"id": tid},
            )
        await session.commit()
    await close_database_engine()


async def _clear_admin_rate_limit() -> None:
    from app.clients.redis_client import RedisCacheClient

    redis_client = RedisCacheClient(settings.redis_url)
    try:
        keys = [
            key
            async for key in redis_client._client.scan_iter(match="ratelimit:v1:admin_login:*")
        ]
        if keys:
            await redis_client._client.delete(*keys)
    finally:
        await redis_client.close()


async def test_llm_client_captures_raw_response_and_attempt_traces() -> None:
    valid_payload = {
        "start": {"kind": "direct_query", "query": "79 Tạ Hiện"},
        "stops": [{"kind": "direct_query", "query": "Landmark 81"}],
        "end": None,
        "return_to_start": False,
    }

    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.host == "primary.test":
            return httpx.Response(
                status_code=200,
                json={"choices": [{"message": {"content": "{broken-json"}}]},
            )
        fenced = f"```json\n{json.dumps(valid_payload, ensure_ascii=False)}\n```"
        return httpx.Response(
            status_code=200,
            json={"choices": [{"message": {"content": fenced}}]},
        )

    providers = [
        {
            "name": "primary",
            "base_url": "https://primary.test/v1",
            "model": "primary-model",
            "api_key_env": "KEY_1",
            "timeout_seconds": 3.0,
            "max_retries": 0,
            "retry_backoff_seconds": 0.0,
            "params": {},
        },
        {
            "name": "secondary",
            "base_url": "https://secondary.test/v1",
            "model": "secondary-model",
            "api_key_env": "KEY_2",
            "timeout_seconds": 3.0,
            "max_retries": 0,
            "retry_backoff_seconds": 0.0,
            "params": {},
        },
    ]

    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as http_client:
        client = LLMClient(
            providers=providers,
            http_client=http_client,
            env_getter=lambda _: "secret-key-xyz",
        )
        result = await client.parse_trip_prompt("Từ 79 Tạ Hiện đến Landmark 81")

    assert result.raw_response is not None
    assert "Landmark 81" in result.raw_response
    assert len(result.attempts) == 2
    assert result.attempts[0].provider == "primary"
    assert result.attempts[0].outcome == "invalid_json_content"
    assert result.attempts[0].raw_response_text == "{broken-json"
    assert result.attempts[1].provider == "secondary"
    assert result.attempts[1].outcome == "ok"


async def test_llm_client_error_retains_attempts_without_leaking_api_key() -> None:
    secret_key = "sk-audit-secret-value-777"

    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(status_code=503, text=f"Upstream error {secret_key}")

    providers = [
        {
            "name": "primary",
            "base_url": "https://primary.test/v1",
            "model": "primary-model",
            "api_key_env": "KEY_1",
            "timeout_seconds": 2.0,
            "max_retries": 0,
            "retry_backoff_seconds": 0.0,
            "params": {},
        }
    ]

    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as http_client:
        client = LLMClient(
            providers=providers,
            http_client=http_client,
            env_getter=lambda _: secret_key,
        )
        with pytest.raises(LLMParserError) as exc_info:
            await client.parse_trip_prompt("Từ Chợ Bến Thành đến Landmark 81")

    assert exc_info.value.code == LLMErrorCode.UNAVAILABLE
    assert len(exc_info.value.attempts) == 1
    attempt = exc_info.value.attempts[0]
    assert attempt.outcome == "http_error"
    assert attempt.http_status == 503
    assert attempt.raw_response_text is None
    assert secret_key not in (attempt.error_detail or "")


def test_admin_auth_pbkdf2_and_token_verification(monkeypatch: pytest.MonkeyPatch) -> None:
    salt = "stopra-salt-1"
    raw_password = "super-strong-password-123"
    derived_hex = hashlib.pbkdf2_hmac(
        "sha256",
        raw_password.encode("utf-8"),
        salt.encode("utf-8"),
        12_000,
    ).hex()

    monkeypatch.setattr(settings, "admin_username", "secadmin")
    monkeypatch.setattr(settings, "admin_password", f"pbkdf2_sha256$12000${salt}${derived_hex}")
    monkeypatch.setattr(settings, "admin_session_secret", "test-session-secret-key")

    token, issued = issue_admin_session_token("secadmin", now=1_700_000_000)
    verified = verify_admin_session_token(token, now=1_700_000_100)
    assert verified.username == "secadmin"
    assert verified.expires_at == issued.expires_at

    with pytest.raises(AdminAuthError):
        verify_admin_session_token(token, now=issued.expires_at + 1)

    with pytest.raises(AdminAuthError):
        verify_admin_session_token(f"{token}tampered", now=1_700_000_100)


def test_admin_log_investigation_end_to_end(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(settings, "admin_username", "admin_tester")
    monkeypatch.setattr(settings, "admin_password", "admin_secret_pw")
    monkeypatch.setattr(settings, "admin_session_secret", "unit-test-hmac-secret")

    req_ok = f"audit-ok-{uuid.uuid4().hex[:8]}"
    req_err = f"audit-err-{uuid.uuid4().hex[:8]}"
    created_trip_ids: list[str] = []

    valid_payload = {
        "start": {"kind": "direct_query", "query": "Chợ Bến Thành"},
        "stops": [{"kind": "direct_query", "query": "120 Nguyễn Huệ"}],
        "end": {"kind": "direct_query", "query": "Landmark 81"},
        "return_to_start": False,
    }

    def llm_transport(request: httpx.Request) -> httpx.Response:
        body = json.loads(request.content.decode("utf-8"))
        user_msg = body["messages"][1]["content"]
        if "broken prompt" in user_msg:
            return httpx.Response(
                status_code=200,
                json={"choices": [{"message": {"content": "not-json-at-all"}}]},
            )
        return _openai_json_response(valid_payload)

    mock_llm = LLMClient(
        providers=[
            {
                "name": "mock-openai",
                "base_url": "https://mock.openai.test/v1",
                "model": "mock-gpt",
                "api_key_env": "MOCK_KEY",
                "timeout_seconds": 3.0,
                "max_retries": 0,
                "retry_backoff_seconds": 0.0,
                "params": {},
            }
        ],
        total_timeout_seconds=5.0,
        http_client=httpx.AsyncClient(transport=httpx.MockTransport(llm_transport)),
        env_getter=lambda _: "mock-secret-key",
    )

    app.dependency_overrides[get_llm_client] = lambda: mock_llm
    try:
        asyncio.run(_clear_admin_rate_limit())
        with TestClient(app) as client:
            unauth_resp = client.get("/api/v1/admin/agent-logs")
            assert unauth_resp.status_code == 401
            assert unauth_resp.json()["code"] == "ADMIN_UNAUTHORIZED"

            plan_ok_resp = client.post(
                "/api/v1/trips/plan",
                json={"prompt": "Đi từ Chợ Bến Thành qua 120 Nguyễn Huệ đến Landmark 81"},
                headers={"X-Request-ID": req_ok},
            )
            assert plan_ok_resp.status_code == 200
            trip_id = plan_ok_resp.json()["trip_id"]
            assert trip_id is not None
            created_trip_ids.append(trip_id)

            plan_err_resp = client.post(
                "/api/v1/trips/plan",
                json={"prompt": "broken prompt test"},
                headers={"X-Request-ID": req_err},
            )
            assert plan_err_resp.status_code == 422
            assert plan_err_resp.json()["code"] == "LLM_INVALID_SCHEMA"

            bad_login = client.post(
                "/api/v1/admin/login",
                json={"username": "admin_tester", "password": "wrong-password"},
            )
            assert bad_login.status_code == 401
            assert bad_login.json()["code"] == "INVALID_ADMIN_CREDENTIALS"

            good_login = client.post(
                "/api/v1/admin/login",
                json={"username": "admin_tester", "password": "admin_secret_pw"},
            )
            assert good_login.status_code == 200
            assert good_login.json()["username"] == "admin_tester"
            assert ADMIN_SESSION_COOKIE_NAME in client.cookies

            me_resp = client.get("/api/v1/admin/me")
            assert me_resp.status_code == 200
            assert me_resp.json()["username"] == "admin_tester"

            ok_logs_resp = client.get("/api/v1/admin/agent-logs", params={"q": req_ok})
            assert ok_logs_resp.status_code == 200
            ok_logs = ok_logs_resp.json()
            assert ok_logs["total"] == 1
            ok_item = ok_logs["items"][0]
            assert ok_item["request_id"] == req_ok
            assert ok_item["llm_status"] == "ok"
            assert ok_item["trip_status"] == "planned"
            assert ok_item["llm_provider"] == "mock-openai"
            assert ok_item["raw_llm_response"] is not None
            assert "Landmark 81" in ok_item["raw_llm_response"]
            assert ok_item["parsed_intent"]["start"]["query"] == "Chợ Bến Thành"
            assert len(ok_item["resolved_stops"]) == 3
            assert len(ok_item["attempts"]) == 1

            err_logs_resp = client.get("/api/v1/admin/agent-logs", params={"q": req_err})
            assert err_logs_resp.status_code == 200
            err_item = err_logs_resp.json()["items"][0]
            assert err_item["llm_status"] == "error"
            assert err_item["trip_status"] == "llm_error"
            assert err_item["error_code"] == "LLM_INVALID_SCHEMA"
            assert err_item["raw_llm_response"] == "not-json-at-all"

            review_resp = client.patch(
                f"/api/v1/admin/agent-logs/{ok_item['id']}/review",
                json={
                    "review_verdict": "correct",
                    "review_note": "Extracted start, stop, and end accurately.",
                },
            )
            assert review_resp.status_code == 200
            reviewed = review_resp.json()
            assert reviewed["review_verdict"] == "correct"
            assert reviewed["review_note"] == "Extracted start, stop, and end accurately."
            assert reviewed["reviewed_by"] == "admin_tester"
            assert reviewed["reviewed_at"] is not None

            detail_resp = client.get(f"/api/v1/admin/agent-logs/{ok_item['id']}")
            assert detail_resp.status_code == 200
            assert detail_resp.json()["review_verdict"] == "correct"

            logout_resp = client.post("/api/v1/admin/logout")
            assert logout_resp.status_code == 200

            after_logout_resp = client.get("/api/v1/admin/me")
            assert after_logout_resp.status_code == 401
    finally:
        app.dependency_overrides.clear()
        asyncio.run(
            _cleanup_records(
                trip_ids=created_trip_ids,
                request_ids=[req_ok, req_err],
            )
        )
        asyncio.run(_clear_admin_rate_limit())

"""Protected admin endpoints for session login and agent log investigation."""

from __future__ import annotations

from datetime import UTC, datetime
from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Depends, Query, Request, Response
from fastapi.responses import JSONResponse
from sqlalchemy.ext.asyncio import AsyncSession

from app.clients.redis_client import RedisCacheClient
from app.core.admin_auth import (
    ADMIN_SESSION_COOKIE_NAME,
    AdminAuthError,
    AdminSessionPayload,
    issue_admin_session_token,
    verify_admin_credentials,
    verify_admin_session_token,
)
from app.core.config import settings
from app.core.database import get_db_session
from app.core.metrics import MetricsRegistry
from app.repositories.agent_log_repository import AgentLogRepository
from app.schemas.admin_logs import (
    AdminLoginRequest,
    AdminSessionResponse,
    AgentLogItem,
    AgentLogListResponse,
    AgentLogLLMStatus,
    AgentLogReviewUpdateRequest,
    AgentLogTripStatus,
    ReviewVerdict,
)

admin_router = APIRouter(prefix="/admin", tags=["admin"])

_ADMIN_COOKIE_PATH = "/api/v1/admin"
_ADMIN_LOGIN_RATE_LIMIT = 10


def _is_https_request(request: Request) -> bool:
    forwarded_proto = (request.headers.get("X-Forwarded-Proto") or "").split(",")[0].strip().lower()
    if forwarded_proto:
        return forwarded_proto == "https"
    return request.url.scheme == "https"


def _extract_session_token(request: Request) -> str:
    cookie_token = (request.cookies.get(ADMIN_SESSION_COOKIE_NAME) or "").strip()
    if cookie_token:
        return cookie_token
    auth_header = (request.headers.get("Authorization") or "").strip()
    if auth_header.lower().startswith("bearer "):
        return auth_header[7:].strip()
    return ""


def require_admin_session(request: Request) -> AdminSessionPayload:
    """Validate admin session cookie or bearer token before accessing log routes."""
    token = _extract_session_token(request)
    if not token:
        raise AdminAuthError(
            code="ADMIN_UNAUTHORIZED",
            message="Admin authentication is required.",
            status_code=401,
        )
    return verify_admin_session_token(token)


def _get_client_ip(request: Request) -> str:
    forwarded_for = request.headers.get("X-Forwarded-For")
    if forwarded_for:
        first_hop = forwarded_for.split(",")[0].strip()
        if first_hop:
            return first_hop
    if request.client and request.client.host:
        return request.client.host
    return "unknown"


def _get_request_id(request: Request) -> str:
    return str(getattr(request.state, "request_id", "unknown"))


def _get_metrics_registry(request: Request) -> MetricsRegistry:
    registry = getattr(request.app.state, "metrics", None)
    if isinstance(registry, MetricsRegistry):
        return registry
    created = MetricsRegistry()
    request.app.state.metrics = created
    return created


async def _get_redis_client(request: Request) -> RedisCacheClient | None:
    shared = getattr(request.app.state, "redis_client", None)
    if isinstance(shared, RedisCacheClient):
        return shared
    return None


@admin_router.post("/login", response_model=AdminSessionResponse)
async def admin_login(
    payload: AdminLoginRequest,
    request: Request,
    response: Response,
) -> AdminSessionResponse | JSONResponse:
    """Authenticate an administrator and issue an HttpOnly signed session cookie."""
    redis_client = await _get_redis_client(request)
    if redis_client is not None:
        client_ip = _get_client_ip(request)
        request_id = _get_request_id(request)
        rate_key = f"ratelimit:v1:admin_login:{client_ip}"
        count = await redis_client.increment_with_expiry(
            rate_key,
            settings.rate_limit_window_seconds,
            request_id=request_id,
        )
        if count is not None and count > _ADMIN_LOGIN_RATE_LIMIT:
            _get_metrics_registry(request).record_rate_limit_rejected()
            return JSONResponse(
                status_code=429,
                content={
                    "code": "RATE_LIMIT_EXCEEDED",
                    "message": "Too many login attempts. Please wait a moment before trying again.",
                    "request_id": request_id,
                },
                headers={"Retry-After": str(settings.rate_limit_window_seconds)},
            )

    verified_user = verify_admin_credentials(payload.username, payload.password)
    token, session_payload = issue_admin_session_token(verified_user)

    ttl_seconds = max(300, int(settings.admin_session_ttl_seconds))
    response.set_cookie(
        key=ADMIN_SESSION_COOKIE_NAME,
        value=token,
        max_age=ttl_seconds,
        path=_ADMIN_COOKIE_PATH,
        httponly=True,
        samesite="lax",
        secure=_is_https_request(request),
    )
    return AdminSessionResponse(
        username=session_payload.username,
        expires_at=datetime.fromtimestamp(session_payload.expires_at, tz=UTC),
    )


@admin_router.post("/logout")
async def admin_logout(response: Response) -> dict[str, str]:
    """Clear the admin session cookie."""
    response.delete_cookie(key=ADMIN_SESSION_COOKIE_NAME, path=_ADMIN_COOKIE_PATH)
    return {"status": "ok"}


@admin_router.get("/me", response_model=AdminSessionResponse)
async def get_admin_session(
    admin: Annotated[AdminSessionPayload, Depends(require_admin_session)],
) -> AdminSessionResponse:
    """Return the currently authenticated admin identity."""
    return AdminSessionResponse(
        username=admin.username,
        expires_at=datetime.fromtimestamp(admin.expires_at, tz=UTC),
    )


@admin_router.get("/agent-logs", response_model=AgentLogListResponse)
async def list_agent_logs(
    admin: Annotated[AdminSessionPayload, Depends(require_admin_session)],
    session: Annotated[AsyncSession, Depends(get_db_session)],
    q: Annotated[str | None, Query(max_length=200)] = None,
    llm_status: AgentLogLLMStatus | None = None,
    trip_status: AgentLogTripStatus | None = None,
    review_verdict: ReviewVerdict | None = None,
    provider: Annotated[str | None, Query(max_length=64)] = None,
    limit: Annotated[int, Query(ge=1, le=100)] = 30,
    offset: Annotated[int, Query(ge=0)] = 0,
) -> AgentLogListResponse:
    """List persisted agent execution traces with filters and evaluation summary counts."""
    _ = admin
    items, total, summary = await AgentLogRepository(session).list_logs(
        q=q,
        llm_status=llm_status,
        trip_status=trip_status,
        review_verdict=review_verdict,
        provider=provider,
        limit=limit,
        offset=offset,
    )
    return AgentLogListResponse(
        items=items,
        total=total,
        limit=limit,
        offset=offset,
        summary=summary,
    )


@admin_router.get("/agent-logs/{log_id}", response_model=AgentLogItem)
async def get_agent_log(
    log_id: UUID,
    request: Request,
    admin: Annotated[AdminSessionPayload, Depends(require_admin_session)],
    session: Annotated[AsyncSession, Depends(get_db_session)],
) -> AgentLogItem | JSONResponse:
    """Fetch full details of a single agent log record."""
    _ = admin
    item = await AgentLogRepository(session).get_log_by_id(log_id)
    if item is None:
        return JSONResponse(
            status_code=404,
            content={
                "code": "AGENT_LOG_NOT_FOUND",
                "message": f"Agent log {log_id} was not found.",
                "request_id": _get_request_id(request),
            },
        )
    return item


@admin_router.patch("/agent-logs/{log_id}/review", response_model=AgentLogItem)
async def review_agent_log(
    log_id: UUID,
    payload: AgentLogReviewUpdateRequest,
    request: Request,
    admin: Annotated[AdminSessionPayload, Depends(require_admin_session)],
    session: Annotated[AsyncSession, Depends(get_db_session)],
) -> AgentLogItem | JSONResponse:
    """Record an admin accuracy verdict and investigation note for a log entry."""
    updated = await AgentLogRepository(session).update_review(
        log_id,
        review_verdict=payload.review_verdict,
        review_note=payload.review_note,
        reviewed_by=admin.username,
    )
    if updated is None:
        return JSONResponse(
            status_code=404,
            content={
                "code": "AGENT_LOG_NOT_FOUND",
                "message": f"Agent log {log_id} was not found.",
                "request_id": _get_request_id(request),
            },
        )
    return updated

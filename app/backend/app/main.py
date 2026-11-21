"""FastAPI application factory, lifespan resource management, and observability middleware."""

from __future__ import annotations

import time
import uuid
from collections.abc import AsyncIterator, Awaitable, Callable
from contextlib import asynccontextmanager

import structlog
from fastapi import FastAPI, Request, Response
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse

from app.api.v1.router import api_v1_router, get_client_ip, get_request_id
from app.clients.llm_client import LLMClient
from app.clients.osrm_client import OSRMClient
from app.clients.redis_client import RedisCacheClient
from app.core.admin_auth import AdminAuthError
from app.core.config import settings
from app.core.database import close_database_engine, engine
from app.core.logging import configure_logging
from app.core.metrics import MetricsRegistry
from app.repositories.agent_log_repository import ensure_agent_logs_schema

logger = structlog.get_logger(__name__)


@asynccontextmanager
async def lifespan(application: FastAPI) -> AsyncIterator[None]:
    """Manage shared backend clients on startup and close pools cleanly on shutdown."""
    configure_logging(settings.log_level)
    if not isinstance(getattr(application.state, "metrics", None), MetricsRegistry):
        application.state.metrics = MetricsRegistry()
    if not isinstance(getattr(application.state, "osrm_client", None), OSRMClient):
        application.state.osrm_client = OSRMClient()
    if not isinstance(getattr(application.state, "llm_client", None), LLMClient):
        application.state.llm_client = LLMClient()

    redis_client = RedisCacheClient()
    application.state.redis_client = redis_client
    await ensure_agent_logs_schema(engine)

    logger.info("backend_startup_complete", environment=settings.app_env)
    try:
        yield
    finally:
        await redis_client.close()
        application.state.redis_client = None
        await close_database_engine()
        logger.info("backend_shutdown_complete")


def create_app() -> FastAPI:
    """Construct and configure the Stopra FastAPI application instance."""
    configure_logging(settings.log_level)

    application = FastAPI(
        title="Stopra API",
        version="0.1.0",
        description="AI multi-stop route planner backed by PostGIS and OSRM",
        lifespan=lifespan,
    )

    application.state.metrics = MetricsRegistry()
    application.state.osrm_client = OSRMClient()
    application.state.llm_client = LLMClient()

    allowed_origins = [
        origin.strip() for origin in settings.cors_origins.split(",") if origin.strip()
    ]
    application.add_middleware(
        CORSMiddleware,
        allow_origins=allowed_origins,
        allow_credentials=True,
        allow_methods=["*"],
        allow_headers=["*"],
    )

    @application.middleware("http")
    async def request_observability_middleware(
        request: Request,
        call_next: Callable[[Request], Awaitable[Response]],
    ) -> Response:
        request_id = (request.headers.get("X-Request-ID") or "").strip() or str(uuid.uuid4())
        request.state.request_id = request_id
        client_ip = get_client_ip(request)
        started_at = time.perf_counter()

        structlog.contextvars.clear_contextvars()
        structlog.contextvars.bind_contextvars(request_id=request_id)

        status_code = 500
        safe_path = request.url.path
        if "/shared/" in safe_path:
            safe_path = "/api/v1/shared/[redacted]"
        try:
            response = await call_next(request)
            status_code = response.status_code
        except Exception as exc:
            duration_ms = round((time.perf_counter() - started_at) * 1000.0, 2)
            route = request.scope.get("route")
            endpoint = getattr(route, "path", "<unmatched>")
            application.state.metrics.record_http_request(request.method, endpoint, status_code)
            logger.exception(
                "http_request_unhandled_error",
                request_id=request_id,
                method=request.method,
                path=safe_path,
                endpoint=endpoint,
                status_code=status_code,
                duration_ms=duration_ms,
                client_ip=client_ip,
                error_type=type(exc).__name__,
            )
            response = JSONResponse(
                status_code=500,
                content={
                    "code": "INTERNAL_SERVER_ERROR",
                    "message": "An unexpected internal error occurred.",
                    "request_id": request_id,
                },
            )
        else:
            duration_ms = round((time.perf_counter() - started_at) * 1000.0, 2)
            route = request.scope.get("route")
            endpoint = getattr(route, "path", "<unmatched>")
            application.state.metrics.record_http_request(request.method, endpoint, status_code)
            logger.info(
                "http_request_completed",
                request_id=request_id,
                method=request.method,
                path=safe_path,
                endpoint=endpoint,
                status_code=status_code,
                duration_ms=duration_ms,
                client_ip=client_ip,
            )
        finally:
            structlog.contextvars.clear_contextvars()

        response.headers["X-Request-ID"] = request_id
        if request.url.path.startswith((
            "/api/v1/accounts", "/api/v1/history", "/api/v1/shared", "/api/v1/trips",
            "/api/v1/admin", "/api/v1/tourism/plan", "/api/v1/voice/",
        )):
            response.headers["Cache-Control"] = "no-store"
        return response

    @application.exception_handler(RequestValidationError)
    async def handle_validation_error(request: Request, exc: RequestValidationError) -> JSONResponse:
        return JSONResponse(status_code=422, content={"detail": [
            {"loc": item["loc"], "msg": item["msg"], "type": item["type"]}
            for item in exc.errors()
        ]})

    @application.exception_handler(AdminAuthError)
    async def handle_admin_auth_error(
        request: Request,
        exc: AdminAuthError,
    ) -> JSONResponse:
        return JSONResponse(
            status_code=exc.status_code,
            content={
                "code": exc.code,
                "message": exc.message,
                "request_id": get_request_id(request),
            },
        )

    application.include_router(api_v1_router)
    return application


app = create_app()

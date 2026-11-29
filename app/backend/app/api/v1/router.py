"""Version 1 HTTP endpoints for trip planning, geocoding, health, and metrics."""

from __future__ import annotations

import asyncio
from collections.abc import Awaitable, Callable
from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Depends, Query, Request
from fastapi.responses import JSONResponse
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.v1.admin_logs import admin_router
from app.api.v1.dependencies import get_metrics_registry, get_redis_client, get_request_id
from app.api.v1.tourism import feature_router
from app.api.v1.voice import voice_router
from app.clients.llm_client import LLMClient, LLMErrorCode, LLMParserError
from app.clients.osrm_client import OSRMClient
from app.clients.redis_client import RedisCacheClient
from app.core.config import settings
from app.core.database import check_database_health, get_db_session
from app.core.metrics import MetricsRegistry
from app.core.user_auth import optional_user, require_user
from app.repositories.agent_log_repository import AgentLogRepository
from app.repositories.place_repository import PlaceRepository
from app.repositories.trip_repository import TripRepository
from app.schemas.geocoding import CategoryNearbyResult, GeocodeSearchResult
from app.schemas.health import ComponentStatus, HealthResponse, MetricsResponse
from app.schemas.trip import (
    AddStopToRouteRequest,
    AddStopToRouteResponse,
    TripDetailResponse,
    TripPlanRequest,
    TripPlanResponse,
)
from app.services.geocoding_service import GeocodingService
from app.services.routing_service import RoutingService, RoutingValidationError
from app.services.trip_service import MaxTripStopsExceededError, TripService

api_v1_router = APIRouter(prefix="/api/v1")

_LLM_ERROR_HTTP_STATUS: dict[str, int] = {
    LLMErrorCode.EMPTY_PROMPT.value: 422,
    LLMErrorCode.STOP_COUNT_OUT_OF_RANGE.value: 422,
    LLMErrorCode.INVALID_SCHEMA.value: 422,
    LLMErrorCode.UNAVAILABLE.value: 503,
    LLMErrorCode.CONFIG_ERROR.value: 503,
}


def get_client_ip(request: Request) -> str:
    """Extract client IP safely, honoring the first X-Forwarded-For hop when present."""
    forwarded_for = request.headers.get("X-Forwarded-For")
    if forwarded_for:
        first_hop = forwarded_for.split(",")[0].strip()
        if first_hop:
            return first_hop
    if request.client and request.client.host:
        return request.client.host
    return "unknown"


def get_osrm_client(request: Request) -> OSRMClient:
    """Resolve the shared OSRMClient from application state."""
    client = getattr(request.app.state, "osrm_client", None)
    if isinstance(client, OSRMClient):
        return client
    created = OSRMClient()
    request.app.state.osrm_client = created
    return created


def get_llm_client(request: Request) -> LLMClient:
    """Resolve the shared LLMClient from application state."""
    client = getattr(request.app.state, "llm_client", None)
    if isinstance(client, LLMClient):
        return client
    created = LLMClient()
    request.app.state.llm_client = created
    return created


def get_db_health_checker() -> Callable[[], Awaitable[bool]]:
    """Provide the PostgreSQL health probe callable for clean test overrides."""
    return check_database_health


async def _enforce_rate_limit(
    *,
    scope: str,
    request: Request,
    redis_client: RedisCacheClient,
    metrics: MetricsRegistry,
) -> JSONResponse | None:
    """Apply fixed-window Redis rate limiting, bypassing cleanly when Redis is unreachable."""
    client_ip = get_client_ip(request)
    request_id = get_request_id(request)
    key = f"ratelimit:v1:{scope}:{client_ip}"
    count = await redis_client.increment_with_expiry(
        key,
        settings.rate_limit_window_seconds,
        request_id=request_id,
    )
    if count is not None and count > settings.rate_limit_requests:
        metrics.record_rate_limit_rejected()
        return JSONResponse(
            status_code=429,
            content={
                "code": "RATE_LIMIT_EXCEEDED",
                "message": "Too many requests. Please wait a moment before trying again.",
                "request_id": request_id,
            },
            headers={"Retry-After": str(settings.rate_limit_window_seconds)},
        )
    return None


@api_v1_router.get("/health", response_model=HealthResponse, tags=["system"])
async def get_health(
    osrm_client: Annotated[OSRMClient, Depends(get_osrm_client)],
    redis_client: Annotated[RedisCacheClient, Depends(get_redis_client)],
    db_health_fn: Annotated[Callable[[], Awaitable[bool]], Depends(get_db_health_checker)],
) -> HealthResponse:
    """Check PostgreSQL, Redis, and OSRM availability concurrently."""
    pg_ok, redis_ok, osrm_ok = await asyncio.gather(
        db_health_fn(),
        redis_client.check_health(),
        osrm_client.check_health(),
        return_exceptions=True,
    )

    components: dict[str, ComponentStatus] = {
        "postgres": "ok" if pg_ok is True else "down",
        "redis": "ok" if redis_ok is True else "down",
        "osrm": "ok" if osrm_ok is True else "down",
    }
    overall_status = "ok" if all(state == "ok" for state in components.values()) else "degraded"
    return HealthResponse(
        status=overall_status,
        service="stopra-backend",
        environment=settings.app_env,
        components=components,
    )


@api_v1_router.get(
    "/geocode",
    response_model=GeocodeSearchResult | CategoryNearbyResult,
    tags=["geocoding"],
)
async def geocode_places(
    request: Request,
    session: Annotated[AsyncSession, Depends(get_db_session)],
    redis_client: Annotated[RedisCacheClient, Depends(get_redis_client)],
    metrics: Annotated[MetricsRegistry, Depends(get_metrics_registry)],
    q: Annotated[
        str | None,
        Query(description="Direct place, landmark, or street query"),
    ] = None,
    limit: Annotated[int, Query(ge=1, le=10)] = 5,
    category: Annotated[
        str | None,
        Query(description="POI category for nearby search"),
    ] = None,
    landmark: Annotated[
        str | None,
        Query(description="Reference landmark for nearby search"),
    ] = None,
    radius_meters: Annotated[int, Query(ge=100, le=5000)] = 1000,
) -> GeocodeSearchResult | CategoryNearbyResult | JSONResponse:
    """Search Ho Chi Minh City places or nearby category POIs around a landmark."""
    rate_limit_response = await _enforce_rate_limit(
        scope="geocode",
        request=request,
        redis_client=redis_client,
        metrics=metrics,
    )
    if rate_limit_response is not None:
        return rate_limit_response

    request_id = get_request_id(request)
    clean_q = q.strip() if q is not None else ""
    clean_category = category.strip() if category is not None else ""
    clean_landmark = landmark.strip() if landmark is not None else ""

    if not clean_q and not (clean_category and clean_landmark):
        return JSONResponse(
            status_code=422,
            content={
                "code": "INVALID_GEOCODE_QUERY",
                "message": "Provide a non-empty 'q' query or both 'category' and 'landmark'.",
                "request_id": request_id,
            },
        )

    geocoding_service = GeocodingService(
        repository=PlaceRepository(session),
        cache_client=redis_client,
    )

    if clean_q:
        result = await geocoding_service.search_place(
            clean_q,
            limit=limit,
            request_id=request_id,
        )
        metrics.record_geocode_request(cache_hit=result.cache_hit)
        return result

    nearby_result = await geocoding_service.search_category_near_landmark(
        clean_category,
        clean_landmark,
        radius_meters=radius_meters,
        limit=limit,
        request_id=request_id,
    )
    metrics.record_geocode_request(cache_hit=nearby_result.cache_hit)
    return nearby_result


@api_v1_router.post("/trips/plan", response_model=TripPlanResponse, tags=["trips"])
async def plan_trip(
    payload: TripPlanRequest,
    request: Request,
    session: Annotated[AsyncSession, Depends(get_db_session)],
    osrm_client: Annotated[OSRMClient, Depends(get_osrm_client)],
    redis_client: Annotated[RedisCacheClient, Depends(get_redis_client)],
    llm_client: Annotated[LLMClient, Depends(get_llm_client)],
    metrics: Annotated[MetricsRegistry, Depends(get_metrics_registry)],
    user: Annotated[dict | None, Depends(optional_user)],
) -> TripPlanResponse | JSONResponse:
    """Plan, optimize, and persist a multi-stop Ho Chi Minh City trip."""
    rate_limit_response = await _enforce_rate_limit(
        scope="trips_plan",
        request=request,
        redis_client=redis_client,
        metrics=metrics,
    )
    if rate_limit_response is not None:
        return rate_limit_response

    request_id = get_request_id(request)
    trip_service = TripService(
        session=session,
        geocoding_service=GeocodingService(
            repository=PlaceRepository(session),
            cache_client=redis_client,
        ),
        routing_service=RoutingService(osrm_client=osrm_client),
        trip_repository=TripRepository(session),
        llm_client=llm_client,
        redis_client=redis_client,
        metrics=metrics,
        agent_log_repository=AgentLogRepository(session),
    )

    try:
        result = await trip_service.plan_trip(payload, request_id=request_id)
        if user is not None and result.trip_id is not None:
            await TripRepository(session).assign_owner(result.trip_id, user["id"])
        return result
    except LLMParserError as exc:
        status_code = _LLM_ERROR_HTTP_STATUS.get(exc.code, exc.status_code)
        return JSONResponse(
            status_code=status_code,
            content={
                "code": exc.code,
                "message": exc.message,
                "request_id": request_id,
            },
        )
    except RoutingValidationError as exc:
        return JSONResponse(
            status_code=422,
            content={
                "code": "INVALID_TRIP_STOPS",
                "message": str(exc),
                "request_id": request_id,
            },
        )


@api_v1_router.post(
    "/trips/add-stop",
    response_model=AddStopToRouteResponse,
    tags=["trips"],
)
async def add_stop_to_route(
    payload: AddStopToRouteRequest,
    request: Request,
    session: Annotated[AsyncSession, Depends(get_db_session)],
    osrm_client: Annotated[OSRMClient, Depends(get_osrm_client)],
    redis_client: Annotated[RedisCacheClient, Depends(get_redis_client)],
    llm_client: Annotated[LLMClient, Depends(get_llm_client)],
    metrics: Annotated[MetricsRegistry, Depends(get_metrics_registry)],
) -> AddStopToRouteResponse | JSONResponse:
    """Insert one stop into an active route without mutating any saved trip snapshot."""
    rate_limit_response = await _enforce_rate_limit(
        scope="trips_plan",
        request=request,
        redis_client=redis_client,
        metrics=metrics,
    )
    if rate_limit_response is not None:
        return rate_limit_response

    request_id = get_request_id(request)
    trip_service = TripService(
        session=session,
        geocoding_service=GeocodingService(
            repository=PlaceRepository(session),
            cache_client=redis_client,
        ),
        routing_service=RoutingService(osrm_client=osrm_client),
        trip_repository=TripRepository(session),
        llm_client=llm_client,
        redis_client=redis_client,
        metrics=metrics,
        agent_log_repository=AgentLogRepository(session),
    )

    try:
        return await trip_service.add_stop_to_route(payload, request_id=request_id)
    except LLMParserError as exc:
        status_code = _LLM_ERROR_HTTP_STATUS.get(exc.code, exc.status_code)
        return JSONResponse(
            status_code=status_code,
            content={
                "code": exc.code,
                "message": exc.message,
                "request_id": request_id,
            },
        )
    except MaxTripStopsExceededError as exc:
        return JSONResponse(
            status_code=422,
            content={
                "code": "MAX_TRIP_STOPS_EXCEEDED",
                "message": str(exc),
                "request_id": request_id,
            },
        )
    except RoutingValidationError as exc:
        return JSONResponse(
            status_code=422,
            content={
                "code": "INVALID_TRIP_STOPS",
                "message": str(exc),
                "request_id": request_id,
            },
        )


@api_v1_router.get("/trips/{trip_id}", response_model=TripDetailResponse, tags=["trips"])
async def get_trip(
    trip_id: UUID,
    request: Request,
    session: Annotated[AsyncSession, Depends(get_db_session)],
    user: Annotated[dict, Depends(require_user)],
) -> TripDetailResponse | JSONResponse:
    """Fetch a previously persisted trip by UUID."""
    request_id = get_request_id(request)
    record = await TripRepository(session).get_owned_trip(trip_id, user["id"])
    if record is None:
        return JSONResponse(
            status_code=404,
            content={
                "code": "TRIP_NOT_FOUND",
                "message": f"Trip {trip_id} was not found.",
                "request_id": request_id,
            },
        )

    return TripDetailResponse(
        trip_id=record.id,
        raw_prompt=record.raw_prompt,
        routing_mode=record.routing_mode,
        total_distance_meters=record.total_distance_meters,
        total_duration_seconds=record.total_duration_seconds,
        stops=record.stops,
        geometry=record.geometry,
        created_at=record.created_at,
    )


@api_v1_router.get("/metrics", response_model=MetricsResponse, tags=["system"])
async def get_metrics(
    metrics: Annotated[MetricsRegistry, Depends(get_metrics_registry)],
) -> MetricsResponse:
    """Return in-process observability counters and per-stage latency averages."""
    return MetricsResponse.model_validate(metrics.snapshot())


api_v1_router.include_router(admin_router)
api_v1_router.include_router(feature_router)
api_v1_router.include_router(voice_router)

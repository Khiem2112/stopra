"""Health check and observability metrics response contracts."""

from typing import Literal

from pydantic import BaseModel, Field

ComponentStatus = Literal["ok", "down"]


class LivenessResponse(BaseModel):
    """Lightweight liveness check confirming the ASGI process is accepting HTTP requests."""

    status: Literal["ok"]
    service: str
    environment: str


class HealthResponse(BaseModel):
    """System health summary covering PostgreSQL, Redis, and OSRM dependencies."""

    status: Literal["ok", "degraded"]
    service: str
    environment: str
    components: dict[str, ComponentStatus] = Field(default_factory=dict)


class MetricsResponse(BaseModel):
    """Structured JSON snapshot of API counters and per-stage latency averages."""

    requests_total: dict[str, int]
    trip_plans_total: int
    trip_plan_osrm_total: int
    trip_plan_fallback_haversine_total: int
    trip_plan_unresolved_total: int
    geocode_requests_total: int
    geocode_cache_hits_total: int
    route_cache_hits_total: int
    llm_parse_calls_total: int
    llm_parse_failures_total: int
    rate_limit_rejected_total: int
    stage_duration_ms_sum: dict[str, float]
    stage_duration_ms_count: dict[str, int]
    stage_duration_ms_avg: dict[str, float]

"""Shared dependencies for version 1 HTTP endpoints."""

from collections.abc import AsyncIterator

from fastapi import Request

from app.clients.redis_client import RedisCacheClient
from app.core.metrics import MetricsRegistry


def get_request_id(request: Request) -> str:
    """Return the per-request correlation ID bound by middleware."""
    return str(getattr(request.state, "request_id", "unknown"))


def get_metrics_registry(request: Request) -> MetricsRegistry:
    """Resolve the shared MetricsRegistry from application state."""
    registry = getattr(request.app.state, "metrics", None)
    if isinstance(registry, MetricsRegistry):
        return registry
    created = MetricsRegistry()
    request.app.state.metrics = created
    return created


async def get_redis_client(request: Request) -> AsyncIterator[RedisCacheClient]:
    """Yield the lifespan Redis client, or a scoped client closed after the request."""
    shared = getattr(request.app.state, "redis_client", None)
    if isinstance(shared, RedisCacheClient):
        yield shared
        return

    transient = RedisCacheClient()
    try:
        yield transient
    finally:
        await transient.close()

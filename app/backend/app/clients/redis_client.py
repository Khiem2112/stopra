"""Resilient async Redis client for geocoding cache, rate limiting, and health checks."""

import json
from typing import Any
from urllib.parse import urlparse, urlunparse

import structlog
from redis.asyncio import Redis
from redis.exceptions import RedisError

from app.core.config import settings

logger = structlog.get_logger(__name__)


def _normalize_loopback_redis_url(url: str) -> str:
    """Avoid IPv6 ::1 timeouts on Windows when Docker binds Redis to 127.0.0.1."""
    parsed = urlparse(url)
    if parsed.hostname != "localhost":
        return url
    userinfo = ""
    if parsed.username is not None:
        userinfo = parsed.username
        if parsed.password is not None:
            userinfo = f"{userinfo}:{parsed.password}"
        userinfo = f"{userinfo}@"
    port_part = f":{parsed.port}" if parsed.port is not None else ""
    return urlunparse(parsed._replace(netloc=f"{userinfo}127.0.0.1{port_part}"))


class RedisCacheClient:
    """Async Redis wrapper that degrades gracefully when Redis is unavailable."""

    def __init__(
        self,
        redis_url: str | None = None,
        *,
        socket_connect_timeout: float = 1.0,
        socket_timeout: float = 1.0,
        redis_client: Redis | None = None,
    ) -> None:
        self._redis_url = _normalize_loopback_redis_url(redis_url or settings.redis_url)
        self._owns_client = redis_client is None
        self._client: Redis = (
            redis_client
            if redis_client is not None
            else Redis.from_url(
                self._redis_url,
                decode_responses=True,
                socket_connect_timeout=socket_connect_timeout,
                socket_timeout=socket_timeout,
                health_check_interval=30,
                retry_on_timeout=False,
            )
        )

    async def get_json(
        self,
        key: str,
        *,
        request_id: str | None = None,
    ) -> Any | None:
        """Fetch and decode a JSON value from Redis, returning None on miss or error."""
        try:
            raw = await self._client.get(key)
        except (RedisError, OSError, TimeoutError) as exc:
            logger.warning(
                "redis_cache_bypass",
                operation="get_json",
                key=key,
                request_id=request_id,
                error=str(exc),
                error_type=type(exc).__name__,
            )
            return None

        if raw is None:
            return None

        try:
            return json.loads(raw)
        except (TypeError, ValueError) as exc:
            logger.warning(
                "redis_cache_decode_error",
                operation="get_json",
                key=key,
                request_id=request_id,
                error=str(exc),
            )
            return None

    async def set_json(
        self,
        key: str,
        value: Any,
        ttl_seconds: int,
        *,
        request_id: str | None = None,
    ) -> bool:
        """Serialize and cache a JSON value with TTL, returning False on Redis errors."""
        if ttl_seconds <= 0:
            return False

        try:
            payload = json.dumps(value, ensure_ascii=False)
        except (TypeError, ValueError) as exc:
            logger.warning(
                "redis_cache_encode_error",
                operation="set_json",
                key=key,
                request_id=request_id,
                error=str(exc),
            )
            return False

        try:
            await self._client.set(key, payload, ex=ttl_seconds)
            return True
        except (RedisError, OSError, TimeoutError) as exc:
            logger.warning(
                "redis_cache_bypass",
                operation="set_json",
                key=key,
                request_id=request_id,
                error=str(exc),
                error_type=type(exc).__name__,
            )
            return False

    async def increment_with_expiry(
        self,
        key: str,
        window_seconds: int,
        *,
        request_id: str | None = None,
    ) -> int | None:
        """Increment a sliding/fixed window counter and ensure expiry, returning None on error."""
        if window_seconds <= 0:
            raise ValueError("window_seconds must be a positive integer.")

        try:
            async with self._client.pipeline(transaction=True) as pipeline:
                pipeline.incr(key).expire(key, window_seconds, nx=True)
                count, _ = await pipeline.execute()
            return int(count)
        except (RedisError, OSError, TimeoutError) as exc:
            logger.warning(
                "redis_rate_limit_bypass",
                operation="increment_with_expiry",
                key=key,
                request_id=request_id,
                error=str(exc),
                error_type=type(exc).__name__,
            )
            return None

    async def check_health(self) -> bool:
        """Check Redis responsiveness via PING without raising."""
        try:
            return bool(await self._client.ping())
        except (RedisError, OSError, TimeoutError) as exc:
            logger.warning(
                "redis_healthcheck_failed",
                error=str(exc),
                error_type=type(exc).__name__,
            )
            return False

    async def close(self) -> None:
        """Close the underlying Redis connection pool if owned by this wrapper."""
        if not self._owns_client:
            return
        try:
            await self._client.aclose()
        except (RedisError, OSError, TimeoutError) as exc:
            logger.warning(
                "redis_close_failed",
                error=str(exc),
                error_type=type(exc).__name__,
            )

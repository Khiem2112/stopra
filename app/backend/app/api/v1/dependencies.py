"""Shared dependencies for version 1 HTTP endpoints."""

import ipaddress
import json
from collections.abc import AsyncIterator, Iterable
from functools import lru_cache

from fastapi import Request

from app.clients.redis_client import RedisCacheClient
from app.core.config import settings
from app.core.metrics import MetricsRegistry

_IPNetwork = ipaddress.IPv4Network | ipaddress.IPv6Network
_IPAddress = ipaddress.IPv4Address | ipaddress.IPv6Address


def _parse_ip(value: str) -> _IPAddress | None:
    candidate = value.strip()
    if not candidate:
        return None
    try:
        return ipaddress.ip_address(candidate)
    except ValueError:
        return None


@lru_cache(maxsize=16)
def _compile_trusted_proxies(
    raw_entries: tuple[str, ...],
) -> tuple[tuple[_IPNetwork, ...], frozenset[str]]:
    networks: list[_IPNetwork] = []
    literals: set[str] = set()
    for entry in raw_entries:
        cleaned = entry.strip()
        if not cleaned:
            continue
        try:
            networks.append(ipaddress.ip_network(cleaned, strict=False))
        except ValueError:
            literals.add(cleaned.lower())
    return tuple(networks), frozenset(literals)


def _split_proxy_entries(raw: str | Iterable[str]) -> tuple[str, ...]:
    if isinstance(raw, str):
        stripped = raw.strip()
        if stripped.startswith("["):
            try:
                parsed = json.loads(stripped)
            except json.JSONDecodeError:
                parsed = None
            if isinstance(parsed, list):
                return tuple(str(item).strip() for item in parsed if str(item).strip())
        return tuple(item.strip() for item in stripped.split(",") if item.strip())
    return tuple(str(item).strip() for item in raw if str(item).strip())


def _is_trusted_proxy(
    host: str,
    networks: tuple[_IPNetwork, ...],
    literals: frozenset[str],
) -> bool:
    parsed = _parse_ip(host)
    if parsed is not None:
        return any(parsed in network for network in networks)
    return host.strip().lower() in literals


def get_client_ip(request: Request) -> str:
    """Extract client IP, trusting forwarded headers only from configured proxy peers."""
    peer_host = request.client.host.strip() if request.client and request.client.host else ""
    if not peer_host:
        return "unknown"

    networks, literals = _compile_trusted_proxies(
        _split_proxy_entries(settings.trusted_proxy_ips)
    )
    if not _is_trusted_proxy(peer_host, networks, literals):
        return peer_host

    forwarded_for = request.headers.get("X-Forwarded-For", "")
    if forwarded_for:
        valid_hops: list[_IPAddress] = []
        for raw_hop in forwarded_for.split(","):
            parsed_hop = _parse_ip(raw_hop)
            if parsed_hop is not None:
                valid_hops.append(parsed_hop)
        # Walk right-to-left so appended upstream proxy hops cannot hide spoofed left hops.
        for hop in reversed(valid_hops):
            if not any(hop in network for network in networks):
                return str(hop)
        if valid_hops:
            return str(valid_hops[0])

    real_ip = _parse_ip(request.headers.get("X-Real-IP", ""))
    if real_ip is not None:
        return str(real_ip)

    return peer_host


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

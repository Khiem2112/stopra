"""Unit tests for same-origin write checks across local dev and reverse-proxy tunnels."""

from __future__ import annotations

import pytest
from fastapi import HTTPException
from starlette.requests import Request

from app.core.user_auth import require_same_origin


def _build_request(
    *,
    scheme: str = "http",
    host: str = "127.0.0.1:8000",
    headers: dict[str, str] | None = None,
) -> Request:
    raw_headers: list[tuple[bytes, bytes]] = [(b"host", host.encode("latin-1"))]
    if headers:
        for key, value in headers.items():
            raw_headers.append((key.lower().encode("latin-1"), value.encode("latin-1")))
    scope = {
        "type": "http",
        "method": "POST",
        "scheme": scheme,
        "path": "/api/v1/tourism/plan",
        "headers": raw_headers,
    }
    return Request(scope)


def test_require_same_origin_allows_forwarded_https_tunnel_host() -> None:
    request = _build_request(
        host="127.0.0.1:8000",
        headers={
            "origin": "https://tunnel.example.com",
            "x-forwarded-proto": "https,http",
            "x-forwarded-host": "tunnel.example.com",
            "sec-fetch-site": "same-origin",
        },
    )
    require_same_origin(request)


def test_require_same_origin_allows_preserved_host_with_forwarded_https() -> None:
    request = _build_request(
        host="tunnel.example.com",
        headers={
            "origin": "https://tunnel.example.com",
            "x-forwarded-proto": "https",
            "sec-fetch-site": "same-origin",
        },
    )
    require_same_origin(request)


def test_require_same_origin_allows_local_127_loopback_origin() -> None:
    request = _build_request(
        host="127.0.0.1:8000",
        headers={
            "origin": "http://127.0.0.1:5173",
            "sec-fetch-site": "same-origin",
        },
    )
    require_same_origin(request)


def test_require_same_origin_rejects_untrusted_origin_and_cross_site() -> None:
    cross_site_req = _build_request(
        host="tunnel.example.com",
        headers={
            "origin": "https://tunnel.example.com",
            "x-forwarded-proto": "https",
            "sec-fetch-site": "cross-site",
        },
    )
    with pytest.raises(HTTPException) as exc_info:
        require_same_origin(cross_site_req)
    assert exc_info.value.status_code == 403

    evil_origin_req = _build_request(
        host="tunnel.example.com",
        headers={
            "origin": "https://evil.example.com",
            "x-forwarded-proto": "https",
        },
    )
    with pytest.raises(HTTPException) as evil_exc:
        require_same_origin(evil_origin_req)
    assert evil_exc.value.status_code == 403

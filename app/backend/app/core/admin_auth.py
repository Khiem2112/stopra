"""Stateless HMAC-signed admin session authentication and password verification."""

from __future__ import annotations

import base64
import hashlib
import hmac
import json
import time
from dataclasses import dataclass

from app.core.config import settings

ADMIN_SESSION_COOKIE_NAME = "stopra_admin_session"
_SESSION_DERIVATION_CONTEXT = b"stopra-admin-session-v1"


@dataclass(frozen=True)
class AdminSessionPayload:
    """Verified admin session claims extracted from a signed token."""

    username: str
    issued_at: int
    expires_at: int


class AdminAuthError(Exception):
    """Domain error raised when admin configuration or session checks fail."""

    def __init__(self, code: str, message: str, *, status_code: int = 401) -> None:
        super().__init__(message)
        self.code = code
        self.message = message
        self.status_code = status_code


def is_admin_auth_configured() -> bool:
    """Return True when both admin username and password are configured."""
    return bool(settings.admin_username.strip() and settings.admin_password.strip())


def _resolve_signing_secret() -> bytes:
    configured_secret = settings.admin_session_secret.strip()
    if configured_secret:
        return configured_secret.encode("utf-8")

    admin_password = settings.admin_password.strip()
    if not admin_password:
        raise AdminAuthError(
            code="ADMIN_AUTH_NOT_CONFIGURED",
            message="Admin authentication is not configured on this server.",
            status_code=503,
        )
    return hmac.new(
        admin_password.encode("utf-8"),
        _SESSION_DERIVATION_CONTEXT,
        hashlib.sha256,
    ).digest()


def _verify_password_secret(candidate: str, configured: str) -> bool:
    if configured.startswith("pbkdf2_sha256$"):
        parts = configured.split("$", 3)
        if len(parts) != 4:
            return False
        _, iter_raw, salt, expected_hex = parts
        try:
            iterations = int(iter_raw)
        except ValueError:
            return False
        if iterations < 10_000:
            return False
        derived = hashlib.pbkdf2_hmac(
            "sha256",
            candidate.encode("utf-8"),
            salt.encode("utf-8"),
            iterations,
        ).hex()
        return hmac.compare_digest(derived, expected_hex)

    return hmac.compare_digest(candidate.encode("utf-8"), configured.encode("utf-8"))


def verify_admin_credentials(username: str, password: str) -> str:
    """Validate admin credentials using constant-time comparisons."""
    if not is_admin_auth_configured():
        raise AdminAuthError(
            code="ADMIN_AUTH_NOT_CONFIGURED",
            message="Admin authentication is not configured on this server.",
            status_code=503,
        )

    expected_user = settings.admin_username.strip()
    expected_password = settings.admin_password.strip()
    user_ok = hmac.compare_digest(
        username.strip().encode("utf-8"),
        expected_user.encode("utf-8"),
    )
    password_ok = _verify_password_secret(password, expected_password)

    if not (user_ok and password_ok):
        raise AdminAuthError(
            code="INVALID_ADMIN_CREDENTIALS",
            message="Invalid admin username or password.",
            status_code=401,
        )

    return expected_user


def _b64url_encode(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode("ascii")


def _b64url_decode(encoded: str) -> bytes:
    padding = "=" * (-len(encoded) % 4)
    return base64.urlsafe_b64decode(f"{encoded}{padding}".encode("ascii"))


def issue_admin_session_token(
    username: str,
    *,
    now: int | None = None,
) -> tuple[str, AdminSessionPayload]:
    """Sign an HMAC-SHA256 admin session token with bounded TTL."""
    secret = _resolve_signing_secret()
    issued_at = int(time.time()) if now is None else now
    ttl = max(300, int(settings.admin_session_ttl_seconds))
    expires_at = issued_at + ttl

    claims = {"sub": username, "iat": issued_at, "exp": expires_at}
    encoded_payload = _b64url_encode(
        json.dumps(claims, separators=(",", ":"), sort_keys=True).encode("utf-8")
    )
    signature = hmac.new(secret, encoded_payload.encode("ascii"), hashlib.sha256).digest()
    token = f"{encoded_payload}.{_b64url_encode(signature)}"
    return token, AdminSessionPayload(
        username=username,
        issued_at=issued_at,
        expires_at=expires_at,
    )


def verify_admin_session_token(
    token: str,
    *,
    now: int | None = None,
) -> AdminSessionPayload:
    """Verify token signature, expiration, and configured admin identity."""
    if not is_admin_auth_configured():
        raise AdminAuthError(
            code="ADMIN_AUTH_NOT_CONFIGURED",
            message="Admin authentication is not configured on this server.",
            status_code=503,
        )

    if not token or "." not in token:
        raise AdminAuthError(
            code="ADMIN_UNAUTHORIZED",
            message="Admin authentication is required.",
            status_code=401,
        )

    encoded_payload, encoded_sig = token.split(".", 1)
    if not encoded_payload or not encoded_sig:
        raise AdminAuthError(
            code="ADMIN_UNAUTHORIZED",
            message="Admin authentication is required.",
            status_code=401,
        )

    secret = _resolve_signing_secret()
    expected_sig = hmac.new(secret, encoded_payload.encode("ascii"), hashlib.sha256).digest()
    try:
        actual_sig = _b64url_decode(encoded_sig)
    except (ValueError, UnicodeEncodeError):
        raise AdminAuthError(
            code="ADMIN_UNAUTHORIZED",
            message="Invalid admin session token.",
            status_code=401,
        ) from None

    if not hmac.compare_digest(actual_sig, expected_sig):
        raise AdminAuthError(
            code="ADMIN_UNAUTHORIZED",
            message="Invalid admin session token.",
            status_code=401,
        )

    try:
        claims = json.loads(_b64url_decode(encoded_payload).decode("utf-8"))
    except (ValueError, UnicodeDecodeError):
        raise AdminAuthError(
            code="ADMIN_UNAUTHORIZED",
            message="Invalid admin session payload.",
            status_code=401,
        ) from None

    if not isinstance(claims, dict):
        raise AdminAuthError(
            code="ADMIN_UNAUTHORIZED",
            message="Invalid admin session payload.",
            status_code=401,
        )

    subject = claims.get("sub")
    issued_at = claims.get("iat")
    expires_at = claims.get("exp")
    if (
        not isinstance(subject, str)
        or not isinstance(issued_at, int)
        or not isinstance(expires_at, int)
    ):
        raise AdminAuthError(
            code="ADMIN_UNAUTHORIZED",
            message="Invalid admin session claims.",
            status_code=401,
        )

    current_ts = int(time.time()) if now is None else now
    if expires_at <= current_ts:
        raise AdminAuthError(
            code="ADMIN_SESSION_EXPIRED",
            message="Admin session has expired. Please sign in again.",
            status_code=401,
        )

    expected_user = settings.admin_username.strip()
    if not hmac.compare_digest(subject.encode("utf-8"), expected_user.encode("utf-8")):
        raise AdminAuthError(
            code="ADMIN_UNAUTHORIZED",
            message="Invalid admin session subject.",
            status_code=401,
        )

    return AdminSessionPayload(
        username=subject,
        issued_at=issued_at,
        expires_at=expires_at,
    )

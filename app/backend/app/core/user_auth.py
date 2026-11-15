"""User password hashing, same-origin write checks and scoped session dependencies."""

import hashlib
import hmac
import secrets
from typing import Annotated, Any
from urllib.parse import urlsplit

from fastapi import Depends, HTTPException, Request
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings
from app.core.database import get_db_session
from app.repositories.account_repository import AccountRepository

USER_COOKIE = "stopra_user_session"


def hash_token(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


def hash_password(password: str) -> str:
    salt = secrets.token_hex(16)
    derived = hashlib.scrypt(password.encode(), salt=salt.encode(), n=16384, r=8, p=1)
    return f"scrypt${salt}${derived.hex()}"


def verify_password(password: str, stored: str) -> bool:
    parts = stored.split("$")
    if len(parts) != 3 or parts[0] != "scrypt":
        return False
    derived = hashlib.scrypt(password.encode(), salt=parts[1].encode(), n=16384, r=8, p=1)
    return hmac.compare_digest(derived.hex(), parts[2])


def require_same_origin(request: Request) -> None:
    """Cookies never authorize writes initiated by another origin."""
    origin = (request.headers.get("origin") or "").strip().rstrip("/")
    allowed = {
        f"{request.url.scheme}://{request.url.netloc}",
        *(item.strip().rstrip("/") for item in settings.cors_origins.split(",") if item.strip()),
    }
    forwarded_proto = (request.headers.get("x-forwarded-proto") or "").split(",")[0].strip().lower()
    if forwarded_proto == "https":
        allowed.add(f"https://{request.url.netloc}")
    forwarded_host = (request.headers.get("x-forwarded-host") or "").split(",")[0].strip()
    if forwarded_host:
        allowed.add(f"{request.url.scheme}://{forwarded_host}")
        if forwarded_proto == "https":
            allowed.add(f"https://{forwarded_host}")
    if request.headers.get("sec-fetch-site") == "cross-site" or (
        origin and (urlsplit(origin).scheme not in ("http", "https") or origin not in allowed)
    ):
        raise HTTPException(403, "Yêu cầu phải đến từ giao diện Stopra cùng origin.")


async def optional_user(
    request: Request, session: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any] | None:
    token = request.cookies.get(USER_COOKIE)
    if not token:
        return None
    return await AccountRepository(session).user(hash_token(token))


async def require_user(
    user: Annotated[dict[str, Any] | None, Depends(optional_user)],
) -> dict[str, Any]:
    if user is None:
        raise HTTPException(401, "Vui lòng đăng nhập lại để mở lịch sử cá nhân.")
    return user

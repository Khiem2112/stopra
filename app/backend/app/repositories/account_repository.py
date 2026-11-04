"""Separate user accounts and revocable sessions; no admin-session reuse."""

from datetime import datetime
from typing import Any
from uuid import UUID, uuid4

from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession


class AccountRepository:
    def __init__(self, session: AsyncSession) -> None:
        self.session = session

    async def register(self, email: str, password_hash: str) -> UUID | None:
        user_id = await self.session.scalar(text("""
            INSERT INTO user_accounts(id,email,password_hash) VALUES(:id,:email,:hash)
            ON CONFLICT(email) DO NOTHING RETURNING id
        """), {"id": uuid4(), "email": email.casefold(), "hash": password_hash})
        await self.session.commit()
        return user_id

    async def credentials(self, email: str) -> dict[str, Any] | None:
        row = (await self.session.execute(text("""
            SELECT id,email,password_hash FROM user_accounts WHERE email=:email
        """), {"email": email.casefold()})).mappings().one_or_none()
        await self.session.commit()
        return dict(row) if row else None

    async def create_session(self, user_id: UUID, token_hash: str, expires: datetime) -> None:
        await self.session.execute(text("""
            INSERT INTO user_sessions(token_hash,user_id,expires_at) VALUES(:hash,:id,:expires)
        """), {"hash": token_hash, "id": user_id, "expires": expires})
        await self.session.commit()

    async def user(self, token_hash: str) -> dict[str, Any] | None:
        row = (await self.session.execute(text("""
            SELECT a.id,a.email,s.expires_at FROM user_sessions s
            JOIN user_accounts a ON a.id=s.user_id
            WHERE s.token_hash=:hash AND s.expires_at>now()
        """), {"hash": token_hash})).mappings().one_or_none()
        await self.session.commit()
        return dict(row) if row else None

    async def logout(self, token_hash: str) -> None:
        await self.session.execute(text("DELETE FROM user_sessions WHERE token_hash=:hash"),
                                   {"hash": token_hash})
        await self.session.commit()

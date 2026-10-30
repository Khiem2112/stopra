"""Async SQLAlchemy engine, session factory, and database health check helpers."""

from collections.abc import AsyncIterator

import structlog
from sqlalchemy import text
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.ext.asyncio import (
    AsyncEngine,
    AsyncSession,
    async_sessionmaker,
    create_async_engine,
)

from app.core.config import settings

logger = structlog.get_logger(__name__)

engine: AsyncEngine = create_async_engine(
    settings.database_url,
    pool_pre_ping=True,
    pool_size=5,
    max_overflow=10,
    echo=False,
)

async_session_factory: async_sessionmaker[AsyncSession] = async_sessionmaker(
    bind=engine,
    class_=AsyncSession,
    expire_on_commit=False,
    autoflush=False,
    autocommit=False,
)


async def get_db_session() -> AsyncIterator[AsyncSession]:
    """FastAPI dependency yielding a scoped async SQLAlchemy session."""
    async with async_session_factory() as session:
        yield session


async def check_database_health(
    *,
    target_engine: AsyncEngine | None = None,
    timeout_seconds: float = 2.0,
) -> bool:
    """Verify PostgreSQL/PostGIS connectivity without raising on transport errors."""
    active_engine = target_engine or engine
    try:
        async with active_engine.connect() as conn:
            await conn.execute(
                text("SELECT 1"),
                execution_options={"timeout": timeout_seconds},
            )
        return True
    except (SQLAlchemyError, OSError, TimeoutError) as exc:
        logger.warning(
            "database_healthcheck_failed",
            error=str(exc),
            error_type=type(exc).__name__,
        )
        return False


async def close_database_engine() -> None:
    """Dispose the shared async engine pool cleanly during application shutdown."""
    await engine.dispose()

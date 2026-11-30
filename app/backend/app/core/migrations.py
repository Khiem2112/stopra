"""Sequential, idempotent PostgreSQL/PostGIS SQL migration runner."""

from __future__ import annotations

import argparse
import asyncio
import hashlib
import os
import re
from collections.abc import Awaitable, Callable, Sequence
from dataclasses import dataclass
from pathlib import Path
from typing import Literal

import asyncpg
import structlog
from sqlalchemy.engine import make_url

from app.core.config import settings
from app.core.logging import configure_logging

logger = structlog.get_logger(__name__)

_MIGRATION_ADVISORY_LOCK_ID = 7420261129
_OUTER_TX_WRAPPER_RE = re.compile(r"(?im)^\s*(?:BEGIN|COMMIT)\s*;\s*$")

MIGRATIONS: tuple[tuple[str, str], ...] = (
    ("001_init_db", "init_db.sql"),
    ("002_place_sources", "migrate_place_sources.sql"),
    ("003_tourism_and_accounts", "migrate_tourism_and_accounts.sql"),
    ("004_place_search_tags", "migrate_place_search_tags.sql"),
)

_CREATE_SCHEMA_MIGRATIONS_SQL = """
CREATE TABLE IF NOT EXISTS schema_migrations (
    version TEXT PRIMARY KEY,
    checksum TEXT NOT NULL,
    applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
)
"""

MigrationStatus = Literal["applied", "baselined", "skipped"]


@dataclass(frozen=True)
class MigrationRecord:
    version: str
    filename: str
    checksum: str
    status: MigrationStatus


def normalize_database_url(database_url: str) -> str:
    """Convert SQLAlchemy asyncpg URLs into plain asyncpg-compatible postgresql DSNs."""
    return (
        make_url(database_url)
        .set(drivername="postgresql")
        .render_as_string(hide_password=False)
    )


def resolve_script_dir(script_dir: Path | None = None) -> Path:
    """Locate the directory containing Stopra SQL migration scripts."""
    candidates: list[Path] = []
    if script_dir is not None:
        candidates.append(script_dir)
    env_dir = (os.environ.get("APP_SCRIPT_DIR") or "").strip()
    if env_dir:
        candidates.append(Path(env_dir))

    module_path = Path(__file__).resolve()
    if len(module_path.parents) > 2:
        candidates.append(module_path.parents[2] / "script")
    if len(module_path.parents) > 4:
        candidates.append(module_path.parents[4] / "script")

    for candidate in candidates:
        if (candidate / "init_db.sql").is_file():
            return candidate

    searched = ", ".join(str(path) for path in candidates)
    raise FileNotFoundError(f"Could not locate SQL migration scripts in: {searched}")


def strip_outer_transaction_wrappers(sql_text: str) -> str:
    """Strip top-level BEGIN;/COMMIT; lines so SQL runs inside an asyncpg transaction."""
    return _OUTER_TX_WRAPPER_RE.sub("", sql_text).strip()


async def _tables_exist(conn: asyncpg.Connection, table_names: Sequence[str]) -> bool:
    for table_name in table_names:
        regclass = await conn.fetchval("SELECT to_regclass($1)", table_name)
        if regclass is None:
            return False
    return True


async def _column_exists(
    conn: asyncpg.Connection,
    table_name: str,
    column_name: str,
    *,
    require_nullable: bool = False,
) -> bool:
    is_nullable = await conn.fetchval(
        """
        SELECT is_nullable
        FROM information_schema.columns
        WHERE table_schema = 'public'
          AND table_name = $1
          AND column_name = $2
        """,
        table_name,
        column_name,
    )
    if is_nullable is None:
        return False
    if require_nullable:
        return str(is_nullable).upper() == "YES"
    return True


async def _is_001_baselined(conn: asyncpg.Connection) -> bool:
    if not await _tables_exist(
        conn,
        ("public.places", "public.place_sources", "public.trips", "public.agent_logs"),
    ):
        return False
    fn_oid = await conn.fetchval(
        """
        SELECT oid
        FROM pg_proc
        WHERE pronamespace = 'public'::regnamespace
          AND proname = 'immutable_unaccent'
        LIMIT 1
        """
    )
    return fn_oid is not None


async def _is_002_baselined(conn: asyncpg.Connection) -> bool:
    if not await _tables_exist(conn, ("public.places", "public.place_sources")):
        return False
    has_data_source = await _column_exists(conn, "places", "data_source")
    nullable_osm_type = await _column_exists(
        conn, "places", "osm_type", require_nullable=True
    )
    nullable_osm_id = await _column_exists(
        conn, "places", "osm_id", require_nullable=True
    )
    if not (has_data_source and nullable_osm_type and nullable_osm_id):
        return False
    has_constraint = await conn.fetchval(
        """
        SELECT 1
        FROM pg_constraint
        WHERE conrelid = 'public.places'::regclass
          AND conname = 'places_source_identity_check'
        """
    )
    return has_constraint is not None


async def _is_003_baselined(conn: asyncpg.Connection) -> bool:
    if not await _tables_exist(
        conn,
        (
            "public.user_accounts",
            "public.user_sessions",
            "public.tourism_content",
            "public.tourism_revisions",
            "public.day_plans",
            "public.saved_trips",
            "public.trip_shares",
        ),
    ):
        return False
    return await _column_exists(conn, "trips", "owner_id")


async def _is_004_baselined(conn: asyncpg.Connection) -> bool:
    if not await _tables_exist(
        conn,
        ("public.place_search_tags", "public.place_search_tag_revision"),
    ):
        return False
    fn_count = await conn.fetchval(
        """
        SELECT COUNT(DISTINCT proname)
        FROM pg_proc
        WHERE pronamespace = 'public'::regnamespace
          AND proname = ANY($1::text[])
        """,
        ["extract_place_search_tags", "refresh_place_search_tags"],
    )
    return int(fn_count or 0) == 2


_BASELINE_CHECKS: dict[str, Callable[[asyncpg.Connection], Awaitable[bool]]] = {
    "001_init_db": _is_001_baselined,
    "002_place_sources": _is_002_baselined,
    "003_tourism_and_accounts": _is_003_baselined,
    "004_place_search_tags": _is_004_baselined,
}


async def run_migrations(
    *,
    database_url: str | None = None,
    script_dir: Path | None = None,
) -> list[MigrationRecord]:
    """Apply all ordered SQL migrations idempotently under a PostgreSQL advisory lock."""
    resolved_dir = resolve_script_dir(script_dir)
    dsn = normalize_database_url(database_url or settings.database_url)
    conn = await asyncpg.connect(dsn)
    results: list[MigrationRecord] = []

    await conn.execute("SELECT pg_advisory_lock($1)", _MIGRATION_ADVISORY_LOCK_ID)
    try:
        await conn.execute(_CREATE_SCHEMA_MIGRATIONS_SQL)
        rows = await conn.fetch("SELECT version, checksum FROM schema_migrations")
        applied: dict[str, str] = {row["version"]: row["checksum"] for row in rows}
        allow_baseline = len(applied) == 0

        for version, filename in MIGRATIONS:
            file_path = resolved_dir / filename
            raw_bytes = file_path.read_bytes()
            checksum = hashlib.sha256(raw_bytes).hexdigest()

            if version in applied:
                recorded_checksum = applied[version]
                if recorded_checksum != checksum:
                    raise RuntimeError(
                        f"Checksum mismatch for migration {version}: "
                        f"expected {recorded_checksum}, got {checksum}"
                    )
                logger.info("migration_skipped", version=version, filename=filename)
                results.append(
                    MigrationRecord(
                        version=version,
                        filename=filename,
                        checksum=checksum,
                        status="skipped",
                    )
                )
                continue

            baseline_fn = _BASELINE_CHECKS.get(version)
            if allow_baseline and baseline_fn is not None and await baseline_fn(conn):
                async with conn.transaction():
                    await conn.execute(
                        """
                        INSERT INTO schema_migrations (version, checksum)
                        VALUES ($1, $2)
                        ON CONFLICT (version) DO NOTHING
                        """,
                        version,
                        checksum,
                    )
                logger.info("migration_baselined", version=version, filename=filename)
                results.append(
                    MigrationRecord(
                        version=version,
                        filename=filename,
                        checksum=checksum,
                        status="baselined",
                    )
                )
                continue

            sql_body = strip_outer_transaction_wrappers(raw_bytes.decode("utf-8"))
            async with conn.transaction():
                if sql_body:
                    await conn.execute(sql_body)
                await conn.execute(
                    """
                    INSERT INTO schema_migrations (version, checksum)
                    VALUES ($1, $2)
                    """,
                    version,
                    checksum,
                )
            allow_baseline = False
            logger.info("migration_applied", version=version, filename=filename)
            results.append(
                MigrationRecord(
                    version=version,
                    filename=filename,
                    checksum=checksum,
                    status="applied",
                )
            )

        return results
    finally:
        try:
            await conn.execute("SELECT pg_advisory_unlock($1)", _MIGRATION_ADVISORY_LOCK_ID)
        finally:
            await conn.close()


def main(argv: Sequence[str] | None = None) -> int:
    """CLI entrypoint for executing Stopra SQL migrations."""
    parser = argparse.ArgumentParser(
        prog="python -m app.core.migrations",
        description="Run Stopra PostgreSQL/PostGIS migrations idempotently.",
    )
    parser.add_argument(
        "--database-url",
        default=None,
        help="Optional database URL overriding DATABASE_URL / settings.database_url.",
    )
    parser.add_argument(
        "--script-dir",
        type=Path,
        default=None,
        help="Optional directory containing SQL migration files.",
    )
    args = parser.parse_args(argv)

    configure_logging(settings.log_level)
    records = asyncio.run(
        run_migrations(
            database_url=args.database_url,
            script_dir=args.script_dir,
        )
    )
    logger.info(
        "migrations_completed",
        applied=sum(1 for item in records if item.status == "applied"),
        baselined=sum(1 for item in records if item.status == "baselined"),
        skipped=sum(1 for item in records if item.status == "skipped"),
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

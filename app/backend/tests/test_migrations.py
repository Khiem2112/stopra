"""Unit and live PostgreSQL/PostGIS tests for the idempotent SQL migration runner."""

from __future__ import annotations

import shutil
import uuid
from collections.abc import AsyncIterator
from pathlib import Path

import asyncpg
import pytest
from sqlalchemy.engine import make_url

from app.core.config import settings
from app.core.migrations import (
    MIGRATIONS,
    normalize_database_url,
    resolve_script_dir,
    run_migrations,
    strip_outer_transaction_wrappers,
)


def test_normalize_database_url_converts_asyncpg_driver() -> None:
    converted = normalize_database_url(
        "postgresql+asyncpg://stopra:secret@127.0.0.1:15432/stopra"
    )
    assert converted == "postgresql://stopra:secret@127.0.0.1:15432/stopra"


def test_resolve_script_dir_supports_env_override_and_repo_layout(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
) -> None:
    default_dir = resolve_script_dir()
    assert (default_dir / "init_db.sql").is_file()

    custom_dir = tmp_path / "custom_scripts"
    custom_dir.mkdir()
    (custom_dir / "init_db.sql").write_text("SELECT 1;", encoding="utf-8")
    monkeypatch.setenv("APP_SCRIPT_DIR", str(custom_dir))
    assert resolve_script_dir() == custom_dir


def test_strip_outer_transaction_wrappers_preserves_inner_statements() -> None:
    sql = "BEGIN;\nSET LOCAL lock_timeout = '10s';\nCREATE TABLE demo(id INT);\nCOMMIT;\n"
    stripped = strip_outer_transaction_wrappers(sql)
    assert "BEGIN;" not in stripped
    assert "COMMIT;" not in stripped
    assert "SET LOCAL lock_timeout = '10s';" in stripped
    assert "CREATE TABLE demo(id INT);" in stripped


@pytest.fixture
async def disposable_postgis_db() -> AsyncIterator[str]:
    admin_dsn = normalize_database_url(settings.database_url)
    try:
        admin_conn = await asyncpg.connect(admin_dsn, timeout=3)
    except (OSError, asyncpg.PostgresError):
        pytest.skip("Local PostgreSQL/PostGIS is unavailable")

    db_name = f"stopra_test_mig_{uuid.uuid4().hex[:12]}"
    try:
        await admin_conn.execute(f'CREATE DATABASE "{db_name}"')
    except asyncpg.PostgresError:
        await admin_conn.close()
        pytest.skip("Unable to create disposable migration test database")

    target_url = (
        make_url(settings.database_url)
        .set(database=db_name)
        .render_as_string(hide_password=False)
    )
    try:
        yield target_url
    finally:
        await admin_conn.execute(f'DROP DATABASE IF EXISTS "{db_name}" WITH (FORCE)')
        await admin_conn.close()


async def test_migrations_are_idempotent_across_double_run_on_empty_db(
    disposable_postgis_db: str,
) -> None:
    first_run = await run_migrations(database_url=disposable_postgis_db)
    assert [(item.version, item.status) for item in first_run] == [
        ("001_init_db", "applied"),
        ("002_place_sources", "applied"),
        ("003_tourism_and_accounts", "applied"),
        ("004_place_search_tags", "applied"),
    ]

    second_run = await run_migrations(database_url=disposable_postgis_db)
    assert [(item.version, item.status) for item in second_run] == [
        ("001_init_db", "skipped"),
        ("002_place_sources", "skipped"),
        ("003_tourism_and_accounts", "skipped"),
        ("004_place_search_tags", "skipped"),
    ]

    conn = await asyncpg.connect(normalize_database_url(disposable_postgis_db))
    try:
        versions = [
            row["version"]
            for row in await conn.fetch(
                "SELECT version FROM schema_migrations ORDER BY version"
            )
        ]
        assert versions == [version for version, _ in MIGRATIONS]
        for table_name in (
            "places",
            "place_sources",
            "trips",
            "agent_logs",
            "user_accounts",
            "user_sessions",
            "tourism_content",
            "tourism_revisions",
            "day_plans",
            "saved_trips",
            "trip_shares",
            "place_search_tags",
            "place_search_tag_revision",
        ):
            assert await conn.fetchval("SELECT to_regclass($1)", f"public.{table_name}") is not None
        refreshed = await conn.fetchval("SELECT refresh_place_search_tags()")
        assert refreshed == 0
    finally:
        await conn.close()


async def test_migrations_baseline_preexisting_full_and_partial_schemas(
    disposable_postgis_db: str,
    tmp_path: Path,
) -> None:
    script_dir = resolve_script_dir()
    dsn = normalize_database_url(disposable_postgis_db)
    conn = await asyncpg.connect(dsn)
    try:
        await conn.execute((script_dir / "init_db.sql").read_text(encoding="utf-8"))
        await conn.execute(
            """
            INSERT INTO places (osm_type, osm_id, data_source, name, location)
            VALUES ('node', 1001, 'osm', 'Legacy Place', ST_SetSRID(ST_MakePoint(106.7, 10.77), 4326)::geography)
            """
        )
    finally:
        await conn.close()

    partial_run = await run_migrations(database_url=disposable_postgis_db)
    assert [(item.version, item.status) for item in partial_run] == [
        ("001_init_db", "baselined"),
        ("002_place_sources", "baselined"),
        ("003_tourism_and_accounts", "applied"),
        ("004_place_search_tags", "applied"),
    ]

    conn = await asyncpg.connect(dsn)
    try:
        assert await conn.fetchval("SELECT COUNT(*) FROM places") == 1
        assert await conn.fetchval("SELECT to_regclass('public.trip_shares')") is not None
        assert await conn.fetchval("SELECT to_regclass('public.place_search_tags')") is not None
    finally:
        await conn.close()

    copied_dir = tmp_path / "copied_scripts"
    copied_dir.mkdir()
    for _, filename in MIGRATIONS:
        shutil.copy2(script_dir / filename, copied_dir / filename)

    # Modifying an already-recorded SQL file must fail closed on checksum verification.
    modified_file = copied_dir / "migrate_place_search_tags.sql"
    modified_file.write_text(
        modified_file.read_text(encoding="utf-8") + "\n-- tampered\n",
        encoding="utf-8",
    )
    with pytest.raises(RuntimeError, match="Checksum mismatch"):
        await run_migrations(database_url=disposable_postgis_db, script_dir=copied_dir)

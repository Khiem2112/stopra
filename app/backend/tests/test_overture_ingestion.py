"""Validate source identity, spatial matching, and Overture quality gates."""

from __future__ import annotations

import copy
import json
import uuid
from collections.abc import AsyncIterator
from pathlib import Path
from typing import Any

import asyncpg
import pytest
from script.seed_osm_places import PlaceRecord, upsert_batch
from script.seed_overture_places import (
    STAGING_SQL,
    classify_category,
    import_batch,
    normalize_place,
)
from shapely import Point, to_wkb

from app.core.config import settings

ROOT = Path(__file__).resolve().parents[3]


def sample_row(**overrides: Any) -> dict[str, Any]:
    row: dict[str, Any] = {
        "id": "overture-test-place",
        "names": {"primary": "Bảo tàng kiểm thử"},
        "taxonomy": {"primary": "history_museum", "hierarchy": ["museum", "history_museum"]},
        "basic_category": "museum",
        "geometry": to_wkb(Point(106.70, 10.77)),
        "confidence": 0.95,
        "operating_status": "open",
        "sources": [{"dataset": "test", "license": "CC0-1.0"}],
        "addresses": [{"country": "VN", "freeform": "10 Đường thử", "locality": "Hồ Chí Minh"}],
    }
    row.update(overrides)
    return row


@pytest.mark.parametrize("confidence", [None, 0.79, float("nan"), float("inf"), 1.1, True])
def test_unreliable_confidence_is_rejected(confidence: float | bool | None) -> None:
    place, reason = normalize_place(sample_row(confidence=confidence), 0.8)
    assert place is None
    assert reason == "low_or_missing_confidence"


@pytest.mark.parametrize("status", ["closed", "temporarily_closed", "permanently_closed"])
def test_closed_places_are_rejected(status: str) -> None:
    assert normalize_place(sample_row(operating_status=status), 0.8)[1] == "closed"


def test_coordinates_and_original_source_are_preserved() -> None:
    row = sample_row(operating_status=None)
    original = copy.deepcopy(row)
    place, reason = normalize_place(row, 0.8)
    assert place is not None and reason == "accepted"
    assert (place.lng, place.lat) == (106.70, 10.77)
    assert place.category == "landmark"
    assert place.properties["sources"] == row["sources"]
    assert place.properties["operating_status"] is None
    assert row == original


@pytest.mark.parametrize(
    ("geometry", "expected"),
    [(Point(10.77, 106.70), "outside_bbox"), (Point(105, 10), "outside_bbox")],
)
def test_out_of_scope_or_swapped_coordinates_are_rejected(geometry: Point, expected: str) -> None:
    assert normalize_place(sample_row(geometry=to_wkb(geometry)), 0.8)[1] == expected


def test_invalid_geometry_and_country_are_rejected() -> None:
    assert normalize_place(sample_row(geometry=b"invalid"), 0.8)[1] == "invalid_geometry"
    assert normalize_place(sample_row(addresses=[{"country": "US"}]), 0.8)[1] == "outside_country"


def test_taxonomy_hierarchy_and_legacy_categories() -> None:
    assert (
        classify_category({"taxonomy": {"primary": "sushi", "hierarchy": ["restaurant"]}})
        == "restaurant"
    )
    assert classify_category({"categories": {"primary": "coffee_shop"}}) == "cafe"
    assert classify_category({"taxonomy": {"primary": "water_park"}}) == "entertainment"
    assert classify_category({
        "taxonomy": ["malformed"],
        "categories": {"primary": {}, "hierarchy": [[], "restaurant", {"bad": "value"}]},
        "basic_category": 123,
    }) == "restaurant"


@pytest.fixture
async def ingestion_db() -> AsyncIterator[asyncpg.Connection]:
    database_url = settings.database_url.replace("postgresql+asyncpg://", "postgresql://", 1)
    try:
        conn = await asyncpg.connect(database_url, timeout=3)
    except (OSError, asyncpg.PostgresError):
        pytest.skip("Local PostGIS is unavailable")
    transaction = conn.transaction()
    await transaction.start()
    try:
        schema = "test_overture_" + uuid.uuid4().hex
        await conn.execute(f'CREATE SCHEMA "{schema}"')
        await conn.execute(f'SET LOCAL search_path TO "{schema}", public')
        ddl = (ROOT / "script/init_db.sql").read_text(encoding="utf-8")
        ddl = ddl.split("-- Persisted multi-stop trip plans")[0]
        await conn.execute(ddl.replace("CREATE TABLE IF NOT EXISTS", "CREATE TABLE"))
        migration = (ROOT / "script/migrate_place_search_tags.sql").read_text(encoding="utf-8")
        await conn.execute(migration.removeprefix("BEGIN;\n").removesuffix("COMMIT;\n"))
        await conn.execute(STAGING_SQL)
        yield conn
    finally:
        await transaction.rollback()
        await conn.close()


async def test_import_retains_native_identity_and_is_idempotent(
    ingestion_db: asyncpg.Connection,
) -> None:
    place, _ = normalize_place(sample_row(), 0.8)
    assert place is not None
    first = await import_batch(ingestion_db, [place], "2026-11-18.0", 50)
    assert first == {"inserted": 1}
    native = await ingestion_db.fetchrow("SELECT * FROM places")
    assert native["data_source"] == "overture"
    assert native["osm_id"] is None and native["osm_type"] is None
    changed, _ = normalize_place(sample_row(names={"primary": "Tên đã cập nhật"}), 0.8)
    assert changed is not None
    second = await import_batch(ingestion_db, [changed], "2026-12-16.0", 50)
    assert second == {"updated": 1}
    assert await ingestion_db.fetchval("SELECT count(*) FROM places") == 1
    assert await ingestion_db.fetchval("SELECT name FROM places") == "Tên đã cập nhật"
    assert await ingestion_db.fetchval("SELECT id FROM places") == native["id"]
    source = await ingestion_db.fetchrow("SELECT * FROM place_sources")
    assert source["source_release"] == "2026-12-16.0"
    assert json.loads(source["properties"])["sources"][0]["license"] == "CC0-1.0"


async def test_matching_osm_is_linked_without_overwriting(ingestion_db: asyncpg.Connection) -> None:
    await ingestion_db.execute(
        "INSERT INTO places (osm_type, osm_id, name, category, location) VALUES "
        "('node', 42, 'Bao tang kiem thu', 'landmark', "
        "ST_SetSRID(ST_MakePoint(106.70, 10.77), 4326)::geography)"
    )
    place, _ = normalize_place(sample_row(), 0.8)
    assert place is not None
    assert await import_batch(ingestion_db, [place], "2026-11-18.0", 50) == {"linked": 1}
    assert await import_batch(ingestion_db, [place], "2026-11-18.0", 50) == {"updated": 1}
    assert await ingestion_db.fetchval("SELECT count(*) FROM places") == 1
    osm = await ingestion_db.fetchrow("SELECT * FROM places")
    assert osm["name"] == "Bao tang kiem thu" and osm["osm_id"] == 42
    assert osm["data_source"] == "osm" and osm["street"] is None


async def test_nearby_different_place_is_not_merged(ingestion_db: asyncpg.Connection) -> None:
    base, _ = normalize_place(sample_row(), 0.8)
    far, _ = normalize_place(sample_row(id="far", geometry=to_wkb(Point(106.71, 10.77))), 0.8)
    other, _ = normalize_place(
        sample_row(id="other", basic_category="cafe", taxonomy={"primary": "cafe"}), 0.8
    )
    assert base is not None and far is not None and other is not None
    assert await import_batch(ingestion_db, [base, far, other], "2026-11-18.0", 50) == {
        "inserted": 3
    }


async def test_duplicate_source_records_share_one_place(ingestion_db: asyncpg.Connection) -> None:
    first, _ = normalize_place(sample_row(), 0.8)
    second, _ = normalize_place(sample_row(id="other-source-record"), 0.8)
    assert first is not None and second is not None
    result = await import_batch(ingestion_db, [first, second, first], "2026-11-18.0", 50)
    assert result == {"inserted": 1, "linked": 1}
    assert await ingestion_db.fetchval("SELECT count(*) FROM places") == 1
    assert await ingestion_db.fetchval("SELECT count(*) FROM place_sources") == 2


async def test_tags_backfill_and_import_refresh_across_sources(
    ingestion_db: asyncpg.Connection,
) -> None:
    place_id = await ingestion_db.fetchval(
        "INSERT INTO places (osm_type, osm_id, name, category, location) "
        "VALUES ('node', 42, 'Bao tang kiem thu', 'landmark', "
        "ST_SetSRID(ST_MakePoint(106.70, 10.77), 4326)::geography) RETURNING id"
    )
    raw = {
        "categories": {
            "primary": "  Café ",
            "alternates": ["MUSEUM", " art-gallery ", 42, {"bad": "value"}],
            "alternate": ["historic site"],
            "hierarchy": "malformed",
        },
        "taxonomy": {"primary": ["invalid"], "hierarchy": [None, False]},
        "basic_category": "Tourist Attraction",
    }
    await ingestion_db.execute(
        "INSERT INTO place_sources "
        "(source, source_id, place_id, source_release, match_method, properties) "
        "VALUES ('legacy', '1', $1, 'test', 'name_distance', $2)",
        place_id,
        json.dumps(raw),
    )
    assert await ingestion_db.fetchval("SELECT refresh_place_search_tags()") == 5
    assert await ingestion_db.fetchval("SELECT refresh_place_search_tags()") == 0
    assert await ingestion_db.fetchval("SELECT revision FROM place_search_tag_revision") == 1

    place, _ = normalize_place(sample_row(), 0.8)
    assert place is not None
    assert await import_batch(ingestion_db, [place], "test", 50) == {"linked": 1}
    assert await ingestion_db.fetchval("SELECT count(*) FROM place_search_tags") == 6

    changed, _ = normalize_place(sample_row(
        taxonomy={"primary": " ART-MUSEUM ", "hierarchy": ["art_gallery"], "alternates": [None]},
        basic_category="art_museum",
    ), 0.8)
    assert changed is not None
    assert await import_batch(ingestion_db, [changed], "test", 50) == {"updated": 1}
    assert await import_batch(ingestion_db, [changed], "test", 50) == {"updated": 1}
    assert await ingestion_db.fetchval("SELECT revision FROM place_search_tag_revision") == 3
    assert await ingestion_db.fetchval(
        "SELECT array_agg(tag ORDER BY tag) FROM place_search_tags WHERE place_id = $1", place_id
    ) == ["art_gallery", "art_museum", "cafe", "historic_site", "museum", "tourist_attraction"]
    assert await ingestion_db.fetchval(
        "SELECT array_agg(ps.source) FROM place_sources ps "
        "CROSS JOIN LATERAL extract_place_search_tags(ps.properties) taxonomy "
        "WHERE taxonomy.tag = 'museum'"
    ) == ["legacy"]
    assert await ingestion_db.fetchval("SELECT DISTINCT place_id FROM place_sources") == place_id
    assert await ingestion_db.fetchval("SELECT count(*) FROM places") == 1
    assert json.loads(await ingestion_db.fetchval(
        "SELECT properties FROM place_sources WHERE source = 'legacy'"
    )) == raw


async def test_ambiguous_osm_matches_are_not_automatically_merged(
    ingestion_db: asyncpg.Connection,
) -> None:
    await ingestion_db.execute(
        "INSERT INTO places (osm_type, osm_id, name, category, location) "
        "SELECT 'node', value, 'Bao tang kiem thu', 'landmark', "
        "ST_SetSRID(ST_MakePoint(106.70, 10.77), 4326)::geography "
        "FROM generate_series(1, 2) value"
    )
    place, _ = normalize_place(sample_row(), 0.8)
    assert place is not None
    assert await import_batch(ingestion_db, [place], "2026-11-18.0", 50) == {"inserted": 1}
    assert await ingestion_db.fetchval("SELECT count(*) FROM places") == 3


async def test_existing_osm_seeder_still_upserts_after_schema_change(
    ingestion_db: asyncpg.Connection,
) -> None:
    record = PlaceRecord(
        osm_type="node",
        osm_id=42,
        name="Bảo tàng kiểm thử",
        category="landmark",
        house_number=None,
        street=None,
        ward=None,
        district=None,
        city="Ho Chi Minh City",
        lat=10.77,
        lng=106.70,
    )
    assert await upsert_batch(ingestion_db, [record]) == 1
    canonical_id = await ingestion_db.fetchval("SELECT id FROM places")
    place, _ = normalize_place(sample_row(), 0.8)
    assert place is not None
    assert await import_batch(ingestion_db, [place], "2026-11-18.0", 50) == {"linked": 1}
    assert await upsert_batch(ingestion_db, [record]) == 1
    assert await ingestion_db.fetchval("SELECT count(*) FROM places") == 1
    assert await ingestion_db.fetchval("SELECT place_id FROM place_sources") == canonical_id

"""Download and import an offline HCMC Overture Places snapshot into PostGIS."""

from __future__ import annotations

import argparse
import asyncio
import hashlib
import io
import json
import math
import re
from collections import Counter
from collections.abc import Iterator
from dataclasses import dataclass
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

import asyncpg
import httpx

try:
    from script.seed_osm_places import (
        HCMC_MAX_LAT,
        HCMC_MAX_LNG,
        HCMC_MIN_LAT,
        HCMC_MIN_LNG,
        get_database_url,
    )
except ModuleNotFoundError:
    from seed_osm_places import (
        HCMC_MAX_LAT,
        HCMC_MAX_LNG,
        HCMC_MIN_LAT,
        HCMC_MIN_LNG,
        get_database_url,
    )

ROOT = Path(__file__).resolve().parents[1]
BBOX = (HCMC_MIN_LNG, HCMC_MIN_LAT, HCMC_MAX_LNG, HCMC_MAX_LAT)
IMPORT_LOCK = 734822031

# Retain detailed taxonomy in place_sources while matching existing search categories.
CATEGORY_MAP = {
    "coffee_shop": "cafe",
    "cafe": "cafe",
    "tea_house": "cafe",
    "bubble_tea_shop": "cafe",
    "bakery": "bakery",
    "restaurant": "restaurant",
    "casual_eatery": "restaurant",
    "fast_food_restaurant": "restaurant",
    "food_court": "restaurant",
    "bar": "bar",
    "pub": "bar",
    "nightclub": "bar",
    "museum": "landmark",
    "art_gallery": "landmark",
    "gallery": "landmark",
    "landmark": "landmark",
    "monument": "landmark",
    "historic_site": "landmark",
    "tourist_attraction": "landmark",
    "viewpoint": "landmark",
    "park": "park",
    "garden": "park",
    "botanical_garden": "park",
    "national_park": "park",
    "nature_reserve": "park",
    "cinema": "entertainment",
    "movie_theater": "entertainment",
    "theater": "entertainment",
    "performing_arts_venue": "entertainment",
    "amusement_park": "entertainment",
    "theme_park": "entertainment",
    "water_park": "entertainment",
    "zoo": "entertainment",
    "aquarium": "entertainment",
    "shopping_mall": "mall",
    "shopping_center": "mall",
    "mall": "mall",
    "supermarket": "supermarket",
    "convenience_store": "convenience",
    "market": "market",
    "bookstore": "bookstore",
    "book_store": "bookstore",
    "hotel": "hotel",
    "hostel": "hotel",
    "motel": "hotel",
    "guest_house": "hotel",
    "gas_station": "gas_station",
    "pharmacy": "pharmacy",
    "hospital": "hospital",
    "clinic": "hospital",
    "bank": "bank",
    "atm": "atm",
    "school": "school",
    "university": "university",
    "college": "university",
    "fitness_center": "gym",
    "gym": "gym",
    "sports_center": "gym",
    "stadium": "landmark",
    "parking": "parking",
    "parking_lot": "parking",
    "place_of_worship": "landmark",
    "religious_site": "landmark",
    "church": "landmark",
    "buddhist_temple": "landmark",
    "temple": "landmark",
}

STAGING_SQL = """
CREATE TEMP TABLE overture_stage (
    source_id TEXT PRIMARY KEY, name TEXT, category TEXT, street TEXT, city TEXT,
    lat DOUBLE PRECISION, lng DOUBLE PRECISION, confidence DOUBLE PRECISION,
    source_release TEXT, properties JSONB
);
CREATE OR REPLACE FUNCTION pg_temp.import_overture_place(
    item pg_temp.overture_stage, radius_meters DOUBLE PRECISION
) RETURNS TEXT LANGUAGE plpgsql AS $$
DECLARE
    canonical_id BIGINT;
    method TEXT;
    matches BIGINT[];
    point GEOGRAPHY := ST_SetSRID(ST_MakePoint(item.lng, item.lat), 4326)::geography;
    outcome TEXT;
BEGIN
    SELECT place_id, match_method INTO canonical_id, method
    FROM place_sources WHERE source = 'overture' AND source_id = item.source_id;

    IF canonical_id IS NOT NULL THEN
        IF method = 'created' THEN
            UPDATE places SET name = item.name, category = item.category,
                street = item.street, city = item.city, location = point
            WHERE id = canonical_id AND data_source = 'overture';
        END IF;
        UPDATE place_sources SET source_release = item.source_release,
            confidence = item.confidence, properties = item.properties, imported_at = NOW()
        WHERE source = 'overture' AND source_id = item.source_id;
        RETURN 'updated';
    END IF;

    SELECT array_agg(candidate.id) INTO matches FROM (
        SELECT id FROM places
        WHERE normalized_name = lower(immutable_unaccent(item.name))
            AND category IS NOT DISTINCT FROM item.category
            AND data_source IN ('osm', 'overture')
            AND ST_DWithin(location, point, radius_meters)
        LIMIT 2
    ) AS candidate;

    IF cardinality(matches) = 1 THEN
        canonical_id := matches[1];
        method := 'name_distance';
        outcome := 'linked';
    ELSE
        INSERT INTO places (data_source, name, category, street, city, location)
        VALUES ('overture', item.name, item.category, item.street, item.city, point)
        RETURNING id INTO canonical_id;
        method := 'created';
        outcome := 'inserted';
    END IF;

    INSERT INTO place_sources (
        source, source_id, place_id, source_release, confidence, match_method, properties
    ) VALUES (
        'overture', item.source_id, canonical_id, item.source_release,
        item.confidence, method, item.properties
    );
    RETURN outcome;
END;
$$;
"""


@dataclass(frozen=True)
class OverturePlace:
    source_id: str
    name: str
    category: str
    street: str | None
    city: str | None
    lat: float
    lng: float
    confidence: float
    properties: dict[str, Any]

    def as_row(self, release: str) -> tuple[Any, ...]:
        return (
            self.source_id,
            self.name,
            self.category,
            self.street,
            self.city,
            self.lat,
            self.lng,
            self.confidence,
            release,
            json.dumps(self.properties, ensure_ascii=False, allow_nan=False),
        )


def clean_text(value: object) -> str | None:
    if not isinstance(value, str):
        return None
    return " ".join(value.split()) or None


def classify_category(properties: dict[str, Any]) -> str:
    taxonomy = properties.get("taxonomy")
    if not isinstance(taxonomy, dict) or not taxonomy:
        taxonomy = properties.get("categories")
    if not isinstance(taxonomy, dict):
        taxonomy = {}
    primary = clean_text(taxonomy.get("primary"))
    basic = clean_text(properties.get("basic_category"))
    raw_hierarchy = taxonomy.get("hierarchy")
    hierarchy = (
        [clean_text(label) for label in raw_hierarchy] if isinstance(raw_hierarchy, list) else []
    )
    for label in [primary, basic, *reversed(hierarchy)]:
        if label in CATEGORY_MAP:
            return CATEGORY_MAP[label]
    if "restaurant" in hierarchy or "food_and_drink" in hierarchy:
        return "restaurant"
    return (basic or primary or "place")[:64]


def normalize_place(
    row: dict[str, Any], min_confidence: float
) -> tuple[OverturePlace | None, str]:
    from shapely import from_wkb

    source_id = clean_text(row.get("id"))
    name = clean_text((row.get("names") or {}).get("primary"))
    if not source_id or not name:
        return None, "missing_identity"
    confidence = row.get("confidence")
    if (
        not isinstance(confidence, (int, float))
        or isinstance(confidence, bool)
        or not math.isfinite(confidence)
        or not min_confidence <= confidence <= 1.0
    ):
        return None, "low_or_missing_confidence"
    status = row.get("operating_status")
    if status in {"permanently_closed", "temporarily_closed", "closed"}:
        return None, "closed"
    geometry = from_wkb(row.get("geometry"), on_invalid="ignore")
    if geometry is None or geometry.is_empty or geometry.geom_type != "Point":
        return None, "invalid_geometry"
    lng, lat = float(geometry.x), float(geometry.y)
    if not (
        math.isfinite(lat)
        and math.isfinite(lng)
        and HCMC_MIN_LAT <= lat <= HCMC_MAX_LAT
        and HCMC_MIN_LNG <= lng <= HCMC_MAX_LNG
    ):
        return None, "outside_bbox"
    addresses = row.get("addresses") or []
    address = next((item for item in addresses if item.get("country") == "VN"), None)
    if addresses and address is None:
        return None, "outside_country"
    address = address or {}
    properties = {key: value for key, value in row.items() if key != "geometry"}
    properties["geometry"] = {"type": "Point", "coordinates": [lng, lat]}
    return OverturePlace(
        source_id=source_id,
        name=name,
        category=classify_category(row),
        street=clean_text(address.get("freeform")),
        city=clean_text(address.get("locality")),
        lat=lat,
        lng=lng,
        confidence=float(confidence),
        properties=properties,
    ), "accepted"


def iter_places(
    path: Path, min_confidence: float, counts: Counter[str]
) -> Iterator[OverturePlace]:
    import pyarrow.parquet as pq

    snapshot = pq.ParquetFile(path)
    required = {"id", "names", "geometry", "confidence", "sources", "operating_status"}
    if not required.issubset(snapshot.schema_arrow.names):
        raise ValueError("Snapshot is missing required Overture Places columns")
    for batch in snapshot.iter_batches(batch_size=2000):
        for row in batch.to_pylist():
            place, reason = normalize_place(row, min_confidence)
            counts[reason] += 1
            counts["read"] += 1
            if place is not None:
                yield place


def download_snapshot(path: Path, release: str) -> int:
    """Use the STAC index to fetch only intersecting place files with bounded requests."""
    import pyarrow.compute as pc
    import pyarrow.dataset as ds
    import pyarrow.parquet as pq
    from pyarrow import fs

    index_url = f"https://stac.overturemaps.org/{release}/collections.parquet"
    with httpx.Client(timeout=60.0, follow_redirects=True) as client:
        response = client.get(index_url)
        response.raise_for_status()
    index = pq.read_table(io.BytesIO(response.content))
    west, south, east, north = BBOX
    matching = index.filter(
        (pc.field("collection") == "place")
        & (pc.field("type") == "Feature")
        & (pc.field("bbox", "xmin") <= east)
        & (pc.field("bbox", "xmax") >= west)
        & (pc.field("bbox", "ymin") <= north)
        & (pc.field("bbox", "ymax") >= south)
    )
    paths = [
        entry["aws"]["alternate"]["s3"]["href"]
        for entry in matching["assets"].to_pylist()
    ]
    prefix = f"s3://overturemaps-us-west-2/release/{release}/theme=places/type=place/"
    if not paths or any(not value.startswith(prefix) for value in paths):
        raise ValueError(
            "STAC returned no matching files or an unexpected asset location"
        )
    dataset = ds.dataset(
        [value.removeprefix("s3://") for value in paths],
        format="parquet",
        filesystem=fs.S3FileSystem(
            anonymous=True,
            region="us-west-2",
            connect_timeout=15,
            request_timeout=90,
        ),
    )
    spatial_filter = (
        (pc.field("bbox", "xmin") >= west)
        & (pc.field("bbox", "xmin") <= east)
        & (pc.field("bbox", "ymin") >= south)
        & (pc.field("bbox", "ymin") <= north)
    )
    path.parent.mkdir(parents=True, exist_ok=True)
    partial = path.with_suffix(path.suffix + ".partial")
    count = 0
    with pq.ParquetWriter(partial, dataset.schema, compression="zstd") as writer:
        for batch in dataset.to_batches(filter=spatial_filter, batch_size=10000):
            if batch.num_rows == 0:
                continue
            writer.write_batch(batch)
            count += batch.num_rows
            print(f"Downloaded {count} place records", flush=True)
    if count == 0:
        raise ValueError("The snapshot is empty; import aborted")
    partial.replace(path)
    return count


async def import_batch(
    conn: asyncpg.Connection,
    places: list[OverturePlace],
    release: str,
    radius: float,
) -> Counter[str]:
    unique = {place.source_id: place for place in places}
    async with conn.transaction():
        await conn.execute("LOCK TABLE place_sources IN SHARE ROW EXCLUSIVE MODE")
        await conn.execute("TRUNCATE overture_stage")
        await conn.copy_records_to_table(
            "overture_stage",
            records=[place.as_row(release) for place in unique.values()],
        )
        results = await conn.fetch(
            "SELECT pg_temp.import_overture_place(s, $1) AS outcome "
            "FROM overture_stage s ORDER BY source_id",
            radius,
        )
        await conn.execute(
            "SELECT refresh_place_search_tags(ARRAY("
            "SELECT DISTINCT ps.place_id FROM overture_stage s "
            "JOIN place_sources ps ON ps.source = 'overture' AND ps.source_id = s.source_id"
            "))"
        )
    return Counter(row["outcome"] for row in results)


async def seed_places(
    path: Path,
    release: str,
    database_url: str,
    *,
    min_confidence: float = 0.8,
    batch_size: int = 500,
    dedup_radius: float = 50.0,
) -> Counter[str]:
    counts: Counter[str] = Counter()
    conn = await asyncpg.connect(database_url, timeout=10, command_timeout=120)
    try:
        locked = await conn.fetchval(
            "SELECT pg_try_advisory_lock($1::bigint)", IMPORT_LOCK
        )
        if not locked:
            raise RuntimeError("Another Overture import is running")
        if not await conn.fetchval("SELECT to_regclass('place_sources') IS NOT NULL"):
            raise RuntimeError(
                "Apply script/migrate_place_sources.sql before importing"
            )
        if not await conn.fetchval(
            "SELECT to_regprocedure('refresh_place_search_tags(bigint[])') IS NOT NULL"
        ):
            raise RuntimeError("Apply script/migrate_place_search_tags.sql before importing")
        await conn.execute(STAGING_SQL)
        batch: list[OverturePlace] = []
        for place in iter_places(path, min_confidence, counts):
            batch.append(place)
            if len(batch) >= batch_size:
                counts.update(await import_batch(conn, batch, release, dedup_radius))
                batch.clear()
                if counts["accepted"] % 10000 == 0:
                    print(json.dumps(dict(counts)), flush=True)
        if batch:
            counts.update(await import_batch(conn, batch, release, dedup_radius))
        if counts["accepted"] == 0:
            raise ValueError("No eligible places were found in the snapshot")
        await conn.execute("ANALYZE places")
        await conn.execute("ANALYZE place_search_tags")
    finally:
        await conn.close()
    return counts


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--release", required=True, help="Pinned Overture release YYYY-MM-DD.N"
    )
    parser.add_argument("--input", type=Path, help="Local Overture GeoParquet snapshot")
    parser.add_argument(
        "--download", action="store_true", help="Download the pinned HCMC snapshot"
    )
    parser.add_argument(
        "--dry-run", action="store_true", help="Validate without connecting to PostGIS"
    )
    parser.add_argument("--min-confidence", type=float, default=0.8)
    parser.add_argument("--batch-size", type=int, default=500)
    parser.add_argument("--dedup-radius", type=float, default=50.0)
    args = parser.parse_args()
    if not re.fullmatch(r"\d{4}-\d{2}-\d{2}\.\d+", args.release):
        parser.error("Invalid release format")
    if not 0 <= args.min_confidence <= 1 or not 0 <= args.dedup_radius <= 100:
        parser.error("Confidence must be in [0, 1] and dedup radius in [0, 100] meters")
    if not 1 <= args.batch_size <= 5000:
        parser.error("Batch size must be in [1, 5000]")
    path = args.input or ROOT / "data" / "overture" / f"hcmc-{args.release}.parquet"
    if args.download:
        if path.exists():
            parser.error("Snapshot already exists; reuse it without --download")
        download_snapshot(path, args.release)
    if not path.is_file():
        parser.error("Snapshot does not exist; provide --input or --download")
    with path.open("rb") as snapshot_file:
        digest = hashlib.file_digest(snapshot_file, "sha256").hexdigest()
    if args.dry_run:
        counts: Counter[str] = Counter()
        for _ in iter_places(path, args.min_confidence, counts):
            pass
    else:
        counts = asyncio.run(
            seed_places(
                path,
                args.release,
                get_database_url(),
                min_confidence=args.min_confidence,
                batch_size=args.batch_size,
                dedup_radius=args.dedup_radius,
            )
        )
    summary = {
        "release": args.release,
        "bbox": BBOX,
        "min_confidence": args.min_confidence,
        "dedup_radius_meters": args.dedup_radius,
        "dry_run": args.dry_run,
        "snapshot_sha256": digest,
        "completed_at": datetime.now(UTC).isoformat(),
        "counts": dict(counts),
    }
    summary_path = path.with_suffix(".dry-run.json" if args.dry_run else ".import.json")
    summary_path.write_text(
        json.dumps(summary, indent=2, ensure_ascii=False), encoding="utf-8"
    )
    print(json.dumps(summary, ensure_ascii=False), flush=True)


if __name__ == "__main__":
    main()

"""Seed Ho Chi Minh City OpenStreetMap POIs and named places into PostgreSQL/PostGIS."""

from __future__ import annotations

import asyncio
import json
import math
import os
import shutil
import subprocess
from collections.abc import Iterator
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import asyncpg

DEFAULT_PBF_PATH = Path(__file__).resolve().parents[1] / "data" / "osm" / "hcmc.osm.pbf"
DEFAULT_OSMIUM_DOCKER_IMAGE = "iboates/osmium:latest"
DEFAULT_BATCH_SIZE = 1000

# Bounding box covering Ho Chi Minh City metropolitan extract to reject malformed geometries.
HCMC_MIN_LAT = 10.20
HCMC_MAX_LAT = 11.25
HCMC_MIN_LNG = 106.20
HCMC_MAX_LNG = 107.10

NAMED_STREET_HIGHWAYS = frozenset(
    {
        "motorway",
        "trunk",
        "primary",
        "secondary",
        "tertiary",
        "residential",
        "unclassified",
        "living_street",
        "pedestrian",
        "service",
        "road",
    }
)

AMENITY_CATEGORY_MAP: dict[str, str] = {
    "cafe": "cafe",
    "coffee_shop": "cafe",
    "fuel": "gas_station",
    "pharmacy": "pharmacy",
    "hospital": "hospital",
    "clinic": "hospital",
    "doctors": "hospital",
    "restaurant": "restaurant",
    "fast_food": "restaurant",
    "food_court": "restaurant",
    "bar": "bar",
    "pub": "bar",
    "bank": "bank",
    "atm": "atm",
    "school": "school",
    "kindergarten": "school",
    "university": "university",
    "college": "university",
    "marketplace": "market",
    "place_of_worship": "landmark",
    "cinema": "entertainment",
    "theatre": "entertainment",
    "arts_centre": "entertainment",
    "parking": "parking",
    "police": "police",
    "post_office": "post_office",
    "bus_station": "transit",
    "library": "landmark",
    "townhall": "landmark",
    "community_centre": "landmark",
}

SHOP_CATEGORY_MAP: dict[str, str] = {
    "coffee": "cafe",
    "tea": "cafe",
    "convenience": "convenience",
    "supermarket": "supermarket",
    "mall": "mall",
    "department_store": "mall",
    "bakery": "bakery",
    "books": "bookstore",
    "chemist": "pharmacy",
}

TOURISM_CATEGORY_MAP: dict[str, str] = {
    "hotel": "hotel",
    "hostel": "hotel",
    "guest_house": "hotel",
    "motel": "hotel",
    "apartment": "hotel",
    "attraction": "landmark",
    "museum": "landmark",
    "monument": "landmark",
    "viewpoint": "landmark",
    "gallery": "landmark",
}

LEISURE_CATEGORY_MAP: dict[str, str] = {
    "park": "park",
    "garden": "park",
    "nature_reserve": "park",
    "fitness_centre": "gym",
    "sports_centre": "gym",
    "stadium": "landmark",
}

UPSERT_PLACES_SQL = """
INSERT INTO places (
    osm_type,
    osm_id,
    name,
    category,
    house_number,
    street,
    ward,
    district,
    city,
    location
)
VALUES (
    $1,
    $2,
    $3,
    $4,
    $5,
    $6,
    $7,
    $8,
    $9,
    ST_SetSRID(ST_MakePoint($10, $11), 4326)::geography
)
ON CONFLICT (osm_type, osm_id) DO UPDATE SET
    name = EXCLUDED.name,
    category = EXCLUDED.category,
    house_number = EXCLUDED.house_number,
    street = EXCLUDED.street,
    ward = EXCLUDED.ward,
    district = EXCLUDED.district,
    city = EXCLUDED.city,
    location = EXCLUDED.location
"""


@dataclass(frozen=True)
class PlaceRecord:
    """Normalized OSM place ready for PostGIS upsert."""

    osm_type: str
    osm_id: int
    name: str
    category: str
    house_number: str | None
    street: str | None
    ward: str | None
    district: str | None
    city: str
    lat: float
    lng: float


def get_database_url() -> str:
    raw = os.getenv(
        "DATABASE_URL",
        "postgresql://stopra:stopra_dev_password@127.0.0.1:15432/stopra",
    )
    return raw.replace("postgresql+asyncpg://", "postgresql://", 1)


def _clean_text(value: Any, max_len: int | None = None) -> str | None:
    if value is None:
        return None
    text = " ".join(str(value).strip().split())
    if not text:
        return None
    if max_len is not None and len(text) > max_len:
        return text[:max_len].strip()
    return text


def _is_valid_hcmc_coord(lat: float, lng: float) -> bool:
    return (
        math.isfinite(lat)
        and math.isfinite(lng)
        and HCMC_MIN_LAT <= lat <= HCMC_MAX_LAT
        and HCMC_MIN_LNG <= lng <= HCMC_MAX_LNG
    )


def _ring_centroid(ring: list[list[float]]) -> tuple[float, float] | None:
    """Compute area-weighted centroid of a GeoJSON polygon ring, returning (lat, lng)."""
    if not ring:
        return None

    area_acc = 0.0
    cx_acc = 0.0
    cy_acc = 0.0
    count = len(ring)

    if count >= 3:
        for idx in range(count - 1):
            x0, y0 = ring[idx][0], ring[idx][1]
            x1, y1 = ring[idx + 1][0], ring[idx + 1][1]
            cross = x0 * y1 - x1 * y0
            area_acc += cross
            cx_acc += (x0 + x1) * cross
            cy_acc += (y0 + y1) * cross

    if abs(area_acc) > 1e-12:
        factor = 1.0 / (3.0 * area_acc)
        lng = cx_acc * factor
        lat = cy_acc * factor
        return lat, lng

    lng = sum(pt[0] for pt in ring) / count
    lat = sum(pt[1] for pt in ring) / count
    return lat, lng


def _ring_bbox_area(ring: list[list[float]]) -> float:
    if not ring:
        return 0.0
    xs = [pt[0] for pt in ring]
    ys = [pt[1] for pt in ring]
    return (max(xs) - min(xs)) * (max(ys) - min(ys))


def _line_midpoint(coords: list[list[float]]) -> tuple[float, float] | None:
    if not coords:
        return None
    if len(coords) == 1:
        return float(coords[0][1]), float(coords[0][0])

    segment_lengths: list[float] = []
    total_len = 0.0
    for idx in range(len(coords) - 1):
        dx = coords[idx + 1][0] - coords[idx][0]
        dy = coords[idx + 1][1] - coords[idx][1]
        seg_len = math.hypot(dx, dy)
        segment_lengths.append(seg_len)
        total_len += seg_len

    if total_len <= 0.0:
        mid = coords[len(coords) // 2]
        return float(mid[1]), float(mid[0])

    half = total_len / 2.0
    traversed = 0.0
    for idx, seg_len in enumerate(segment_lengths):
        if traversed + seg_len >= half and seg_len > 0.0:
            ratio = (half - traversed) / seg_len
            lng = coords[idx][0] + ratio * (coords[idx + 1][0] - coords[idx][0])
            lat = coords[idx][1] + ratio * (coords[idx + 1][1] - coords[idx][1])
            return float(lat), float(lng)
        traversed += seg_len

    mid = coords[len(coords) // 2]
    return float(mid[1]), float(mid[0])


def extract_representative_point(geometry: dict[str, Any] | None) -> tuple[float, float] | None:
    """Return a representative (lat, lng) coordinate for Point, LineString, or Polygon geometries."""
    if not isinstance(geometry, dict):
        return None

    geom_type = geometry.get("type")
    coords = geometry.get("coordinates")
    if not coords:
        return None

    if geom_type == "Point":
        if isinstance(coords, list) and len(coords) >= 2:
            return float(coords[1]), float(coords[0])
        return None

    if geom_type == "LineString":
        return _line_midpoint(coords)

    if geom_type == "MultiLineString":
        longest = max(coords, key=len, default=None)
        return _line_midpoint(longest) if longest else None

    if geom_type == "Polygon":
        return _ring_centroid(coords[0]) if coords else None

    if geom_type == "MultiPolygon":
        outer_rings = [poly[0] for poly in coords if poly and poly[0]]
        if not outer_rings:
            return None
        largest_ring = max(outer_rings, key=_ring_bbox_area)
        return _ring_centroid(largest_ring)

    return None


def classify_osm_category(props: dict[str, Any]) -> str | None:
    """Map raw OSM tags into a canonical Stopra category string."""
    amenity = _clean_text(props.get("amenity"))
    if amenity:
        amenity_key = amenity.lower()
        if amenity_key in AMENITY_CATEGORY_MAP:
            return AMENITY_CATEGORY_MAP[amenity_key]
        return amenity_key[:64]

    healthcare = _clean_text(props.get("healthcare"))
    if healthcare:
        hc_key = healthcare.lower()
        if hc_key in {"hospital", "clinic", "centre", "doctor"}:
            return "hospital"
        if hc_key == "pharmacy":
            return "pharmacy"
        return hc_key[:64]

    shop = _clean_text(props.get("shop"))
    if shop:
        shop_key = shop.lower()
        if shop_key in SHOP_CATEGORY_MAP:
            return SHOP_CATEGORY_MAP[shop_key]
        return f"shop_{shop_key}"[:64]

    tourism = _clean_text(props.get("tourism"))
    if tourism:
        tourism_key = tourism.lower()
        if tourism_key in TOURISM_CATEGORY_MAP:
            return TOURISM_CATEGORY_MAP[tourism_key]
        return tourism_key[:64]

    leisure = _clean_text(props.get("leisure"))
    if leisure:
        leisure_key = leisure.lower()
        if leisure_key in LEISURE_CATEGORY_MAP:
            return LEISURE_CATEGORY_MAP[leisure_key]
        return leisure_key[:64]

    if props.get("historic"):
        return "landmark"

    if props.get("public_transport") or props.get("railway") == "station" or props.get("aeroway"):
        return "transit"

    cuisine = _clean_text(props.get("cuisine"))
    if cuisine and "coffee" in cuisine.lower():
        return "cafe"

    highway = _clean_text(props.get("highway"))
    if highway and highway.lower() in NAMED_STREET_HIGHWAYS:
        return "street"

    if props.get("office"):
        return "office"

    if props.get("building") or props.get("man_made") in {"tower", "bridge"}:
        if props.get("name") or props.get("name:vi") or props.get("name:en"):
            return "landmark"
        if props.get("addr:housenumber") and props.get("addr:street"):
            return "address"

    if props.get("place"):
        return "place"

    if props.get("addr:housenumber") and props.get("addr:street"):
        return "address"

    return None


def feature_to_place_record(feature: dict[str, Any]) -> PlaceRecord | None:
    """Convert a GeoJSON feature emitted by osmium export into a PlaceRecord, or None if ignored."""
    props = feature.get("properties")
    if not isinstance(props, dict):
        return None

    osm_type = _clean_text(props.get("@type"), max_len=16)
    raw_id = props.get("@id")
    if not osm_type or raw_id is None:
        return None

    try:
        osm_id = int(raw_id)
    except (TypeError, ValueError):
        return None

    category = classify_osm_category(props)
    if category is None:
        return None

    house_number = _clean_text(props.get("addr:housenumber"), max_len=64)
    street = _clean_text(props.get("addr:street"))
    ward = _clean_text(
        props.get("addr:subdistrict") or props.get("addr:quarter") or props.get("addr:suburb")
    )
    district = _clean_text(props.get("addr:district") or props.get("addr:city_district"))
    city = _clean_text(props.get("addr:city")) or "Ho Chi Minh City"

    name = (
        _clean_text(props.get("name"))
        or _clean_text(props.get("name:vi"))
        or _clean_text(props.get("name:en"))
        or _clean_text(props.get("official_name"))
    )

    if not name:
        if house_number and street:
            name = f"{house_number} {street}"
        else:
            return None

    if category == "street" and not street:
        street = name

    point = extract_representative_point(feature.get("geometry"))
    if point is None:
        return None
    lat, lng = point
    if not _is_valid_hcmc_coord(lat, lng):
        return None

    return PlaceRecord(
        osm_type=osm_type.lower(),
        osm_id=osm_id,
        name=name,
        category=category,
        house_number=house_number,
        street=street,
        ward=ward,
        district=district,
        city=city,
        lat=lat,
        lng=lng,
    )


def build_osmium_export_command(pbf_path: Path) -> list[str]:
    """Select local osmium CLI when available, otherwise run the osmium Docker image."""
    local_osmium = shutil.which("osmium")
    if local_osmium:
        return [
            local_osmium,
            "export",
            "-f",
            "geojsonseq",
            "-a",
            "type,id",
            "--no-progress",
            str(pbf_path),
        ]

    docker_bin = shutil.which("docker")
    if not docker_bin:
        raise RuntimeError(
            "Neither 'osmium' CLI nor 'docker' is available in PATH to parse OSM PBF files."
        )

    docker_image = os.getenv("OSMIUM_DOCKER_IMAGE", DEFAULT_OSMIUM_DOCKER_IMAGE)
    mount_dir = str(pbf_path.resolve().parent)
    return [
        docker_bin,
        "run",
        "--rm",
        "-v",
        f"{mount_dir}:/data:ro",
        docker_image,
        "export",
        "-f",
        "geojsonseq",
        "-a",
        "type,id",
        "--no-progress",
        f"/data/{pbf_path.name}",
    ]


def iter_osm_places(pbf_path: Path) -> Iterator[PlaceRecord]:
    """Stream GeoJSON features from osmium export and yield normalized HCMC PlaceRecords."""
    command = build_osmium_export_command(pbf_path)
    process = subprocess.Popen(
        command,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
        encoding="utf-8",
        errors="replace",
    )

    assert process.stdout is not None
    assert process.stderr is not None

    # Deduplicate repetitive segments of the same street within a ~2km grid cell.
    street_cells: dict[tuple[str, int, int], list[PlaceRecord]] = {}

    try:
        for raw_line in process.stdout:
            line = raw_line.lstrip("\x1e").strip()
            if not line:
                continue
            try:
                feature = json.loads(line)
            except json.JSONDecodeError:
                continue

            record = feature_to_place_record(feature)
            if record is None:
                continue

            if record.category == "street":
                cell_key = (
                    record.name.lower(),
                    int(record.lat / 0.02),
                    int(record.lng / 0.02),
                )
                street_cells.setdefault(cell_key, []).append(record)
                continue

            yield record
    finally:
        process.stdout.close()
        stderr_output = process.stderr.read().strip()
        process.stderr.close()
        return_code = process.wait()
        if return_code != 0:
            raise RuntimeError(
                f"osmium export failed with exit code {return_code}: {stderr_output}"
            )

    for segments in street_cells.values():
        avg_lat = sum(seg.lat for seg in segments) / len(segments)
        avg_lng = sum(seg.lng for seg in segments) / len(segments)
        # Choose the segment closest to the cell centroid so osm_id stays deterministic.
        representative = min(
            segments,
            key=lambda seg: (
                (seg.lat - avg_lat) ** 2 + (seg.lng - avg_lng) ** 2,
                seg.osm_id,
            ),
        )
        yield PlaceRecord(
            osm_type=representative.osm_type,
            osm_id=representative.osm_id,
            name=representative.name,
            category=representative.category,
            house_number=representative.house_number,
            street=representative.street,
            ward=representative.ward,
            district=representative.district,
            city=representative.city,
            lat=avg_lat,
            lng=avg_lng,
        )


async def upsert_batch(conn: asyncpg.Connection, batch: list[PlaceRecord]) -> int:
    """Upsert a deduplicated batch of PlaceRecords inside a short transaction."""
    deduped: dict[tuple[str, int], PlaceRecord] = {}
    for record in batch:
        deduped[(record.osm_type, record.osm_id)] = record

    rows = [
        (
            rec.osm_type,
            rec.osm_id,
            rec.name,
            rec.category,
            rec.house_number,
            rec.street,
            rec.ward,
            rec.district,
            rec.city,
            rec.lng,
            rec.lat,
        )
        for rec in deduped.values()
    ]
    if not rows:
        return 0

    async with conn.transaction():
        await conn.executemany(UPSERT_PLACES_SQL, rows)
    return len(rows)


async def seed_places(pbf_path: Path, database_url: str, batch_size: int = DEFAULT_BATCH_SIZE) -> int:
    """Parse the HCMC PBF extract and idempotently upsert records into PostgreSQL/PostGIS."""
    conn = await asyncpg.connect(dsn=database_url)
    total_upserted = 0
    batch: list[PlaceRecord] = []

    try:
        for record in iter_osm_places(pbf_path):
            batch.append(record)
            if len(batch) >= batch_size:
                total_upserted += await upsert_batch(conn, batch)
                batch.clear()
                if total_upserted % 10000 == 0:
                    print(f"Seeded {total_upserted} records so far...")

        if batch:
            total_upserted += await upsert_batch(conn, batch)
            batch.clear()

        final_count = await conn.fetchval("SELECT COUNT(*) FROM places")
        print(
            f"Completed OSM seed: upserted {total_upserted} records; "
            f"total rows in places table = {final_count}."
        )
        return int(final_count or 0)
    finally:
        await conn.close()


def main() -> None:
    pbf_path = Path(os.getenv("OSM_PBF_PATH", str(DEFAULT_PBF_PATH)))
    if not pbf_path.exists():
        raise FileNotFoundError(
            f"OSM extract not found at {pbf_path}. Run script/download_hcmc_osm.ps1 first."
        )
    database_url = get_database_url()
    print(f"Seeding Ho Chi Minh City OSM places from {pbf_path}...")
    asyncio.run(seed_places(pbf_path=pbf_path, database_url=database_url))


if __name__ == "__main__":
    main()

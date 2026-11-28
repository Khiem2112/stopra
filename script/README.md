# Database Initialization and Place Seeding Scripts

This folder contains offline initialization and data-ingestion scripts for PostgreSQL/PostGIS in Ho Chi Minh City. Data seeding is a one-time setup step (or periodic refresh job) persisted in the PostgreSQL volume—it is not executed on every application startup:

- `init_db.sql`: Executed automatically by the PostgreSQL container once on initial empty volume boot (or manually via `psql`). Enables `postgis`, `pg_trgm`, and `unaccent`, and creates the `places` and `trips` tables with spatial GiST and trigram GIN indexes.
- `migrate_tourism_and_accounts.sql` adds the tourism, account, and trip history schema. Compose applies it when initializing a new database. See the [migration procedure for existing databases](../docs/TOURISM_OPERATIONS.md).
- `download_hcmc_osm.ps1`: Downloads the Vietnam OSM extract from Geofabrik (or a pre-clipped HCMC extract) into `data/osm/` for offline OSRM preprocessing and PostGIS seeding.
- `seed_osm_places.py`: Parses named POIs, landmarks, and street addresses inside the Ho Chi Minh City bounding box and bulk-upserts them (`ON CONFLICT (osm_type, osm_id) DO UPDATE`) into the `places` table so periodic refreshes stay idempotent.
- `migrate_place_sources.sql`: Extends an existing `places` table to support non-OSM identities and creates `place_sources`. Existing OSM data is preserved. Fresh databases already get this schema from `init_db.sql`.
- `migrate_place_search_tags.sql` creates indexed taxonomy tags, the cache revision, and a house-number index. Compose applies it automatically when initializing a new database.
- `backfill_place_search_tags.sql` rebuilds derived tags from existing source properties and refreshes their statistics. Run it offline after migrating an existing database or editing source rows outside the importer.
- `seed_overture_places.py`: Downloads an explicitly pinned Overture Places GeoParquet snapshot using its STAC file index, validates coordinates/quality, and imports canonical places and source metadata in short database batches. It does not modify the OSRM graph or run during API startup.

The release workflow packages the SQL files at the top of this directory. `repair_local_tunnel.ps1` is a Windows operator helper for the local Cloudflare Tunnel service.

## System QA

Run `qa/test_local_webapp.py` for browser checks and `qa/test_tasks_07_11.py` for backend checks with a disposable database and Redis container. See the [QA commands and prerequisites](../docs/TOURISM_OPERATIONS.md) for each runner.

## Overture Places import

Run from the repository root with the backend virtual environment. Install the optional offline ingestion dependencies; these are not needed in the running API container:

```powershell
& 'app/backend/.venv/Scripts/python.exe' -m pip install -e 'app/backend[ingest]'
```

The script uses `DATABASE_URL` from the process environment, with the same local development default as `seed_osm_places.py` (`127.0.0.1:15432`, database/user `stopra`). It does not load `.env` automatically. Set the environment variable through your normal secret configuration when targeting another database.

For an existing local database, apply the source migration, then install and backfill search tags before deploying the updated API or running the importer. Both migrations and the backfill can be rerun. Back up the `places` table before migrating. The current local import has a backup at `data/backups/places-before-overture-2026-11-27.dump`.

```powershell
docker cp 'script/migrate_place_sources.sql' 'stopra-postgres:/tmp/migrate_place_sources.sql'
docker exec stopra-postgres psql -v ON_ERROR_STOP=1 -U stopra -d stopra -f /tmp/migrate_place_sources.sql
docker cp 'script/migrate_place_search_tags.sql' 'stopra-postgres:/tmp/migrate_place_search_tags.sql'
docker cp 'script/backfill_place_search_tags.sql' 'stopra-postgres:/tmp/backfill_place_search_tags.sql'
docker exec stopra-postgres psql -v ON_ERROR_STOP=1 -U stopra -d stopra -f /tmp/migrate_place_search_tags.sql -f /tmp/backfill_place_search_tags.sql
```

Choose an available release from the [official STAC catalog](https://stac.overturemaps.org/catalog.json). The release used on 2026-11-27 is `2026-11-18.0`. Download and validate it without writing to PostGIS:

```powershell
& 'app/backend/.venv/Scripts/python.exe' script/seed_overture_places.py --release 2026-11-18.0 --download --dry-run
```

This extracts only the HCMC bounding box already used for OSM (`106.20,10.20,107.10,11.25`), not the global Places dataset. S3 requests have connection/read timeouts and STAC HTTP calls have a timeout. A `.partial` file becomes the final snapshot only after download completes. An existing final file is not overwritten. After a failed download, rerun the same command to rebuild its partial file.

Import the validated local snapshot, without downloading it again:

```powershell
& 'app/backend/.venv/Scripts/python.exe' script/seed_overture_places.py --release 2026-11-18.0
```

By default the snapshot is `data/overture/hcmc-<release>.parquet`. You can provide `--input <path>` for another locally extracted GeoParquet file; its true release must match `--release`. Missing required columns abort the import. `--dry-run` can be used on a local snapshot at any time without opening a database connection.

Default filters are existence confidence >= `0.8`, a nonempty name/ID, finite Point coordinates within the bbox, Vietnamese country code when an address is available, and no explicitly closed operating status. Unknown operating status is retained, not treated as confirmed open. This imports all eligible place categories, not only tourism. `--min-confidence`, `--batch-size` (default 500) and `--dedup-radius` (default 50 meters, maximum 100) are configurable. Keep import parameters with the snapshot when comparing runs.

The batch job takes an advisory lock so two Overture imports cannot race. Each source identity is stable on `(source, source_id)`. A new ID links to an existing canonical place only when exactly one normalized-name/category match is within the dedup radius. Linked OSM fields are never overwritten. Raw Overture attributes, including license/source information and coordinates, are retained in `place_sources.properties`. An owner source can update the canonical place it originally created; other linked records only update their source metadata.

On failure, previously completed batches remain committed. Rerun the same snapshot to resume safely. The import adds new source records and updates existing ones. Previously imported records absent from the snapshot or now excluded by quality/closure filters remain present. Each batch refreshes tags for affected places in the same transaction as the source update. The Redis search cache revision changes when the derived tag set changes.

The job writes a `.dry-run.json` or `.import.json` summary beside the snapshot, with release, bbox, filter settings, counts, timestamp and SHA-256. Keep these local artifacts with the downloaded data. A successful import refreshes database statistics for places and search tags. Snapshot files and backups are excluded from Git.

Verify the imported sources and canonical counts:

```sql
SELECT data_source, count(*) FROM places GROUP BY data_source;
SELECT source, source_release, match_method, count(*)
FROM place_sources GROUP BY source, source_release, match_method;
```

Existing direct and nearby-category PostGIS searches query the same `places` table, so imported places participate without an external API call. `PlaceCandidate.source` describes the lookup method (`postgis_direct`, etc.); dataset provenance is in `places.data_source`, native OSM IDs and `place_sources`, not in that API field.

In direct search, `tag_match` marks candidates with a matching taxonomy label. `confidence` measures name or address evidence. A type-only query returns candidates for selection and leaves `best_match` empty.

To trace a normalized search tag to its source records, set `place_id` and `tag` with `psql -v` and run the query below.

```sql
SELECT ps.source, ps.source_id, ps.source_release
FROM place_sources ps
CROSS JOIN LATERAL extract_place_search_tags(ps.properties) taxonomy
WHERE ps.place_id = :place_id AND taxonomy.tag = :'tag';
```

See [place data, source conditions and curation roadmap](../docs/PLACE_DATA.md) and keep [CDLA Permissive 2.0](../docs/licenses/CDLA-Permissive-2.0.txt) with shared CDLA data. Check the actual source licenses in each release before redistributing it, including any required Apache/NOTICE material if Foursquare data is present. Existing OSM attribution/ODbL obligations continue to apply to OSM-derived data.

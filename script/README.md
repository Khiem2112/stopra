# Database Initialization and Place Seeding Scripts

This folder contains offline initialization and OSM ingestion scripts for PostgreSQL/PostGIS in Ho Chi Minh City:

- `init_db.sql`: Enables `postgis`, `pg_trgm`, and `unaccent`, and creates the `places` and `trips` tables with spatial GiST and trigram GIN indexes.
- `download_hcmc_osm.ps1`: Downloads the Ho Chi Minh City OSM extract into `data/osm/`.
- `seed_osm_places.py`: Parses named POIs, landmarks, and street addresses inside the Ho Chi Minh City bounding box and upserts them into PostgreSQL.

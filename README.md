# Stopra

Stopra is an AI-assisted multi-stop route planning application built on OpenStreetMap data for Ho Chi Minh City. Users describe errands or stops in natural language, and Stopra extracts structured waypoints, geocodes locations via PostgreSQL/PostGIS, computes optimal visit order and road geometry via self-hosted OSRM, and degrades gracefully when downstream services are unavailable.

## Tech Stack

- **Backend**: Python 3.12, FastAPI, Pydantic v2, SQLAlchemy (async), GeoAlchemy2
- **Spatial Database & Search**: PostgreSQL + PostGIS + `pg_trgm` + `unaccent`
- **Routing Engine**: Self-hosted OSRM (Ho Chi Minh City OSM extract)
- **Caching & Rate Limiting**: Redis 7
- **Frontend**: React 19, TypeScript, Vite, Tailwind CSS, MapLibre GL JS
- **API Testing**: Bruno (`testing/`)

## Quick Start

1. Copy `.env.example` to `.env`.
2. Download the HCMC OSM extract, compile the OSRM graph, and seed PostGIS (`script/README.md`).
3. Start services:
   ```powershell
   docker compose -f infra/docker/docker-compose.yml up -d --build
   ```

# Stopra

Stopra is an AI-assisted multi-stop route planning application using OpenStreetMap and supplementary Overture Places data for the Ho Chi Minh City area. Users describe errands or delivery stops in natural language, and Stopra extracts structured waypoints, geocodes locations via PostgreSQL/PostGIS, computes optimal visit order and road geometry via self-hosted OSRM, and degrades gracefully when downstream dependencies fail. See [place data and source conditions](./docs/PLACE_DATA.md).

## Tech Stack

- **Backend**: Python 3.12, FastAPI, Pydantic v2, SQLAlchemy (async), GeoAlchemy2
- **Spatial Database & Search**: PostgreSQL + PostGIS + `pg_trgm` + `unaccent` (populated offline from OSM and Overture Places)
- **Routing Engine**: Self-hosted OSRM (compiled offline from the Ho Chi Minh City OSM extract)
- **Caching & Rate Limiting**: Redis 7
- **AI Layer**: Provider-agnostic external LLM APIs (Google Gemini, OpenAI/ChatGPT, Anthropic Claude, OpenRouter, etc.) configured via an ordered provider list with per-provider retry/fallback and strict Pydantic structured output (strictly separated from coordinate and distance computation)
- **Frontend**: React 19, TypeScript, Vite, Tailwind CSS, MapLibre GL JS + OpenFreeMap vector tiles (Mobile-First PWA)
- **API Testing**: Bruno (`testing/`)
- **Infrastructure, Ingress & CI**: Docker Compose (on AWS EC2), Nginx same-origin reverse proxy, Cloudflare HTTPS subdomain (DNS proxy or Cloudflare Tunnel), AWS CloudFormation IaC, and GitHub Actions (`infra/`)

## Repository Layout

See [ARCHITECTURE.md](./ARCHITECTURE.md) for the complete directory breakdown and component boundaries.

Day tourism planning, account history, snapshot sharing and foreground GPS are documented in [Tourism Operations](./docs/TOURISM_OPERATIONS.md) and [GPS Tracking](./docs/GPS_TRACKING.md). Open `/day` for the tourism planner; its catalog requires verified content published through the admin API. See [implementation and verification status](./report/REPORT-TASK-07-12-PROGRESS.md).

## Quick Start (Local Development)

1. Copy environment variables:
   ```powershell
   Copy-Item .env.example .env
   ```
2. Run the one-time offline data preparation steps for Ho Chi Minh City OSM data: download the `.osm.pbf` extract, compile the OSRM graph, and seed PostGIS (see `script/README.md` and `infra/README.md`). These artifacts persist in local/EBS volumes and do not re-run on normal application restarts.
3. Start core services:
   ```powershell
   docker compose -f infra/docker/docker-compose.yml up -d --build
   ```
4. Open the Bruno collection in `testing/` to verify `/api/v1/health`, geocoding, and OSRM endpoints.

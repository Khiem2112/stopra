# Stopra technical architecture

Stopra is a mobile-first route planner for Ho Chi Minh City. It turns Vietnamese text, voice, or map selections into an ordered itinerary and displays the route, distance, and estimated duration. The system separates language interpretation, geospatial lookup, and road routing so each stage has its own validation and failure behavior.

## System overview

```mermaid
flowchart LR
    Browser[React PWA in browser] -->|HTTPS| Edge[Cloudflare Tunnel]
    Browser -->|Basemap tiles| Tiles[OpenFreeMap]
    subgraph Host[Single AWS EC2 host running Docker Compose]
        Edge --> Gateway[Nginx gateway]
        Gateway -->|Web app| Frontend[Active frontend slot]
        Gateway -->|API| Backend[Active FastAPI slot]
        Backend --> DB[PostgreSQL with PostGIS]
        Backend --> Redis[Redis]
        Backend --> Router[OSRM]
        DB --- Disk[Encrypted EBS data volume]
        Router --- Disk
    end
    Backend -->|Text intent| LLM[Configured LLM providers]
    Backend -->|Speech recognition| Voice[ElevenLabs]
```

- **Frontend.** React 19, TypeScript, Vite, and Tailwind power the mobile interface. MapLibre GL JS renders OpenFreeMap tiles, GeoJSON routes, stop markers, and the GPS accuracy overlay. A minimal basemap style is available if the remote style fails to initialize. UI components use hooks and typed API services for search, trip planning, voice capture, and trip history. [Frontend source](./app/frontend/src) · [Map rendering](./app/frontend/src/components/MapCanvas.tsx)
- **Backend.** Python 3.12, FastAPI, and Pydantic v2 define the versioned API. Services orchestrate the workflows, repositories access PostgreSQL through SQLAlchemy and asyncpg, and clients handle OSRM, Redis, and external providers. HTTP routes and typed contracts are discoverable through the generated OpenAPI schema. [Backend source](./app/backend/app) · [Repository layout](./ARCHITECTURE.md)

## How the trip parser turns a prompt into a route

Text and voice transcripts enter the same frontend classifier. Place names and recognized category-near-landmark searches go directly to geocoding. A free-form multi-stop request goes to `POST /api/v1/trips/plan`. The same endpoint accepts explicit stops from search or map selections, which bypass the LLM. [Unified search hook](./app/frontend/src/hooks/useUnifiedSearch.ts) · [Trip API](./app/backend/app/api/v1/router.py)

Consider the Vietnamese prompt “Đi từ Chợ Bến Thành, ghé quán cà phê gần Nhà thờ Đức Bà, rồi kết thúc ở Landmark 81.” In English: “Start at Ben Thanh Market, stop at a café near Notre-Dame Cathedral, then finish at Landmark 81.” The example below shows its structured intent.

```json
{
  "start": {"kind": "direct_query", "query": "Chợ Bến Thành"},
  "stops": [{
    "kind": "category_near_landmark",
    "category": "cafe",
    "landmark_query": "Nhà thờ Đức Bà",
    "radius_meters": 1000
  }],
  "end": {"kind": "direct_query", "query": "Landmark 81"},
  "return_to_start": false
}
```

1. **Extract and validate intent.** FastAPI sends the prompt text to the configured provider. Pydantic validates the returned JSON, enforces the stop count and per-stop fields, and rejects extra fields. The language model supplies place queries, the optional search radius, and trip constraints. The search radius scopes a lookup. Coordinates, leg distances, durations, and geometry come from subsequent application stages. [LLM client](./app/backend/app/clients/llm_client.py) · [Intent schema](./app/backend/app/schemas/prompt_parser.py)
2. **Resolve stops and ask when needed.** PostGIS resolves Chợ Bến Thành and Landmark 81 by name, resolves the cathedral as the reference point, and uses an indexed `ST_DWithin` query to find cafés in the radius. The service ranks nearby matches by distance. A current-location intent uses a GPS fix supplied with the request. If a named stop is missing or ambiguous, the API returns `needs_disambiguation` with the usable matches and unresolved stops so the user can select a candidate, refine the query, or drop a pin before routing. [Geocoding service](./app/backend/app/services/geocoding_service.py) · [Place queries](./app/backend/app/repositories/place_repository.py) · [Trip orchestration](./app/backend/app/services/trip_service.py)
3. **Compute and display the route.** Self-hosted OSRM uses `Route` for fixed-order or ordinary two-stop trips and `Trip` to choose the visit order when optimization is requested. Stopra forwards the start, pinned finish, or round-trip constraints and returns GeoJSON geometry with distance and travel time per leg. When OSRM is unavailable, the planner can return a deterministic Haversine estimate using nearest-neighbor ordering where applicable and an assumed speed of 25 km/h. The UI labels `fallback_haversine` as a straight-line estimate. [Routing service](./app/backend/app/services/routing_service.py)

Follow-up requests such as “Thêm Bảo tàng Chứng tích Chiến tranh sau Nhà thờ Đức Bà” (“Add the War Remnants Museum after Notre-Dame Cathedral”) use the add-stop parser. It extracts one new stop and a placement instruction relative to an existing stop. FastAPI resolves the reference and new location, asks for clarification if needed, and reroutes with the existing stop order preserved. [Add-stop schema](./app/backend/app/schemas/prompt_parser.py) · [Trip orchestration](./app/backend/app/services/trip_service.py)

### Why Claude Haiku 4.5 fits

The project records Claude Haiku as the model for interpreting place intent. The implementation puts Amazon Bedrock first in the provider chain, with Claude Haiku 4.5 as its default model when Bedrock is configured. Extracting a short, typed set of stops and constraints is a bounded language task, so a lightweight model designed for speed and cost efficiency is a reasonable default for an interactive request. PostGIS and OSRM do the spatial work. This rationale is inferred from the implementation and model documentation. A Stopra-specific comparison of Vietnamese extraction accuracy, latency, and cost across models remains undocumented. [Recorded product decision](./docs/PLACE_RECOMMENDATION_FLOW.md) · [Provider configuration](./app/backend/app/core/llm_providers.py) · [Anthropic model introduction](https://www.anthropic.com/news/claude-haiku-4-5) · [Amazon Bedrock model card](https://docs.aws.amazon.com/bedrock/latest/userguide/model-card-anthropic-claude-haiku-4-5.html)

The same parser contract works through the Bedrock Converse or OpenAI-compatible adapters. The chain skips providers with missing credentials, retries transient failures within a shared time budget, and moves to the next provider after a failed attempt sequence or invalid output. Users can continue with explicit stops if the chain is exhausted. [LLM client](./app/backend/app/clients/llm_client.py) · [Runtime settings](./app/backend/app/core/config.py)

Redis caches geocoding and successful OSRM routes with expiration. The geocoding namespace incorporates the taxonomy revision. On Redis failure, ordinary search and trip planning can continue with uncached work, and their request limits are bypassed. Voice and account registration return a temporary error when Redis cannot verify their quotas. [Redis client](./app/backend/app/clients/redis_client.py) · [API routes](./app/backend/app/api/v1/router.py) · [Voice quotas](./app/backend/app/services/voice_service.py) · [Registration quota](./app/backend/app/api/v1/tourism.py)

## Map data and batch processing

- **Why OpenStreetMap.** A regional OSM extract provides the two datasets Stopra needs. Named places, landmarks, and street addresses seed PostGIS, while the road network builds the OSRM graph. Both can be prepared offline from the extract and queried locally at runtime. This gives Stopra control of Vietnamese place matching and route computation within the HCMC service area. [OSM preparation and import](./script/README.md) · [Data sources and attribution](./docs/PLACE_DATA.md)
- **Why Overture Places.** The additional sources expand the searchable POI catalog, especially for discovery by category. The offline importer pins a release, checks point geometry and quality, and links a record to an existing place only when one nearby candidate matches its normalized name and category. It preserves the OSM fields when linking an OSM place and stores the upstream ID, release, and attributes in `place_sources`. Stable source identities and batch transactions support interrupted imports. The OSM road graph stays independent of the place catalog. [Overture import](./script/README.md) · [Coverage and provenance](./docs/PLACE_DATA.md)
- **What tags add to search.** The importer derives indexed, deduplicated `place_search_tags` from source taxonomy and basic category labels. Vietnamese aliases such as `quán sushi` (sushi restaurant) retrieve places tagged `sushi` or `sushi_restaurant` even when their names lack the keyword. Specific tags rank above the broader `restaurant` tag for category searches. In mixed name-and-category searches, tag relevance helps rank candidates while exact name and address matches retain priority. A tag-only match is a candidate to select, and `best_match` requires independent name or address evidence. The cache revision changes when the derived tag set changes. Opening hours, prices, and ratings require their own evidence. [Discovery flow](./docs/PLACE_RECOMMENDATION_FLOW.md) · [Tag extraction and indexing](./script/migrate_place_search_tags.sql) · [Search ranking](./app/backend/app/repositories/place_repository.py) · [Search tests](./app/backend/tests/test_geocoding.py)
- **Road graph.** The OSM extract goes through OSRM extraction with the car profile, partitioning, and customization ahead of deployment. The running service reads the Multi-Level Dijkstra graph from a read-only mount. Production bootstrap uses checksum-verified graph and place-dump artifacts from S3, staged on EBS. The release process restores the place dump on an empty place database and rebuilds its search tags. The import and graph build run as offline jobs. [Graph build](./infra/osrm/prepare_osrm.sh) · [Artifact synchronization](./infra/ec2/stopra-sync-map-data.sh) · [Deployment runbook](./docs/DEPLOYMENT.md)

The documented local Overture import accepted 88,172 of 520,833 source records and linked 1,351 of the accepted records to existing canonical places. That run ended with 178,814 canonical places in PostGIS. [Import record](./docs/PLACE_DATA.md)

## Voice input and on-device readback

Stopra uses ElevenLabs Scribe v2 for Vietnamese speech-to-text. The browser sends the recording through FastAPI and immediately displays the returned transcript and submits it to the same search and routing flow as typed text. The optional text-to-speech (TTS) step reads that transcript back so the user can check what the app heard. [Voice input decision](./docs/VOICE_INPUT.md) · [Voice hook](./app/frontend/src/hooks/useSpeechPrompt.ts)

For this one-line confirmation, using the transcript and the device's speech engine removes the second provider round trip and audio download from the PWA. Readback and route planning proceed independently. The hook checks for an available local Vietnamese voice (`vi` or `vi-VN` with `localService: true`) and reads the transcript at most once. If speech is unavailable or playback fails, the transcript and route results remain usable. The backend retains a separate TTS endpoint for configured ElevenLabs use. [Readback behavior](./docs/VOICE_INPUT.md) · [Voice API](./app/backend/app/api/v1/voice.py)

## Browser location, tourism, and sharing

- **GPS.** Foreground GPS fixes stay in the browser and update the location marker and accuracy overlay. Hiding the page suspends the watch, and stale or low-accuracy fixes get a warning. A user can explicitly supply a separate GPS fix for routing. [GPS lifecycle](./docs/GPS_TRACKING.md)
- **Day itineraries.** The tourism planner reads separately curated, published place metadata from PostGIS. A bounded search proposes alternatives and checks opening windows, exceptions, visit duration, travel time, and known costs against the request. Required stops constrain the search and prices with missing evidence are surfaced as incomplete. The app labels schedules based on fallback routing as estimates. [Tourism planner](./app/backend/app/services/tourism_service.py) · [Tourism operations](./docs/TOURISM_OPERATIONS.md)
- **Accounts and snapshots.** User passwords use salted scrypt. PostgreSQL stores hashes of opaque session tokens, and private trip queries are scoped to the signed-in owner. Session cookies are HttpOnly and SameSite Strict, with Secure on HTTPS. Writes in the account and sharing workflows enforce origin checks. Users save server-calculated itinerary snapshots and can create revocable seven-day links whose field allowlist excludes private start and end points. Admin sessions use a separate signed token, and the admin view can review stored AI parsing traces. [User authentication](./app/backend/app/core/user_auth.py) · [History and sharing API](./app/backend/app/api/v1/tourism.py) · [Public snapshot](./app/backend/app/services/sharing_service.py) · [Admin API](./app/backend/app/api/v1/admin_logs.py)

## Cloud infrastructure and delivery

- **Provisioning.** CloudFormation defines the VPC, public subnet and routing, one Amazon Linux 2023 EC2 host, encrypted EBS, security group, IAM roles, SSM deployment document, and immutable ECR repositories. S3 holds the checksummed host bundle, map bootstrap artifacts, and backups. EC2 bootstrap mounts the data volume and fetches the prepared artifacts. In the default tunnel configuration, the security group allows no inbound connections, administration uses Session Manager, and PostgreSQL, Redis, and OSRM stay on the internal Docker network. [CloudFormation template](./infra/cloudformation/template.yaml) · [Production Compose](./infra/docker/docker-compose.prod.yml)
- **Ingress and credentials.** Cloudflare handles public HTTPS, and the stable Nginx gateway forwards the web app and `/api/` on the same origin to the active slot. The gateway rewrites forwarded client-IP headers and the backend accepts proxy-derived IPs from configured peers. Runtime secrets come from a root-owned `0600` environment file or SSM Parameter Store. GitHub Actions assumes separate OIDC roles for image publishing from `main` and deployment through the `production` environment. [Nginx gateway](./infra/docker/nginx/gateway.conf) · [Proxy trust](./app/backend/app/api/v1/dependencies.py) · [Runtime configuration](./docs/DEPLOYMENT.md)
- **Continuous integration.** GitHub Actions builds the host bundle, runs Ruff and pytest against disposable PostGIS, Redis, and OSRM instances, and checks frontend types and the production build. The backend jobs use a small committed HCMC road and place fixture with a cached OSRM graph. A configured `main` build validates the frontend/backend image pair through Nginx before publishing immutable commit-SHA tags to ECR. Vitest covers frontend behavior in development, and Bruno collections support manual API verification. [GitHub Actions workflow](./.github/workflows/ci.yml) · [CI fixtures](./testing/fixtures/ci/README.md) · [Frontend tests](./app/frontend/package.json) · [Bruno collection](./testing)
- **Blue-green releases.** Optional CD sends a validated current `main` SHA to a fixed SSM Document. The host serializes releases, applies checksummed SQL migrations under a PostgreSQL advisory lock, and starts the candidate slot alongside the active slot. Both pre- and post-cutover checks cover the frontend, dependency health, a known-address lookup, and a real OSRM route. Nginx reload switches traffic after configuration validation. A failed post-cutover check restores the previous routing configuration. The previous slot drains before it stops, and an operator can roll back to the prior application SHA. Applied schema changes persist across application rollback, so migrations must support both slots during cutover. [Release script](./infra/ec2/stopra-deploy.sh) · [Migration runner](./app/backend/app/core/migrations.py)

## Operations and recovery

- **Health and diagnostics.** `/api/v1/live` checks the API process while `/api/v1/health` tests PostgreSQL, Redis, and OSRM and exposes any degraded components. Structured logs correlate requests with `X-Request-ID` and redact shared-link tokens in request paths. `/api/v1/metrics` exposes process-local counters for HTTP outcomes, fallback and unresolved plans, cache hits, LLM failures, and rate limits, as well as per-stage sums, counts, and average timings. These signals can help track fallback frequency, distinguish parsing latency from routing latency, and evaluate caching. [Request middleware](./app/backend/app/main.py) · [Metrics registry](./app/backend/app/core/metrics.py) · [System endpoints](./app/backend/app/api/v1/router.py)
- **Backups and recovery.** A systemd timer uploads a nightly PostgreSQL dump of dynamic data and a SHA-256 checksum to S3. The script supports full dumps on demand. Recovery of a dynamic dump depends on a compatible schema and the canonical place IDs from the corresponding map bootstrap. The runbook describes validating a restore in an isolated PostGIS database before directing traffic to it. Both release slots share the EC2 host and PostgreSQL instance. A host replacement can reuse a surviving EBS data volume, and data-volume loss requires a restore. [Backup script](./infra/ec2/stopra-backup-db.sh) · [Recovery runbook](./docs/DEPLOYMENT.md)

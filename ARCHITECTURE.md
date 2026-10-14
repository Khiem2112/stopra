# Stopra Project Architecture

This document defines the top-level directory layout and responsibility boundaries of the Stopra repository.

## Top-Level Directory Structure

```text
stopra/
├── .agents/                        # Agent rules, coding skills, and review templates
│   ├── rules/
│   │   └── RULE.md                 # Always-applied project safety and hygiene guardrails
│   └── skills/                     # Curated engineering skills for backend, frontend, UX, and QA
│       ├── checklist/
│       ├── code-review/
│       ├── convention/
│       ├── flow-empty-states/
│       ├── flow-errors/
│       ├── functional-review/
│       ├── implement-qa/
│       ├── python-fastapi-gis/
│       ├── react/
│       ├── reuse-first/
│       ├── styling/
│       ├── task-runner/
│       └── typescript/
├── .github/
│   └── workflows/
│       └── ci.yml                  # Automated lint, test, and container build checks
├── app/                            # Core application source code
│   ├── backend/                    # Python FastAPI geospatial and AI backend
│   │   ├── app/
│   │   │   ├── api/                # HTTP route handlers and request/response wiring
│   │   │   ├── clients/            # External clients (OSRM, provider-agnostic LLM HTTP client, Redis)
│   │   │   ├── core/               # Settings, LLM provider list config, logging, metrics, and error handlers
│   │   │   ├── repositories/       # PostGIS & SQLAlchemy queries
│   │   │   ├── schemas/            # Pydantic v2 contracts
│   │   │   ├── services/           # Domain orchestration (geocoding, trip solver, fallback)
│   │   │   └── main.py             # FastAPI application entrypoint
│   │   ├── tests/                  # Pytest unit and integration suites
│   │   ├── Dockerfile
│   │   └── pyproject.toml
│   └── frontend/                   # React + TypeScript + Vite Mobile-First PWA
│       ├── src/
│       │   ├── components/         # Reusable UI primitives and map panels
│       │   ├── hooks/              # Geolocation, speech input, and API query hooks
│       │   ├── lib/                # Pure frontend utilities (cn, formatters)
│       │   ├── services/           # Typed HTTP client calls to FastAPI
│       │   ├── types/              # Shared TypeScript domain types
│       │   ├── App.tsx
│       │   └── main.tsx
│       ├── Dockerfile
│       ├── index.html
│       ├── package.json
│       ├── tsconfig.json
│       └── vite.config.ts
├── docs/                           # Product vision and plain-language business logic
│   ├── README.md
│   ├── PROJECT_VISION.md
│   └── BUSINESS_LOGIC.md
├── infra/                          # Deployment, containers, routing engine prep, and AWS IaC
│   ├── README.md
│   ├── cloudformation/             # AWS CloudFormation template (EC2, EBS, SG, optional IAM Role policies)
│   ├── docker/
│   │   ├── docker-compose.yml      # Full-stack Compose: FastAPI, PostGIS, OSRM, Redis, Nginx/FE, optional cloudflared
│   │   └── nginx/
│   │       └── default.conf        # Same-origin reverse proxy (/ -> PWA, /api/ -> FastAPI) behind Cloudflare HTTPS
│   ├── github-actions/
│   │   └── ci.yml                  # Reference CI pipeline template
│   └── osrm/
│       └── prepare_osrm.sh         # Offline OSRM extract, partition, and customize script
├── report/                         # Defect logs, review findings, and QA audit reports
│   └── README.md
├── research/                       # Technical evaluations and tool comparisons
│   ├── README.md
│   ├── 01-osrm-vs-valhalla-routing.md
│   ├── 02-postgis-pg-trgm-vs-elasticsearch.md
│   ├── 03-maplibre-vs-leaflet.md
│   └── 04-llm-structured-output-for-addresses.md
├── script/                         # Database initialization, data ingestion, and operator scripts
│   ├── README.md
│   ├── init_db.sql                 # PostGIS, pg_trgm, unaccent extensions and base tables
│   ├── download_hcmc_osm.ps1       # Downloads Ho Chi Minh City OSM extract
│   ├── seed_osm_places.py          # Parses OSM POIs and streets into PostgreSQL
│   └── qa/                        # On-demand system checks for agents and developers
├── tasks/                          # Ordered agent implementation backlog
│   ├── README.md
│   ├── TASK-01-local-infra-postgis-osrm-redis.md
│   ├── TASK-02-osm-hcmc-data-seed-and-geocoding.md
│   ├── TASK-03-osrm-routing-and-haversine-fallback.md
│   ├── TASK-04-llm-natural-language-stop-parser.md
│   ├── TASK-05-fastapi-trip-endpoints-and-observability.md
│   └── TASK-06-react-mobile-first-map-pwa.md
├── testing/                        # Bruno (.bru) API collection for geo services and backend
│   ├── bruno.json
│   ├── environments/
│   │   └── local.bru
│   ├── health/
│   ├── geocoding/
│   ├── osrm/
│   └── trips/
├── .env.example
├── .gitignore
├── AGENTS.md
└── README.md
```

## Architectural Boundaries

- **`docs/` vs `tasks/`**: `docs/` explains *what* Stopra does in plain business terms without implementation noise; `tasks/` breaks implementation down into bounded, verifiable work items.
- **`app/backend` Layering**: `api` (HTTP transport) -> `services` (domain orchestration & graceful degradation) -> `repositories` (PostGIS SQL) and `clients` (OSRM, provider-agnostic external LLM APIs, Redis). AI never computes coordinates or distances directly.
- **`script/` vs `infra/`**: `script/` handles one-time or periodic offline database initialization and OSM/Overture Places ingestion into persistent volumes (never re-run on normal app restarts). Canonical places stay in `places`; supplementary identities and raw attributes stay in `place_sources`. See [data sources](./docs/PLACE_DATA.md) and [import commands](./script/README.md). `infra/` manages Docker Compose orchestration on EC2, Nginx same-origin reverse proxy behind a Cloudflare HTTPS subdomain, offline OSRM graph compilation, GitHub Actions CI, and AWS CloudFormation IaC. Stopra intentionally avoids Kubernetes and Terraform overhead for this city-scale deployment.
- **`testing/` vs `app/backend/tests/`**: `testing/` holds interactive `.bru` requests for manual/exploratory testing of OSRM, Nominatim, and Stopra APIs in Bruno; `app/backend/tests/` holds automated `pytest` suites run in CI.
- Run reusable system checks on demand from `script/qa/`. The release workflow packages the SQL files in `script/`, and local browser QA results go to `data/testing/`.
- **`report/`**: Stores structured code review outputs and defect reports discovered during agent verification passes.

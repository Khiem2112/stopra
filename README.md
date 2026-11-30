# Stopra

Stopra is a mobile-first map app for planning driving routes with 2–15 stops in Ho Chi Minh City. Search for places, describe a trip in Vietnamese, or build a list of stops directly on the map. Stopra shows the visit order, road route, distance, and estimated travel time.

**[Try the live demo](https://stopra.learning-pulse.xyz/)**

Explore the [technical architecture](./Technical.md) for the design decisions behind geocoding, AI-assisted planning, AWS infrastructure, and release automation.

## App preview

### Multi-stop routing

<img src="./docs/images/stopra-route.webp" width="360" alt="Stopra mobile map showing a four-stop driving route with numbered stops, distance, and estimated travel time">

OSRM calculated this route locally using Ho Chi Minh City place fixtures selected through the app. The basemap uses OpenFreeMap, OpenMapTiles, and OpenStreetMap data. [Map data and attribution](./docs/PLACE_DATA.md)

### Day planner

<img src="./docs/images/stopra-day-planner.webp" width="360" alt="Stopra day planner on a mobile viewport with controls for start and end points, date, time, group size, and budget">

Open `/day` to plan an outing. The planner uses places whose opening hours have been verified and published. [Tourism operations](./docs/TOURISM_OPERATIONS.md)

## Features

- **Place search and discovery.** Find addresses, landmarks, or categories near a landmark. Resolve ambiguous matches by selecting a candidate or dropping a pin.
- **Route planning and editing.** Type or dictate a Vietnamese trip, or add stops manually and drag to reorder them. Set a start or finish, plan a return trip, and insert stops into an existing route.
- **Location on the map.** Use a one-time GPS fix as your starting point or opt in to foreground tracking with an accuracy indicator. [GPS behavior](./docs/GPS_TRACKING.md)
- **Day itineraries.** Compare plans by interests, cost, or travel time using opening hours, required stops, and a group budget. Save and replan itineraries with an account, share a snapshot through an expiring link, or export stops to Google Maps. [Tourism and sharing](./docs/TOURISM_OPERATIONS.md)
- **Clear degraded-mode feedback.** If OSRM is unavailable, the map labels the straight-line estimate. Manual planning remains available when AI parsing is unavailable. [Routing and recovery](./Technical.md)

## Run locally

Use Docker with Compose, PowerShell, Bash with access to Docker, and Python 3.12. Run these commands from the repository root. The data preparation and import are one-time steps for a new local volume. [Data and seeding guide](./script/README.md)

```powershell
if (-not (Test-Path .env)) { Copy-Item .env.example .env }
./script/download_hcmc_osm.ps1
bash infra/osrm/prepare_osrm.sh

docker compose --env-file .env -f infra/docker/docker-compose.yml up -d --wait postgres
python -m venv app/backend/.venv
& app/backend/.venv/Scripts/python.exe -m pip install -e app/backend
& app/backend/.venv/Scripts/python.exe script/seed_osm_places.py

docker compose --env-file .env -f infra/docker/docker-compose.yml up -d --build
```

Open [the app on localhost:3000](http://localhost:3000) and check [dependency health](http://localhost:3000/api/v1/health). Try searching for `Chợ Bến Thành`, add it to the route, then search for a second stop and calculate the route. You can use manual planning with the default credentials. Set an LLM provider key in `.env` for natural-language trip parsing and an ElevenLabs key for dictation. [Environment template](./.env.example)

## Further reading

- **System design and code layout.** [Technical architecture](./Technical.md) and [repository structure](./ARCHITECTURE.md)
- **Deployment and verification.** [EC2 deployment and recovery runbook](./docs/DEPLOYMENT.md), [GitHub Actions workflow](./.github/workflows/ci.yml), [isolated CI fixtures](./testing/fixtures/ci/README.md), and [Bruno API collection](./testing/bruno.json)
- **Geospatial data.** [OpenStreetMap and Overture data sources, coverage, and attribution](./docs/PLACE_DATA.md) and [offline imports](./script/README.md)
- **Product behavior.** [Documentation index](./docs/README.md), [place search](./docs/PLACE_RECOMMENDATION_FLOW.md), and [Vietnamese voice input](./docs/VOICE_INPUT.md)

# Tourism, account, and sharing operations

Scope is confirmed in `QA-task-07-12.md`. TASK-12 and map-based place assignment are deferred; providers and API keys continue using the existing environment configuration.

## Database migration

Apply `script/migrate_tourism_and_accounts.sql` with the migration account after backing up the database. This additive migration is rerunnable and does not reseed places or rebuild the OSRM graph. `init_db.sql` also includes the schema for new databases. Databases with existing volumes require an explicit migration before starting the updated backend.

PowerShell with local Compose and the default user/database:

```powershell
Get-Content -Raw script/migrate_tourism_and_accounts.sql | docker compose --env-file .env -f infra/docker/docker-compose.yml exec -T postgres psql -v ON_ERROR_STOP=1 -U stopra -d stopra
```

If the operator changed the user/database, use the configured values. Do not publish `docker compose config` output containing resolved environment values. Do not add heavy migrations or ingestion to application startup.

Legacy trips retain `owner_id = NULL`; new accounts do not automatically claim them. `/trips/{id}` now requires a user session and ownership checks. Guests can still plan routes and receive request results, but a UUID is not a public link.

## Tourism content

OSM/Overture records do not automatically become verified tourism content. Do not create fake prices, opening hours, or sample venues in the serving database. When no eligible content exists, `/day` displays an empty state indicating that no approved places are available.

Administrators sign in through `/api/v1/admin/login` using the existing configuration. Search `/api/v1/geocode` for the canonical place ID, then use:

- `GET /api/v1/admin/tourism/{place_id}`: read the draft/published content and revision. Missing metadata returns 404.
- `PUT /api/v1/admin/tourism/{place_id}`: submit `expected_revision` and `metadata`; revision 0 is only for creation. Metadata cannot introduce new coordinates or fake source IDs.
- `POST /api/v1/admin/tourism/{place_id}/publish`: approve the exact revision, confirm HCMC membership, and verify that the opening-hours source is current.
- `POST /api/v1/admin/tourism/{place_id}/suspend`: exclude the place from new itineraries. Saved snapshots remain unchanged.

Read the exact request schema at `/openapi.json`. In `opening_hours`, weekday 0 is Monday and minutes range from 0 to 1440; an opening interval must end after it starts. Split overnight hours by day. `exceptions` use local dates; an empty list means closed. VND price ranges are per person/group (`person`/`group`); free admission requires a sourced price of 0. Data older than 90 days is no longer verified for new plans. Missing/expired prices do not exclude places with valid hours, but make cost information incomplete.

Editing published content changes only the draft. Serving content changes only on publication. Each action is recorded in `tourism_revisions`; batch imports do not write these content tables. Neither the import bbox nor the default `city` field confirms HCMC boundaries. The initial version selects start/end points from the approved POI catalog; proximity to a POI does not establish geographic eligibility.

## Accounts, saving, and sharing

User sessions are separate from admin sessions. Cookies use `HttpOnly`, `SameSite=Strict`, and `Secure` on HTTPS; tokens are stored only as server-side hashes and revoked on logout. There is no failed-login counter or account lockout. The remaining registration limit from option A is 5 requests/IP/hour. Registration asks users to retry when Redis fails; login does not depend on this counter. Email verification and recovery are not included.

Planning results are retained for one hour using a separate capability. Saving history requires a user session and the result capability. The server saves the calculated alternative rather than accepting client-created price/route snapshots. History search matches trip/place names without case or accent sensitivity, filters creation dates in HCMC time, and paginates by descending `(created_at, id)`. Replanning uses a new date/time and treats saved stops as mandatory; users must resolve places that are no longer active. The source snapshot remains unchanged.

Sharing is available only from saved, unarchived trips with at least two POIs remaining after private points are hidden. Owners preview the exact public data before creating a seven-day link. Recipients need no account. Renaming/replanning does not change existing links. Revocation or archival invalidates a link; restoring a trip does not revive old tokens. Tokens are returned only at creation, not by status listings. Nginx disables access logs for shared paths and API requests; backend logs redact sensitive path information. Pages use `no-referrer`, and the API uses `no-store`.

Google Maps URLs need no API key. Export at most three intermediate waypoints per segment and URLs of at most 2,048 characters, with connecting endpoints between segments. Google recalculates routes and travel times. Some Google products may ignore waypoints; the UI also discloses that limitation. See the [official documentation checked on 2026-11-27](https://developers.google.com/maps/documentation/urls/get-started).

Operators periodically delete expired `day_plans` and `user_sessions` outside startup to control storage. Do not delete history or sharing audit records during temporary-data cleanup. Back up account, snapshot, and revision tables together with PostGIS. Never export cookies, capabilities, or secrets into reports.

## Isolated verification

```powershell
& app/backend/.venv/Scripts/python.exe script/qa/test_tasks_07_11.py -q --tb=short --show-capture=no
npm --prefix app/frontend run test
npm --prefix app/frontend run typecheck
npm --prefix app/frontend run build
```

The harness creates a database named `stopra_test_<random>`, copies an existing subset of places/sources read-only for legacy integration tests, checks the migration twice, and starts a separate Redis container on a random port. Synthetic tourism fixtures exist only in the test database. Local OSRM is called read-only; LLM calls are stubbed without paid provider requests. Cleanup removes the test database and Redis container, leaving the local application's cache and data untouched.

Under the user's updated instructions, UI and HTTP QA access only `http://localhost:5173` or the deployed URL. The harness no longer starts backend/frontend HTTP servers on separate ports; legacy `--serve`/`--bruno` options are rejected before resource creation. It runs only pytest through ASGI with isolated database/Redis instances. The `testing/features` collection previously passed 27/27 requests in a test environment; do not run its synthetic-metadata writes against the serving database. Bruno sessions use runtime variables only, without writing environment files.

MapLibre 6 uses a separate worker. `MapCanvas.tsx` configures `setWorkerUrl` through Vite's `?worker&url` import so the worker is bundled and served from the same origin. See the [ESM/Vite guide](https://maplibre.org/maplibre-gl-js/docs/). When upgrading MapLibre, verify worker assets as well; type checking alone does not detect an incorrect worker URL.

## Local web application checks with Playwright

At the user's request, do not use Computer Use. Install backend development dependencies and Chromium once, then use the existing server at `localhost:5173`:

```powershell
& app/backend/.venv/Scripts/python.exe -m playwright install chromium
& app/backend/.venv/Scripts/python.exe script/qa/test_local_webapp.py --help
& app/backend/.venv/Scripts/python.exe script/qa/test_local_webapp.py --recon
& app/backend/.venv/Scripts/python.exe script/qa/test_local_webapp.py
```

The runner opens headless Chromium, waits for `networkidle`, inspects the DOM/screenshots before interaction, and always closes the browser. It does not start another HTTP server. JSON results and screenshots are stored in `data/testing/webapp/`, which is excluded from Git because screenshots may contain data displayed in the browser.

- `live`: reads real APIs to test an empty catalog, search, network recovery, invalid links, and 360/430 px viewports.
- `itinerary`: obtains real landmark coordinates through existing geocoding. Metadata, prices, accounts, and routes are QA-labeled fixtures in the browser request interceptor. All write requests are intercepted and never reach the database. Checks include switching alternatives, saving, previewing, sharing/revoking, opening snapshots, and logging out on desktop/mobile.
- `gps`: stubs Geolocation in a mobile viewport to check a single watcher, accuracy, recentering, stopping, unchanged prompts, and no POST requests. This does not test physical GPS hardware.

Run scenarios separately with `--scenario live`, `--scenario itinerary`, or `--scenario gps`. The local database has the new schema but no published tourism content. Do not insert fake prices/hours to force successful live scheduling. Operators must supply sourced metadata through the admin API before planning with real tourism data.

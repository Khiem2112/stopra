# Decisions for TASK-07 through TASK-12

Created: 2026-11-27.

Status: the user selected the remaining option A rules for TASK-07 through TASK-10, subject to the adjustments below. Q11 is technical design delegated to the agent for research; Q12 is deferred and must not be treated as approved.

## User decisions on 2026-11-27

- Defer map-based place assignment: do not build place-assignment/creation content tools on the map. Reuse existing PostGIS places and manage tourism metadata through the admin API without a place-assignment UI. Preserve the existing trip-point selection flow.
- The user does not require failed-login counting: do not add failure counters, account lockouts, or new login quotas. Preserve existing admin rate limits.
- Defer AI configuration in the UI: postpone TASK-12 without adding new secret storage or administration. Providers and keys continue using the existing environment configuration.
- The user delegated GPS solution research to the agent: research W3C/MDN/Chrome guidance and implement foreground tracking in the existing GPS hook.
- The subsequent response approved the remaining option A rules for TASK-07 through TASK-10. Proposals conflicting with the adjustments above are superseded.
- Check UI/HTTP only at `localhost:5173` or the deployed URL; do not start frontend/backend HTTP servers on separate test ports. Isolated ASGI/database tests continue using the harness without seeding synthetic content into the serving database.
- The user requested another local pass using `webapp-testing`, without Computer Use. Use headless Python Playwright against the existing server at `http://localhost:5173`.

The six tasks, `BUSINESS_LOGIC.md`, `FEATURE_ROADMAP.md`, `PLACE_DATA.md`, and existing admin authentication, provider, trip persistence, and GPS modules were reviewed. At that point, the repository had separate admin sessions but no user accounts; trips had no owner, and place sources had no approved tourism metadata. The import bbox is not the HCMC boundary.

## Response options

- A: use all option A proposals below for the initial release, including the disclosed limits.
- B: use A but introduce separate contributor and reviewer roles in TASK-07; authors cannot approve their own revisions. Other decisions remain as in A.
- C: identify changes by labels Q7 through Q12; remaining items count as approved only when the user explicitly says so.

## Q7: One-day schedules and tourism content

Option A:

- Support cars only with the current OSRM `driving` graph; do not label that graph as motorcycle, walking, or cycling routing.
- Suggest only places confirmed by an administrator to belong to HCMC. Geographic eligibility is an approved content attribute; the import bbox or default `city` field is not boundary evidence. Exclude places in other provinces from tourism itineraries. Ask users to replace selected start/end points outside the supported area before scheduling.
- Existing administrators may create, edit, approve, and suspend publication. Do not add separate contributor/reviewer roles in the initial version. States are draft, published, and inactive. Editing published information creates a new draft; approved content changes only upon publication. Record editor, reviewer, timestamps, and revision sources.
- Budget is the total group amount in VND, covering only listed admissions/activities and meals. Exclude fuel, taxis, parking, accommodation, and shopping. Disclose this scope in the form and results. Multiply per-person prices by group size; charge per-group prices once. Accept only VND, nonnegative price ranges, sources, and verification dates. A zero price still requires verification.
- Budget constrains the upper bound of known costs. If any price is unknown, an itinerary may be returned with incomplete-cost status but must not be claimed to fit the budget. If no itinerary meets the constraints, explain why and how the user can relax budget/time limits; do not relax them automatically.
- Administrators enter visit durations. Opening hours use weekly intervals and date exceptions in Asia/Ho_Chi_Minh. Missing hours, missing durations, or hours data older than 90 days cannot establish a feasible itinerary; pinned places in this condition require verification. Prices older than 90 days count as unknown.
- The complete itinerary must fit within the selected local day, including travel, waiting for opening, and visits. Meals are stops with durations; do not add meals without a venue or sourced price.
- Use deterministic bounded scheduling, reusing PostGIS and OSRM without introducing another solver. Limit to 30 candidates and 8 activity stops, while respecting the existing 15-point limit. Start/end/pinned stops are mandatory; excluded places must not be reintroduced automatically. OSRM fallback includes a warning that travel times are estimates.

Alternatives: B uses the contributor/reviewer process above. C may request other transport modes or an authoritative administrative boundary, but the appropriate data and graph are required before making commitments.

## Q8: Alternative itineraries

Option A:

- Return at most three alternatives: preference-focused, lower-cost, and lower-travel. Ranking is deterministic, with place ID as the final tie-breaker.
- Preserve start, end, pinned stops, date, time, opening-hours rules, and the Q7 budget. Users pin/unpin or exclude stops in the list, then explicitly recalculate.
- Preference ranking counts matches to approved tags; cost ranking uses the cost upper bound only when all prices are known; travel ranking uses travel time. Source confidence is not attractiveness. Missing information prevents definitive cheapest labels or cost comparisons.
- Two alternatives must differ by at least one activity place. Relabeling or reordering the same set is insufficient. If only one itinerary exists, return it with an explanation; if none exists, return an infeasible state.
- Limit the whole request to 15 seconds and 12 OSRM calls, including retries. At the limit, return only completed alternatives with incomplete-search status; never return a half-calculated itinerary. Do not hold a database transaction while calling routing services.

Alternatives: C may count different visit schedules with the same places as distinct alternatives, or change ranking weights/computation time.

## Q9: Accounts and history

Option A:

- Support email/password registration and login/logout. The initial version excludes OAuth, email verification, and email-based password recovery. Disclose the recovery limitation in the UI. Hash passwords using an established library rather than a custom algorithm.
- Keep user sessions separate from admin sessions. Store random tokens as server-side hashes; cookies use `HttpOnly`/`SameSite` and `Secure` on HTTPS. Sessions expire absolutely after 7 days; logout revokes them server-side. Protect writes with same-origin/CSRF checks. Never put tokens in `localStorage` or trip records.
- Limit login by IP and account to 5 failures in 15 minutes, and registration to 5 attempts/IP/hour. Use a shared counter store rather than per-worker memory. If authentication/rate-limit storage fails, reject new logins with a retry message.
- Legacy trips retain NULL ownership and are not automatically claimed by any account. Private history APIs return only the signed-in user's trips. A legacy trip UUID no longer provides public detail access. Guests may plan trips, but saving history requires login and an explicit save action.
- Saved records include a name, planning inputs, and a full result/source/price snapshot. Reopening reads the snapshot; replanning uses current data to create a new result without overwriting or automatically saving the source. Clearly identify invalid places for the user to resolve.
- Match trip/place names without case or Vietnamese-accent sensitivity. Filter creation dates in Asia/Ho_Chi_Minh inclusively. Cursor pagination defaults to 20 records and caps at 50, ordered by descending `created_at`, then descending ID.
- Support renaming and archive/restore, without permanent deletion in the initial release. Archival revokes shared links; restoration does not restore old tokens. Do not present planning history as proof of completed travel.

Alternatives: C may require administrator-provisioned accounts or immediate email verification/recovery; decide the email service before implementing those features.

## Q10: Sharing and Google Maps

Option A:

- A shared link is a fixed snapshot at creation, with an unguessable random token. Anyone with the link can view it without login. It expires after 7 days. Owners can inspect status and revoke it. Re-creation generates a new token rather than restoring a revoked token.
- Do not expose owner/email, raw prompts, free-form inputs, logs, secrets, or GPS data. Omit private origins, route segments, and timestamps that reveal them by default. Show the public preview before creating a link. Publish only allowed POIs and filtered schedule/price/source fields; ask users to revise selections if too few places remain.
- Archival invalidates links. Renaming/replanning never silently updates an old snapshot. Copying into recipient accounts and JSON import/export are excluded from the initial release.
- Google Maps receives verified coordinates in order. Use conservative segment limits compatible with mobile and desktop browsers, with each segment's end repeated as the next segment's start. Verify waypoint and URL-length limits against official documentation during implementation. The initial release exports driving routes only and explains that Google recalculates routes and travel times.
- If Clipboard/Web Share fails or is unavailable, display a selectable link for manual copying. Report success only after the API succeeds.

Alternatives: C may choose live-updating shared trips or require viewer login; these change access and snapshot policies.

## Q11: Foreground GPS

Option A:

- Separate tracking controls from one-shot GPS used for selecting the start. Do not follow the map center automatically by default. Recenter once on explicit action without overriding subsequent pan/zoom.
- Display timestamp/accuracy. Fixes older than 30 seconds are stale; accuracy above 100 m is poor. A marker may remain with a warning, but must not silently become a new starting point.
- Use one watcher, high accuracy only while enabled and the tab is visible, a 10-second timeout, and a 5-second maximum cached age. Hiding the tab stops the watcher and shows paused status; visibility resumes tracking only if still enabled. Permission denial stops tracking and allows explicit retry. Timeouts/signal loss retain the last point with a stale label.
- Disabling/unmounting cancels the watcher and invalidates old callbacks. Do not store trails, send live coordinates to the server, infer arrivals, or automatically replan routes.
- Add Vitest and React Testing Library checks for the React hook and lifecycle. Record real-device HTTPS GPS verification separately; stubs do not verify hardware behavior.

Alternatives: C may request a separate continuous-follow mode or different thresholds, without extending this task to background GPS.

## Q12: AI configuration, secrets, and quotas

Option A:

- Preserve the rule that keys reside in `.env`/host environment variables and are referenced through `api_key_env`. The admin UI explicitly writes/replaces/deletes keys in a separate dotenv file on a persistent volume, readable/writable by the backend and outside the web root/source tree. Never overwrite the project's original `.env`. Host environment variables remain the bootstrap/recovery path; the managed file overrides them only after explicit activation.
- These are plaintext secrets protected by filesystem permissions and volumes; do not claim application-level encryption. Only operators back them up to encrypted storage. Rotation uses atomic writes, update locking, and revisions. Never commit files or expose secrets in logs, traces, or responses. An empty input retains the key; replacing/deleting is a separate action.
- Store provider/model/order/enabled metadata in the database with revisions. Administrators save drafts and activate atomically. Keep the active version serving when a draft is invalid. Each request retains a consistent provider/key snapshot; changes apply to new requests and synchronize across workers through durable revisions.
- Allow only HTTPS endpoints in the operator-configured allowlist for providers with supported adapters. The UI accepts no arbitrary URLs and follows no redirects to other hosts. Check adapter compatibility rather than assuming every API is OpenAI-compatible.
- Limit the whole chain to 15 seconds, 6 HTTP attempts, at most 8 seconds per attempt, and one retry per provider. Connection tests make a small call through the same client/adapter, warn that charges may apply, require explicit action, and allow at most 3 tests/admin/minute.
- Initial quotas count AI parsing requests: defaults are 50/user/day and 1,000/system/day in Asia/Ho_Chi_Minh, configurable by operators. Reserve quota atomically before calling a provider, including requests that later fail. Retries/fallbacks belong to the same request and have a separate attempt counter. Unauthenticated guests use manual planning only when per-user quotas are enabled.
- Persist mandatory quotas in Postgres. Redis is an optimization; its failure must not bypass quotas. If quota cannot be checked/reserved, do not call AI; manual place search and routing remain available. Display request/attempt counts and tokens when providers return them, without describing them as a monetary cap or guaranteed price.
- Keep the Compose/EC2/CloudFormation deployment model, adding only required mounts/configuration. Do not add another gateway or external secret-storage service.

Alternatives for Q12: use a database encrypted with a master key in the host environment or AWS Secrets Manager. These require an explicit user choice and an update to the `.env` rule before implementation; neither is approved by default.

## Conditions for proceeding

After the user responds, record the exact choices and changes, update business rules, and implement TASK-07 through TASK-12 in sequence. Do not mark work complete before passing automated gates and review under `task-runner`. Migrations/tests that write data must use a test database rather than the existing local place database.

## Baseline checks already performed

- `app/backend/.venv/Scripts/python.exe -m ruff check app/backend`: passed.
- From `app/backend`, `.venv/Scripts/python.exe -m pytest tests/test_prompt_parser.py tests/test_routing_fallback.py -q`: 31 tests passed; provider/routing calls were stubbed in this suite.
- `npm --prefix app/frontend run typecheck`: passed.
- `npm --prefix app/frontend run build`: passed, with a bundle-size warning above 500 kB.
- System Python lacked pytest and Ruff; the existing backend virtual environment was used without installing new dependencies.
- The full integration suite, migrations, Bruno, and real-device checks were not run. These results describe the pre-implementation baseline, not acceptance of TASK-07 through TASK-12.

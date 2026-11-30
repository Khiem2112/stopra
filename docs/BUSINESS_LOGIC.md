# Stopra Business Logic

This document describes the core business rules of Stopra in plain language.

## Tourism, accounts and sharing decisions approved on 2026-11-27

The user approved the remaining A decisions in `QA-task-07-12.md` for TASK-07 through TASK-10. Tourism uses driving routes, Asia/Ho_Chi_Minh dates, verified published POIs, and a group VND budget covering listed activities and meals only. Missing/stale prices remain unknown. Missing/stale opening hours cannot establish feasibility. Source verification expires after 90 days. Preserve start, optional end and pinned visits. Alternative schedules must differ in at least one activity; cap the search at three results and disclose incomplete searches.

Tourism metadata belongs to canonical PostGIS place IDs and is versioned separately from imported records. Admin APIs create drafts, publish and suspend content; the map content-assignment/editor workflow is deferred. Do not infer HCMC membership from the import bbox or the default city field. Only admin-confirmed tourism places are eligible. GPS/map starts must be within the checked published HCMC locality; otherwise ask for a verified origin.

Accounts use email/password with separate revocable seven-day sessions. Do not add failed-login counting or lockout. Legacy trips retain NULL ownership and are not assigned to new users or made public by UUID. History is an explicit saved planning snapshot, with accent-insensitive name/place search, local creation-date filtering and stable cursor pagination. Replanning uses current data and does not overwrite a snapshot. Archive revokes sharing; restoring does not restore old tokens. No email verification/password recovery service is included in this version.

Sharing uses a fixed public snapshot for anyone with the unguessable token, expiring in seven days and revocable by its owner. Publish only approved POI visits, schedule, price and source fields; omit private origin, arbitrary private endpoints, prompt, account identity and original route geometry. Display a preview before publishing. Google Maps recalculates its own driving routes; exports preserve order in overlapping chunks of up to three intermediate waypoints and at most 2,048 encoded characters. JSON transfer and copying into recipient accounts are deferred.

GPS tracking is opt-in and foreground-only. Keep one watcher, stop on hide/`pagehide`/unmount, resume only if still opted in, and invalidate obsolete callbacks. The live fix is separate from the one-shot planning coordinate, so movement cannot change a trip or trigger API calls. Show timestamp and accuracy; 30 seconds and 100 metres are UI warning thresholds, not browser guarantees. Explicit recenter never continuously overrides pan/zoom. No GPS trail storage, background guarantee, arrival detection or automatic replanning is included.

TASK-12 is deferred by the user. AI configuration and API keys remain in the current server configuration/environment; no UI or new secret storage is introduced.

## 1. Ways a User Can Create a Trip

A user can create a trip in two ways:

- **Natural-language prompt**: A single text or voice message describing where they start, what stops they want to make, and optionally where they want to finish.
- **Explicit stop list**: Adding or editing stops directly on the map or using the device's current GPS position as the starting point.

## 2. Types of Stops

Every stop in a trip falls into one of three simple categories:

- **Current GPS Location**: The user's live phone/browser coordinates (for example, "Đi từ vị trí hiện tại", meaning "Start from my current location").
- **Direct Place or Address**: A specific street address or named landmark in Ho Chi Minh City (for example, "120 Nguyễn Huệ" or "Landmark 81").
- **Category Near a Landmark**: An open-ended stop such as "quán cà phê gần Nhà thờ Đức Bà" (a café near Notre-Dame Cathedral) or "cây xăng gần Hàng Xanh" (a gas station near Hang Xanh). Stopra locates the landmark first, then picks the highest-matching nearby place of that category within a practical radius (default 1 km) so the user gets a concrete pin they can accept or swap.

## 3. Stop Ordering Rules

- **Minimum and maximum stops**: A valid trip has at least 2 stops and at most 15 stops so optimization stays instantaneous and readable on mobile screens.
- **Pinned Start**: The starting point is always fixed as Stop 1. If the user does not mention a starting point in text, the app prompts them to use their current GPS location or pick a start pin.
- **Optional Pinned End**:
  - If the user specifies a final destination (for example, "cuối cùng về Landmark 81", meaning "finish at Landmark 81", or "quay lại điểm xuất phát", meaning "return to the start"), that destination is locked as the last stop.
  - If the user does not specify which stop comes last, Stopra optimizes all stops after Stop 1 to minimize total travel time.
- **Unresolved Stops**: If an address cannot be matched with reasonable confidence in Ho Chi Minh City, Stopra does not silently invent coordinates. It marks that stop as unresolved and asks the user to clarify or tap on the map before finalizing the route.

## 4. Service Reliability and Degraded Modes

Stopra is designed to stay usable even when parts of the system fail:

- **When OSRM routing is healthy**: Stopra returns real street paths, turn geometry, road distance, and estimated travel duration.
- **When OSRM is unreachable or times out**: Stopra automatically switches to fallback mode, ordering stops by straight-line (Haversine) nearest-neighbor distance and clearly labeling the route on screen as an estimated straight-line fallback so the user is never misled.
- **When the AI parser is unavailable or rate-limited**: Users can still search places directly and add stops manually without losing core routing functionality.

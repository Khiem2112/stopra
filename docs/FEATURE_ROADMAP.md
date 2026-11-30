# Stopra feature roadmap

- Last updated: 2026-11-28.
- Status: requirements and priorities have been confirmed by the user. Overture Places data is now available in PostGIS; the product features below have not yet been implemented.
- Purpose: record the development scope for discussion and planning, distinguishing available data from future features.

## Confirmed decisions

- Support multiple users; history and preference profiles must belong to the correct user.
- Administrators manage shared system models, providers, and API keys.
- Start with Ho Chi Minh City and expand to other areas later.
- Plan tourism within a single day using start time, available duration, interests, and budget.
- Administrators enter or verify reference prices and opening hours, with sources and update dates. Missing prices must be shown as unknown.
- Prioritize tourism and itinerary alternatives that match user preferences.

## Priority order

### Priority 1: Tourism scheduling and cost estimates

- Suggest specific attractions, restaurants, and entertainment venues in HCMC.
- Accept a starting point, start time, available trip duration, interests, budget, and group size.
- Combine travel time, visit duration, opening hours, and meal time into a one-day schedule.
- Allow users to replace places or remove stops and update the itinerary accordingly.
- Show reference cost ranges, whether charged per person or group, sources, and update dates.
- Distinguish known costs from missing prices. Do not treat unknown prices as free or claim that a trip is within budget when data is incomplete.
- Reuse existing place search to select and replace stops.

Prerequisites: a trustworthy place catalog, visit metadata, and tools for administrators to update content. Batch imports of OSM and Overture Places into PostGIS already exist. The next direction is expert place capture and editing on the map, including sources, verification dates, and approval; detailed permissions are undecided and the tools are not implemented. See [place data](./PLACE_DATA.md). Place-content administration for this phase is separate from AI model configuration under priority 6.

### Priority 2: Better itinerary alternatives

- Generate alternatives with different stops or schedules, such as preference-focused, lower-cost, or lower-travel options.
- Let users compare time, reference cost, stops, and the reasons for each suggestion.
- Preserve pinned places and mandatory constraints when generating alternatives.
- Start with explicitly declared preferences and explainable scoring; learning from behavioral history is a later extension.
- Distinguish alternative itineraries from alternative roads between the same stops.

### Priority 3: Trip history and search

- Save and reopen each user's itineraries.
- Search saved trips by trip name, place, or date range; specific filters will be finalized during feature design.
- Allow naming trips and replanning from an earlier trip.
- Save itinerary and reference-price snapshots at creation time; recalculate only when the user explicitly requests replanning.
- Distinguish planning history from actual GPS travel history.

Prerequisites: accounts and ownership checks before offering private history to multiple users. Trip search in this phase means searching saved history, separately from map place search.

### Priority 4: Route sharing

- Share through a Stopra link preserving the itinerary, stops, notes, and reference costs.
- Support opening stops in order in Google Maps; long routes may need multiple segments because of platform limits.
- Consider a versioned JSON format for exporting and importing within Stopra.
- Design viewing permissions, link revocation, and the shared fields; do not make all history or GPS locations public by default.
- Decide separately whether a shared link keeps a snapshot or follows the owner's edits.

### Priority 5: Current-location GPS tracking

- Update the current position on the map when tracking is enabled and the app is visible.
- Support enabling, disabling, and recentering on the current position.
- Show permission loss, signal loss, or stale-location status so users understand reliability.
- Decide separately whether to store trails, detect arrival, or recalculate after route deviation.
- Tracking while the screen is locked or the app is in the background is a separate scope requiring evaluation of PWA limitations and native-app needs.

### Priority 6: Model and API-key configuration

- Only administrators can manage providers, default models, fallback options, and shared API keys.
- Support connection testing and configuration status.
- Add usage limits to manage costs when multiple users share a provider account.
- Never return full API keys to the UI after saving or write them to logs.
- Decide secret storage and configuration-activation behavior during technical design.

Earlier phases continue using the existing server-side AI configuration. Placing AI configuration last does not postpone the tourism-content tools under priority 1.

## Android after the MVP

Release Stopra on Google Play with a React Native app shell handling GPS, the microphone, and device permissions. The existing React frontend receives shell data through React hooks and reuses the route-suggestion flow. [Android integration direction](./VOICE_INPUT.md#android-release-direction-for-google-play)

## OSM data and place recommendations

OSM can contain specific restaurants, cafés, and entertainment venues, including names, locations, and contributor-supplied attributes. Examples:

- `amenity=restaurant`, `amenity=cafe`, and `amenity=fast_food` for food venues.
- `amenity=cinema` and `amenity=theatre` for some entertainment activities.
- `tourism=museum` and `tourism=attraction` for visitor attractions.
- `leisure=park` and other `leisure` values for recreation and sports venues.

A place existing in OSM does not mean every map style automatically displays its name or marker. Distinguish raw OSM data, data imported into Stopra, and the map display layer.

In the current repository, `script/seed_osm_places.py` imports food and entertainment categories into `places`. Some categories are grouped: `fast_food` and `food_court` become `restaurant`; `museum`, `gallery`, and `attraction` become `landmark`. The schema does not yet store attributes such as cuisine, opening hours, or reference prices.

Evaluate coverage, freshness, detail, and preference-ranking capability. A place missing from the current map is insufficient evidence that OSM lacks it. To identify the cause, check the raw data, imported data, queries, and display layer in sequence.

Current place sources are OSM and Overture Places, consolidated in PostGIS for storage and lookup. Overture records are filtered and linked to canonical places while retaining source IDs and metadata. Detailed tourism content still needs expert verification. Do not bulk-collect Google Maps into a private database under the standard terms checked on 2026-11-27; see [data sources and Google Maps details](./PLACE_DATA.md). Options such as OR-Tools, a separate search engine, or other commercial POI services remain technical proposals rather than confirmed decisions.

## Continuing constraints

- LLMs handle only language and intent. Coordinates come from GPS, user-selected pins, or verified place data.
- OSRM computes travel distance and duration; Haversine is a fallback clearly labeled as an estimate.
- Select the transport mode explicitly before making route-quality commitments. Changing a UI label does not turn the current `driving` graph into a walking or cycling graph.
- Keep deployment lean with Docker Compose, EC2, CloudFormation, and Cloudflare/Nginx.
- OSM/Overture seeding and OSRM preprocessing remain offline batch jobs.

## References

- [OSM: restaurants](https://wiki.openstreetmap.org/wiki/Tag:amenity%3Drestaurant).
- [OSM: tourism places](https://wiki.openstreetmap.org/wiki/Key:tourism).
- [OSM: recreation and sports](https://wiki.openstreetmap.org/wiki/Key:leisure).
- [OSM: opening hours](https://wiki.openstreetmap.org/wiki/Key:opening_hours).
- [Google Maps URLs and intermediate-waypoint limits](https://developers.google.com/maps/documentation/urls/get-started).
- [W3C: Geolocation](https://www.w3.org/TR/geolocation/).

Recheck technical choices and external-service limits at design or implementation time.

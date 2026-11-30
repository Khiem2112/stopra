# Stopra place data

Last updated: 2026-11-27.

## Data sources and storage

Stopra consolidates places from OpenStreetMap and Overture Maps Places in PostgreSQL/PostGIS for search and routing. PostGIS is Stopra's storage and spatial-processing system, not a place-data provider. Importing Overture does not change public OSM data or require changing the displayed MapLibre basemap.

- OSM supplies places, addresses, roads, and geographic features. The OSM road extract remains a separate input for OSRM graph preparation.
- Overture Places supplements the catalog with places from multiple providers. This layer is independent of the OSM place dataset and can describe the same real-world places. It adds no roads to the OSRM graph. See the [Places Guide](https://docs.overturemaps.org/guides/places/).
- GeoNames has not been imported, and Google Maps data has not been collected.

The application continues querying `places` through PostGIS. Supplementary source data is stored in `place_sources`, including source ID, release, existence-confidence score, original attributes, matching method, and import time. Never assign fake OSM IDs to Overture places.

Because a larger catalog increases incidental word matches, the default automatic geocoding-selection threshold increased from `0.35` to `0.50`. Weaker candidates that still meet the display threshold remain available for user review and do not automatically become stops. The geocoding cache uses namespace `v2` to avoid reusing older automatic-selection decisions. Query-match confidence is separate from Overture's existence confidence.

## Current Overture import scope

- Release: `2026-11-18.0`, verified against the [official STAC catalog](https://stac.overturemaps.org/catalog.json).
- Extraction area: bbox `[106.20, 10.20, 107.10, 11.25]`, ordered west, south, east, north, matching the existing OSM script. This rectangular service area can include neighboring provinces and is not the HCMC administrative boundary.
- Import only named places with a source ID, valid Point coordinates, and confidence between `0.8` and `1`. When an address exists, its country code must be `VN`.
- Skip records explicitly marked temporarily or permanently closed. Retain unknown operating status without treating it as verified open.
- Import all eligible categories, including dining, shopping, entertainment, attractions, and others. This is not an expert-curated tourism catalog.
- Preserve taxonomy, alternative names, websites, contact details, addresses, and original source/license information in `place_sources` JSON. Some categories map to existing place categories for immediate search use; detailed taxonomy remains preserved.

Local PostGIS import results on 2026-11-27:

- Read 520,833 records; accepted 88,172, skipped 432,656 with low/missing confidence and 5 closed records.
- Created 86,821 new canonical places. Linked 1,351 source records to existing places: 1,078 to OSM and 273 to Overture places imported earlier in the same run.
- `places` contained 178,814 places in total; the content of 91,993 OSM records remained unchanged, verified by before/after checksums.
- New Overture places included 13,303 `restaurant`, 11,010 `cafe`, 1,650 `landmark`, 710 `entertainment`, 228 `mall`, and 143 `park` records, among other categories. These classifications do not confirm that every place is suitable for tourism.

A small-area STAC download was tested, followed by a repeat import of 3,995 eligible records from that area: only source records were updated; no places were added or newly linked. The migration also reran successfully. Existing repository searches by name and proximity found the new Overture places. 14 old local geocoding cache entries were deleted so subsequent queries would use fresh data. The full import report is at `data/overture/hcmc-2026-11-18.0.import.json`; the snapshot SHA-256 is `d42cd029aaf0bec407ad6c91cb077bf2fdd86042adda25f17433dae52ed7236a`.

Overture confidence measures whether a place exists, not its rating, appeal, ticket-price accuracy, or guaranteed coordinate/entrance accuracy. Prices, opening hours, visit durations, and preference suitability still need verified data. Missing prices do not imply free admission.

## Linking and updating records

Overture IDs remain stable so reruns do not create another place for the same record. A new record links automatically only when exactly one place matches its lowercased, accent-normalized name and category within 50 meters. The match can be an OSM or Overture place. Multiple candidates or merely similar names remain separate to avoid incorrect merges.

When linking to OSM, the script records the Overture source and preserves OSM fields. Only an Overture source record that created a canonical place may update that place's name, category, address, and coordinates on reimport. Internal place IDs remain stable.

Current matching can miss renamed places, language differences, category differences, or widely separated markers within one attraction. Nearby branches with the same name also need review. No manual review, split, or merge tool exists yet.

Imports currently add or update by ID. They do not automatically delete or hide older places that disappear or fail filters in later snapshots. Before automating refreshes, add reconciliation for closures, missing records, changed IDs, and protection of expert edits. No recurring schedule is configured for the current import.

See the [operations guide](../script/README.md) for migrations, snapshot downloads, validation, and imports. These run as offline batch jobs, never at FastAPI startup. Snapshots and import reports live in `data/overture/` and are not committed to Git.

## Future direction: expert place capture on the map

This should be prioritized for tourism: open data supplies coverage, while experts add the content needed for scheduling. This is a recorded direction only; the UI/API and business permissions are not implemented or finalized.

- Experts select a map point or use survey GPS, searching for an existing place before creating one.
- Enter names, activity types, descriptions, opening hours, reference prices, pricing units, visit durations, and suitable audiences.
- Record sources, verification dates, contributors, and edit history, with draft/pending/approved/inactive states.
- Use survey data, venue-provided information, or sources allowing reuse. Manual entry does not permit copying Google Maps content into the internal dataset.
- Separate expert-verified content from imported data so refreshes do not overwrite it; link it to a canonical place and preserve the source of each fact.
- Finalize expert/reviewer/admin permissions and publication rules before implementation. LLMs must not invent coordinates, ticket prices, or travel times.

## Google Maps: recorded terms-of-use findings

Official documentation was checked on 2026-11-27. Under the standard terms, do not scrape or bulk-copy names, addresses, reviews, or places from Google Maps/Places into Stopra's private database. Paying for the API does not itself grant permission to build such a dataset. See [section 3.2.3](https://cloud.google.com/maps-platform/terms).

The Places API allows storage of Place IDs; coordinates have a caching exception of up to 30 days where applicable. These exceptions do not permit permanent import of all content. Displaying Places results on a map is subject to the Google Map requirement; content shown separately needs the appropriate attribution. See [Places API policies](https://developers.google.com/maps/documentation/places/web-service/policies).

Therefore, this phase does not consolidate Google data into PostGIS. If ratings, photos, or reviews are needed later, evaluate on-demand API integration and its separate display/storage conditions, or obtain a specific agreement from Google. Recheck the terms during design.

## Licensing and attribution

- OSM uses ODbL and requires attribution. Combining, publicly using, or distributing derived databases must comply with the relevant obligations. Keeping source tables separate does not itself remove ODbL obligations. See [OSM copyright](https://www.openstreetmap.org/copyright).
- Overture Places licenses vary by source. Preserve `sources[].license` and original metadata; consult [Overture attribution](https://docs.overturemaps.org/attribution/). The imported snapshot contains CDLA-Permissive-2.0 and CC0-1.0 sources. Include [CDLA Permissive 2.0](./licenses/CDLA-Permissive-2.0.txt) with data shared under that license.
- Other releases may contain Foursquare data under Apache 2.0 or new providers. Check each release's license list before import/distribution, including required license/NOTICE files and attribution. Do not assume one license covers all Overture data.

Stopra filters by area, confidence, and operating status; maps categories; links duplicates; and converts records to its internal schema. These are modifications to the original Overture data. Coordinates always come from source data or verified pins/GPS. OSRM still computes road distance and duration, with Haversine as a labeled fallback.

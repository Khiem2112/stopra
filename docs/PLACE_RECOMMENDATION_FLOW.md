# Place recommendation flow

**Decision confirmed on 2026-11-27 — Option 3.** A Claude Haiku model interprets the user's needs. Stopra selects places from its existing dataset and records unmet needs for later enrichment.

## When a user asks

1. **Understand the request.** Users may ask broadly, such as “Find somewhere interesting to visit,” or request several activities, such as “Enjoy a lakeside view, then eat nearby.” Haiku identifies the activities, preferences, and stated constraints. In the second example, the restaurant needs to be near the lakeside location.
2. **Search and rank.** Stopra searches its place catalog. Relevance depends on the desired experience, available place-quality information, cost, and travel time, subject to available data.
3. **Return results.** When suitable places exist, Stopra displays suggestions and the reasons for choosing them. Unverified information, such as prices or opening hours, is clearly identified. If no suitable result exists, Stopra says so immediately and records a summary of the unmet need, retaining only the criteria needed for data enrichment.

## Enrich data later

Periodically, Stopra reviews unmet needs, finds missing places or information from suitable sources, and adds them to a review queue. After verification and approval, the data becomes part of the place catalog for future requests.

## Search by name and tags in PostGIS

The initial implementation uses taxonomy in `place_sources.properties` to attach classification tags to canonical places. Stopra can find a restaurant tagged `sushi` even when its name does not contain that word. Results are ranked by name and tag relevance. For specific-place queries, exact name or address matches take priority. Classification tags describe only the type of place. Prices, opening hours, ratings, and specific experiences require separate data with verifiable sources. [TASK-13](../tasks/TASK-13-place-taxonomy-tags-and-search-ranking.md)

-- Run offline after applying migrate_place_search_tags.sql.
SELECT refresh_place_search_tags() AS changed_tags;
ANALYZE place_search_tags;

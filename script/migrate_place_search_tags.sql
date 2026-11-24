BEGIN;
SET LOCAL lock_timeout = '10s';

CREATE TABLE IF NOT EXISTS place_search_tags (
    place_id BIGINT NOT NULL REFERENCES places(id) ON DELETE CASCADE,
    tag TEXT NOT NULL,
    PRIMARY KEY (place_id, tag)
);

CREATE INDEX IF NOT EXISTS idx_place_search_tags_tag
    ON place_search_tags (tag, place_id);

CREATE INDEX IF NOT EXISTS idx_places_search_house_number
    ON places (lower(trim(house_number))) WHERE house_number IS NOT NULL AND street IS NOT NULL;

CREATE TABLE IF NOT EXISTS place_search_tag_revision (
    singleton BOOLEAN PRIMARY KEY DEFAULT TRUE CHECK (singleton),
    revision BIGINT NOT NULL DEFAULT 0
);

INSERT INTO place_search_tag_revision DEFAULT VALUES ON CONFLICT DO NOTHING;

-- Apply identical normalization to current and legacy source properties.
CREATE OR REPLACE FUNCTION extract_place_search_tags(properties JSONB)
RETURNS TABLE (tag TEXT)
LANGUAGE sql IMMUTABLE PARALLEL SAFE STRICT
AS $$
    WITH labels AS (
        SELECT properties->'basic_category' AS label
        UNION ALL
        SELECT value.label
        FROM (VALUES (properties->'taxonomy'), (properties->'categories')) AS taxonomy(data)
        CROSS JOIN LATERAL (
            SELECT taxonomy.data->'primary' AS label
            UNION ALL
            SELECT element
            FROM (VALUES
                (taxonomy.data->'hierarchy'),
                (taxonomy.data->'alternates'),
                (taxonomy.data->'alternate')
            ) AS lists(data)
            CROSS JOIN LATERAL jsonb_array_elements(
                CASE WHEN jsonb_typeof(lists.data) = 'array' THEN lists.data ELSE '[]'::jsonb END
            ) AS elements(element)
        ) AS value
    ),
    normalized AS (
        SELECT trim(BOTH '_' FROM regexp_replace(
            lower(immutable_unaccent(label #>> '{}')), '[^a-z0-9]+', '_', 'g'
        )) AS tag
        FROM labels
        WHERE jsonb_typeof(label) = 'string'
    )
    SELECT DISTINCT tag FROM normalized WHERE length(tag) BETWEEN 1 AND 128;
$$;

CREATE OR REPLACE FUNCTION refresh_place_search_tags(target_ids BIGINT[] DEFAULT NULL)
RETURNS BIGINT
LANGUAGE plpgsql
AS $$
DECLARE
    changed BIGINT;
BEGIN
    -- The importer acquires the same lock before changing source rows in each batch.
    LOCK TABLE place_sources IN SHARE ROW EXCLUSIVE MODE;

    WITH desired AS MATERIALIZED (
        SELECT DISTINCT ps.place_id, taxonomy.tag
        FROM place_sources ps
        CROSS JOIN LATERAL extract_place_search_tags(ps.properties) AS taxonomy
        WHERE target_ids IS NULL OR ps.place_id = ANY(target_ids)
    ),
    removed AS (
        DELETE FROM place_search_tags stored
        WHERE (target_ids IS NULL OR stored.place_id = ANY(target_ids))
            AND NOT EXISTS (
                SELECT 1 FROM desired
                WHERE desired.place_id = stored.place_id AND desired.tag = stored.tag
            )
        RETURNING 1
    ),
    added AS (
        INSERT INTO place_search_tags (place_id, tag)
        SELECT desired.place_id, desired.tag FROM desired
        WHERE NOT EXISTS (
            SELECT 1 FROM place_search_tags stored
            WHERE stored.place_id = desired.place_id AND stored.tag = desired.tag
        )
        RETURNING 1
    )
    SELECT (SELECT count(*) FROM added) + (SELECT count(*) FROM removed) INTO changed;

    IF changed > 0 THEN
        UPDATE place_search_tag_revision SET revision = revision + 1 WHERE singleton;
    END IF;
    RETURN changed;
END;
$$;

COMMIT;

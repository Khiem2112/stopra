-- Apply offline to existing databases; no OSM rows or identities are rewritten.
BEGIN;
SET LOCAL lock_timeout = '10s';
ALTER TABLE places ALTER COLUMN osm_type DROP NOT NULL;
ALTER TABLE places ALTER COLUMN osm_id DROP NOT NULL;
ALTER TABLE places ADD COLUMN IF NOT EXISTS data_source VARCHAR(32) NOT NULL DEFAULT 'osm';

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conrelid = 'places'::regclass AND conname = 'places_source_identity_check'
    ) THEN
        ALTER TABLE places ADD CONSTRAINT places_source_identity_check CHECK (
            (data_source = 'osm' AND osm_type IS NOT NULL AND osm_id IS NOT NULL)
            OR (data_source <> 'osm' AND osm_type IS NULL AND osm_id IS NULL)
        );
    END IF;
END;
$$;

CREATE TABLE IF NOT EXISTS place_sources (
    source VARCHAR(32) NOT NULL,
    source_id TEXT NOT NULL,
    place_id BIGINT NOT NULL REFERENCES places(id) ON DELETE RESTRICT,
    source_release TEXT NOT NULL,
    confidence DOUBLE PRECISION CHECK (confidence BETWEEN 0 AND 1),
    match_method VARCHAR(32) NOT NULL CHECK (match_method IN ('created', 'name_distance')),
    properties JSONB NOT NULL,
    imported_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (source, source_id)
);
CREATE INDEX IF NOT EXISTS idx_place_sources_place_id ON place_sources (place_id);
CREATE UNIQUE INDEX IF NOT EXISTS idx_place_sources_owner
    ON place_sources (place_id) WHERE match_method = 'created';
COMMIT;

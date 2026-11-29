-- Enable spatial, fuzzy trigram, and diacritic-stripping extensions
CREATE EXTENSION IF NOT EXISTS postgis;
CREATE EXTENSION IF NOT EXISTS pg_trgm;
CREATE EXTENSION IF NOT EXISTS unaccent;

-- Immutable wrapper around unaccent so expression indexes can be built safely
CREATE OR REPLACE FUNCTION immutable_unaccent(text)
RETURNS text
LANGUAGE sql
IMMUTABLE PARALLEL SAFE STRICT
AS $$
  SELECT public.unaccent('public.unaccent', $1);
$$;

-- Canonical places from OSM and supplementary sources in the HCMC extract
CREATE TABLE IF NOT EXISTS places (
    id BIGSERIAL PRIMARY KEY,
    osm_type VARCHAR(16),
    osm_id BIGINT,
    data_source VARCHAR(32) NOT NULL DEFAULT 'osm',
    name TEXT NOT NULL,
    normalized_name TEXT GENERATED ALWAYS AS (lower(immutable_unaccent(name))) STORED,
    category VARCHAR(64),
    house_number VARCHAR(64),
    street TEXT,
    ward TEXT,
    district TEXT,
    city TEXT DEFAULT 'Ho Chi Minh City',
    location GEOGRAPHY(Point, 4326) NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (osm_type, osm_id),
    CONSTRAINT places_source_identity_check CHECK (
        (data_source = 'osm' AND osm_type IS NOT NULL AND osm_id IS NOT NULL)
        OR (data_source <> 'osm' AND osm_type IS NULL AND osm_id IS NULL)
    )
);

CREATE INDEX IF NOT EXISTS idx_places_location_gist
    ON places USING GIST (location);

CREATE INDEX IF NOT EXISTS idx_places_normalized_name_trgm
    ON places USING GIN (normalized_name gin_trgm_ops);

CREATE INDEX IF NOT EXISTS idx_places_category
    ON places (category);

-- Preserve external identities and raw attributes even when linked to an existing OSM place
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

-- Derived taxonomy and geocoding indexes are installed by migrate_place_search_tags.sql.

-- Persisted multi-stop trip plans and execution telemetry
CREATE TABLE IF NOT EXISTS trips (
    id UUID PRIMARY KEY,
    raw_prompt TEXT,
    routing_mode VARCHAR(32) NOT NULL,
    total_distance_meters DOUBLE PRECISION NOT NULL,
    total_duration_seconds DOUBLE PRECISION NOT NULL,
    stops_payload JSONB NOT NULL,
    route_geojson JSONB NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_trips_created_at
    ON trips (created_at DESC);

-- Audit logs capturing LLM prompts, raw agent responses, resolution outcomes, and admin verdicts
CREATE TABLE IF NOT EXISTS agent_logs (
    id UUID PRIMARY KEY,
    request_id VARCHAR(64) NOT NULL,
    trip_id UUID REFERENCES trips(id) ON DELETE SET NULL,
    raw_prompt TEXT NOT NULL,
    has_current_location BOOLEAN NOT NULL DEFAULT FALSE,
    llm_status VARCHAR(16) NOT NULL,
    llm_provider VARCHAR(64),
    llm_model VARCHAR(128),
    llm_latency_ms DOUBLE PRECISION NOT NULL DEFAULT 0.0,
    raw_llm_response TEXT,
    parsed_intent JSONB,
    attempts_payload JSONB NOT NULL DEFAULT '[]'::jsonb,
    trip_status VARCHAR(32) NOT NULL,
    resolved_stops JSONB NOT NULL DEFAULT '[]'::jsonb,
    unresolved_stops JSONB NOT NULL DEFAULT '[]'::jsonb,
    error_code VARCHAR(64),
    error_message TEXT,
    review_verdict VARCHAR(16) NOT NULL DEFAULT 'unreviewed',
    review_note TEXT,
    reviewed_by VARCHAR(64),
    reviewed_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_agent_logs_created_at
    ON agent_logs (created_at DESC);

CREATE INDEX IF NOT EXISTS idx_agent_logs_review_verdict
    ON agent_logs (review_verdict, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_agent_logs_trip_status
    ON agent_logs (trip_status, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_agent_logs_request_id
    ON agent_logs (request_id);

-- Additive migration: imported place identities and legacy trip ownership stay intact.
CREATE TABLE IF NOT EXISTS user_accounts (
    id UUID PRIMARY KEY,
    email TEXT NOT NULL UNIQUE,
    password_hash TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS user_sessions (
    token_hash CHAR(64) PRIMARY KEY,
    user_id UUID NOT NULL REFERENCES user_accounts(id) ON DELETE CASCADE,
    expires_at TIMESTAMPTZ NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_user_sessions_expiry ON user_sessions(expires_at);
ALTER TABLE trips ADD COLUMN IF NOT EXISTS owner_id UUID REFERENCES user_accounts(id);
CREATE INDEX IF NOT EXISTS idx_trips_owner ON trips(owner_id, created_at DESC, id DESC);

CREATE TABLE IF NOT EXISTS tourism_content (
    place_id BIGINT PRIMARY KEY REFERENCES places(id) ON DELETE RESTRICT,
    draft JSONB NOT NULL,
    published JSONB,
    revision INTEGER NOT NULL DEFAULT 1,
    disabled BOOLEAN NOT NULL DEFAULT false,
    edited_by TEXT NOT NULL,
    published_by TEXT,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS tourism_revisions (
    id BIGSERIAL PRIMARY KEY,
    place_id BIGINT NOT NULL REFERENCES places(id) ON DELETE RESTRICT,
    revision INTEGER NOT NULL,
    action TEXT NOT NULL CHECK (action IN ('draft', 'publish', 'suspend')),
    content JSONB NOT NULL,
    actor TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE(place_id, revision)
);
CREATE TABLE IF NOT EXISTS day_plans (
    id UUID PRIMARY KEY,
    token_hash CHAR(64) NOT NULL,
    request_payload JSONB NOT NULL,
    alternatives JSONB NOT NULL,
    expires_at TIMESTAMPTZ NOT NULL DEFAULT now() + interval '1 hour'
);
CREATE INDEX IF NOT EXISTS idx_day_plans_expiry ON day_plans(expires_at);
CREATE TABLE IF NOT EXISTS saved_trips (
    id UUID PRIMARY KEY,
    owner_id UUID NOT NULL REFERENCES user_accounts(id) ON DELETE RESTRICT,
    name VARCHAR(120) NOT NULL,
    request_payload JSONB NOT NULL,
    snapshot JSONB NOT NULL,
    search_text TEXT NOT NULL,
    archived BOOLEAN NOT NULL DEFAULT false,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_saved_trips_owner_date
    ON saved_trips(owner_id, archived, created_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_saved_trips_search
    ON saved_trips USING gin(lower(immutable_unaccent(search_text)) gin_trgm_ops);
CREATE TABLE IF NOT EXISTS trip_shares (
    id UUID PRIMARY KEY,
    trip_id UUID NOT NULL REFERENCES saved_trips(id) ON DELETE RESTRICT,
    token_hash CHAR(64) NOT NULL UNIQUE,
    snapshot JSONB NOT NULL,
    expires_at TIMESTAMPTZ NOT NULL DEFAULT now() + interval '7 days',
    revoked_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_trip_shares_trip ON trip_shares(trip_id, created_at DESC);

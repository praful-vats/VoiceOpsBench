CREATE TABLE IF NOT EXISTS catalog_context (
    tenant TEXT NOT NULL,
    logical_id TEXT NOT NULL,
    digest TEXT NOT NULL,
    PRIMARY KEY (tenant, logical_id)
) STRICT;

CREATE TABLE IF NOT EXISTS catalog_history (
    tenant TEXT NOT NULL,
    session_id TEXT NOT NULL,
    position INTEGER NOT NULL CHECK (position >= 0),
    digest TEXT NOT NULL,
    PRIMARY KEY (tenant, session_id, position)
) STRICT;

CREATE TABLE IF NOT EXISTS catalog_checks (
    turn_id TEXT PRIMARY KEY,
    exercise TEXT NOT NULL,
    facts TEXT NOT NULL CHECK (json_valid(facts))
) STRICT;

CREATE TABLE IF NOT EXISTS catalog_delivery_effects (
    event_id TEXT NOT NULL,
    effect_ordinal INTEGER NOT NULL CHECK (effect_ordinal >= 0),
    PRIMARY KEY (event_id, effect_ordinal)
) STRICT;

CREATE TABLE IF NOT EXISTS catalog_calls (
    turn_id TEXT PRIMARY KEY
) STRICT;

CREATE TABLE IF NOT EXISTS catalog_call_details (
    turn_id TEXT PRIMARY KEY REFERENCES catalog_calls(turn_id)
) STRICT;

CREATE TABLE IF NOT EXISTS catalog_jobs (
    ordinal INTEGER PRIMARY KEY,
    turn_id TEXT NOT NULL UNIQUE,
    state TEXT NOT NULL CHECK (state IN ('pending', 'acknowledged')),
    attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0)
) STRICT;

CREATE TABLE IF NOT EXISTS catalog_job_effects (
    turn_id TEXT PRIMARY KEY REFERENCES catalog_jobs(turn_id)
) STRICT;

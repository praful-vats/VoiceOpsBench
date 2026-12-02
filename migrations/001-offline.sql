CREATE TABLE IF NOT EXISTS sessions (
    tenant TEXT NOT NULL,
    session_id TEXT NOT NULL,
    call_id TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('active', 'closed')),
    last_sequence INTEGER NOT NULL DEFAULT 0 CHECK (last_sequence >= 0),
    protected INTEGER NOT NULL DEFAULT 0 CHECK (protected IN (0, 1)),
    PRIMARY KEY (tenant, session_id)
) STRICT;

CREATE TABLE IF NOT EXISTS turns (
    turn_id TEXT PRIMARY KEY,
    tenant TEXT NOT NULL,
    session_id TEXT NOT NULL,
    sequence INTEGER NOT NULL CHECK (sequence > 0),
    request_hash TEXT NOT NULL,
    observation TEXT NOT NULL CHECK (json_valid(observation)),
    UNIQUE (tenant, session_id, sequence),
    FOREIGN KEY (tenant, session_id) REFERENCES sessions (tenant, session_id)
) STRICT;

PRAGMA user_version = 1;

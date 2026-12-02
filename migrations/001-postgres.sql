CREATE TABLE sessions (
    tenant text NOT NULL,
    session_id text NOT NULL,
    call_id text NOT NULL,
    status text NOT NULL CHECK (status IN ('active', 'closed')),
    last_sequence integer NOT NULL DEFAULT 0 CHECK (last_sequence >= 0),
    protected boolean NOT NULL DEFAULT false,
    PRIMARY KEY (tenant, session_id)
);

CREATE TABLE turns (
    turn_id text PRIMARY KEY,
    tenant text NOT NULL,
    session_id text NOT NULL,
    sequence integer NOT NULL CHECK (sequence > 0),
    request_hash text NOT NULL,
    observation jsonb NOT NULL,
    UNIQUE (tenant, session_id, sequence),
    FOREIGN KEY (tenant, session_id) REFERENCES sessions (tenant, session_id)
);

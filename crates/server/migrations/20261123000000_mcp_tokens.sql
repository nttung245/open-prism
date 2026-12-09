CREATE TABLE mcp_tokens (
    id          TEXT PRIMARY KEY NOT NULL,
    token_hash  TEXT NOT NULL UNIQUE,
    user_id     TEXT REFERENCES users (id) ON DELETE CASCADE,
    name        TEXT NOT NULL,
    expires_at  INTEGER NOT NULL
);

CREATE INDEX mcp_tokens_by_user ON mcp_tokens (user_id, expires_at);

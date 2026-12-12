-- Server credentials (ADR-0030 §4): the bearer token the hub presents to a
-- paired MCP server, sealed with AES-256-GCM under the hub's sealing key,
-- which is kept outside the database (§3). It belongs to the app's serving
-- token, so revoking the token deletes it in the same transaction (§5).

CREATE TABLE server_credentials (
  token  TEXT    PRIMARY KEY REFERENCES tokens (id),
  kind   TEXT    NOT NULL CHECK (kind IN ('bearer')),
  origin TEXT    NOT NULL,   -- scheme://host[:port] of the url it was given for
  key_id TEXT    NOT NULL,   -- first 16 hex characters of the SHA-256 of the sealing key
  sealed BLOB    NOT NULL,   -- 12-byte nonce, then the AES-256-GCM ciphertext and tag
  set_at INTEGER NOT NULL    -- Unix milliseconds, UTC, as in 0001
) STRICT;

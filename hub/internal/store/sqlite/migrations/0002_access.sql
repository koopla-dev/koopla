-- Authentication (ADR-0007 §10): the operator token, dashboard sessions and
-- app tokens, and the pairing codes apps exchange for their tokens. Secrets
-- are never stored, only their hashes.

CREATE TABLE tokens (
  id           TEXT    PRIMARY KEY,          -- tok_<16 hex>
  hash         TEXT    NOT NULL UNIQUE,      -- sha256:<hex> of the secret
  kind         TEXT    NOT NULL CHECK (kind IN ('operator', 'session', 'app')),
  app          TEXT    REFERENCES apps (app),
  scopes       TEXT    NOT NULL,             -- sorted, space-separated; empty unless kind = 'app'
  prefix       TEXT    NOT NULL,             -- e.g. kpl_live_3f9a
  created_at   INTEGER NOT NULL,             -- Unix milliseconds, UTC, as in 0001
  expires_at   INTEGER,                      -- sessions only
  last_used_at INTEGER,
  revoked_at   INTEGER,
  CHECK ((kind = 'app') = (app IS NOT NULL))
) STRICT;

CREATE TABLE pairing_codes (
  id         TEXT    PRIMARY KEY,            -- pc_<16 hex>
  hash       TEXT    NOT NULL UNIQUE,        -- sha256:<hex> of the 6 normalised characters
  scopes     TEXT    NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  used_at    INTEGER,
  token      TEXT    REFERENCES tokens (id),
  CHECK ((used_at IS NULL) = (token IS NULL))
) STRICT;

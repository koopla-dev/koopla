-- CI tokens (ADR-0021 §3): kind accepts 'ci', and app is required exactly
-- for app and CI tokens.
--
-- tokens is rebuilt, since SQLite can't change a CHECK in place, following
-- SQLite's table-rebuild steps (sqlite.org/lang_altertable.html#otheralter).
-- A migration runs inside a transaction, where foreign_keys can't be turned
-- off, and dropping tokens would delete the rows pairing_codes.token names.
-- So pairing_codes is rebuilt first, referencing the new table; renaming
-- tokens_new then rewrites that reference to tokens. Every row keeps its
-- id.

CREATE TABLE tokens_new (
  id           TEXT    PRIMARY KEY,          -- tok_<16 hex>
  hash         TEXT    NOT NULL UNIQUE,      -- sha256:<hex> of the secret
  kind         TEXT    NOT NULL CHECK (kind IN ('operator', 'session', 'app', 'ci')),
  app          TEXT    REFERENCES apps (app),
  scopes       TEXT    NOT NULL,             -- sorted, space-separated; empty unless kind is app or ci
  prefix       TEXT    NOT NULL,             -- e.g. kpl_live_3f9a, kpl_ci_55f1
  created_at   INTEGER NOT NULL,             -- Unix milliseconds, UTC, as in 0001
  expires_at   INTEGER,                      -- sessions only
  last_used_at INTEGER,
  revoked_at   INTEGER,
  CHECK ((kind IN ('app', 'ci')) = (app IS NOT NULL))
) STRICT;

INSERT INTO tokens_new (id, hash, kind, app, scopes, prefix, created_at, expires_at, last_used_at, revoked_at)
SELECT id, hash, kind, app, scopes, prefix, created_at, expires_at, last_used_at, revoked_at FROM tokens;

CREATE TABLE pairing_codes_new (
  id         TEXT    PRIMARY KEY,            -- pc_<16 hex>
  hash       TEXT    NOT NULL UNIQUE,        -- sha256:<hex> of the 6 normalised characters
  scopes     TEXT    NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  used_at    INTEGER,
  token      TEXT    REFERENCES tokens_new (id),
  CHECK ((used_at IS NULL) = (token IS NULL))
) STRICT;

INSERT INTO pairing_codes_new (id, hash, scopes, created_at, expires_at, used_at, token)
SELECT id, hash, scopes, created_at, expires_at, used_at, token FROM pairing_codes;

DROP TABLE pairing_codes;
DROP TABLE tokens;
ALTER TABLE tokens_new RENAME TO tokens;
ALTER TABLE pairing_codes_new RENAME TO pairing_codes;

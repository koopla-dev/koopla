-- Links between a local hub and a team hub (ADR-0035 §11).
--
-- On the team hub: tokens accepts the link kind, with the link's name in
-- link; pairing_codes gains link for a link code; audit_log accepts the
-- link actor; events gains the publisher's Idempotency-Key. On the local
-- hub: its one upstream, the apps it shares and the outbox of their events.
--
-- tokens, and the two tables that reference it, are rebuilt as 0013 did (server_credentials as 0018 left it),
-- following SQLite's table-rebuild steps: the referencing tables first,
-- referencing the new table, so dropping the old one deletes nothing; then
-- the renames rewrite their references. Every row keeps its id. audit_log
-- is rebuilt the same way, rows copied as they are, so the chain still
-- verifies.

CREATE TABLE tokens_new (
  id           TEXT    PRIMARY KEY,          -- tok_<16 hex>
  hash         TEXT    NOT NULL UNIQUE,      -- sha256:<hex> of the secret
  kind         TEXT    NOT NULL CHECK (kind IN ('operator', 'session', 'app', 'ci', 'link')),
  app          TEXT    REFERENCES apps (app),
  link         TEXT,                         -- the link's name, for a link token
  scopes       TEXT    NOT NULL,             -- sorted, space-separated; empty unless kind is app or ci
  prefix       TEXT    NOT NULL,             -- e.g. kpl_live_3f9a, kpl_ci_55f1, kpl_hub_81c2
  created_at   INTEGER NOT NULL,             -- Unix milliseconds, UTC, as in 0001
  expires_at   INTEGER,                      -- sessions only
  last_used_at INTEGER,
  revoked_at   INTEGER,
  CHECK ((kind IN ('app', 'ci')) = (app IS NOT NULL)),
  CHECK ((kind = 'link') = (link IS NOT NULL))
) STRICT;

INSERT INTO tokens_new (id, hash, kind, app, scopes, prefix, created_at, expires_at, last_used_at, revoked_at)
SELECT id, hash, kind, app, scopes, prefix, created_at, expires_at, last_used_at, revoked_at FROM tokens;

CREATE INDEX tokens_by_link ON tokens_new (link) WHERE link IS NOT NULL;

CREATE TABLE pairing_codes_new (
  id         TEXT    PRIMARY KEY,            -- pc_<16 hex>
  hash       TEXT    NOT NULL UNIQUE,        -- sha256:<hex> of the 6 normalised characters
  scopes     TEXT    NOT NULL,               -- empty for a link code
  link       TEXT,                           -- the link a link code makes
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  used_at    INTEGER,
  token      TEXT    REFERENCES tokens_new (id),
  CHECK ((used_at IS NULL) = (token IS NULL)),
  CHECK (link IS NULL OR scopes = '')
) STRICT;

INSERT INTO pairing_codes_new (id, hash, scopes, created_at, expires_at, used_at, token)
SELECT id, hash, scopes, created_at, expires_at, used_at, token FROM pairing_codes;

CREATE TABLE server_credentials_new (
  token         TEXT    PRIMARY KEY REFERENCES tokens_new (id),
  kind          TEXT    NOT NULL CHECK (kind IN ('bearer', 'oauth')),
  origin        TEXT    NOT NULL,
  key_id        TEXT    NOT NULL,
  sealed        BLOB    NOT NULL,
  set_at        INTEGER NOT NULL,
  issuer        TEXT,
  expires_at    INTEGER,
  refresh_at    INTEGER,
  failed_at     INTEGER,
  failure       TEXT    CHECK (failure IN ('refused', 'unreachable', 'no_refresh_token')),
  failure_error TEXT,
  CHECK ((kind = 'oauth') = (issuer IS NOT NULL)),
  CHECK ((failed_at IS NULL) = (failure IS NULL))
) STRICT;

INSERT INTO server_credentials_new (token, kind, origin, key_id, sealed, set_at, issuer, expires_at, refresh_at, failed_at, failure, failure_error)
SELECT token, kind, origin, key_id, sealed, set_at, issuer, expires_at, refresh_at, failed_at, failure, failure_error FROM server_credentials;

DROP TABLE server_credentials;
DROP TABLE pairing_codes;
DROP TABLE tokens;
ALTER TABLE tokens_new RENAME TO tokens;
ALTER TABLE pairing_codes_new RENAME TO pairing_codes;
ALTER TABLE server_credentials_new RENAME TO server_credentials;
CREATE INDEX server_credentials_by_refresh ON server_credentials (refresh_at) WHERE refresh_at IS NOT NULL;

CREATE TABLE audit_log_new (
  seq    INTEGER PRIMARY KEY,
  id     TEXT    NOT NULL UNIQUE,
  at     INTEGER NOT NULL,
  actor  TEXT    NOT NULL CHECK (actor IN ('operator', 'app', 'hub', 'link')),
  token  TEXT,
  app    TEXT,
  apps   TEXT    NOT NULL,
  action TEXT    NOT NULL,
  detail TEXT    NOT NULL,
  prev   TEXT    NOT NULL,
  hash   TEXT    NOT NULL,
  CHECK ((actor = 'hub') = (token IS NULL)),
  CHECK ((actor = 'app') = (app IS NOT NULL))
) STRICT;

INSERT INTO audit_log_new (seq, id, at, actor, token, app, apps, action, detail, prev, hash)
SELECT seq, id, at, actor, token, app, apps, action, detail, prev, hash FROM audit_log;

DROP TABLE audit_log;
ALTER TABLE audit_log_new RENAME TO audit_log;
CREATE INDEX audit_log_by_at ON audit_log (at);

-- A publisher's Idempotency-Key names one event of its app for the event's
-- retention (ADR-0035 §6).
ALTER TABLE events ADD COLUMN idempotency_key TEXT;
CREATE UNIQUE INDEX events_by_idempotency_key ON events (app, idempotency_key) WHERE idempotency_key IS NOT NULL;

-- The local hub's side, empty on a team hub (ADR-0035 §8).
CREATE TABLE upstream (
  id         INTEGER PRIMARY KEY CHECK (id = 1),  -- at most one upstream
  hub        TEXT    NOT NULL,                     -- https://hub.team.dev
  link       TEXT    NOT NULL,                     -- the name the team hub gave
  token      TEXT    NOT NULL,                     -- the token's id on the team hub
  key_id     TEXT    NOT NULL,                     -- ADR-0030 §3
  sealed     BLOB    NOT NULL,                     -- the sealed kpl_hub_ secret
  created_at INTEGER NOT NULL
) STRICT;

-- The link the team hub revoked, kept so the local hub can say which until
-- the next link or unlink (design/specs/cli-link.md §2). Never with upstream.
CREATE TABLE upstream_revoked (
  id         INTEGER PRIMARY KEY CHECK (id = 1),
  hub        TEXT    NOT NULL,
  link       TEXT    NOT NULL,
  revoked_at INTEGER NOT NULL                      -- when the team hub refused the token
) STRICT;

CREATE TABLE upstream_apps (
  app TEXT PRIMARY KEY REFERENCES apps (app)       -- a shared local app
) STRICT;

CREATE TABLE upstream_outbox (
  event  TEXT PRIMARY KEY REFERENCES events (id) ON DELETE CASCADE,  -- retention keeps an event while its row waits
  state  TEXT NOT NULL CHECK (state IN ('waiting', 'failed')),
  reason TEXT,                                     -- failed: expired, or the team hub's problem code
  CHECK ((state = 'failed') = (reason IS NOT NULL))
) STRICT;

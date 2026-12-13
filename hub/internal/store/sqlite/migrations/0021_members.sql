-- Members, invites and roles (ADR-0038 §9).
--
-- tokens, audit_log and replays are rebuilt, since SQLite can't change a
-- CHECK in place: kind and actor gain 'member', and a token gains its
-- member and, for a session, its parent. The rebuild follows SQLite's
-- table-rebuild steps (sqlite.org/lang_altertable.html#otheralter), with one
-- change: a migration runs inside a transaction, where foreign_keys can't
-- be turned off, and pairing_codes, server_credentials and deliveries have
-- rows that name tokens and replays. So the violations dropping a table
-- makes are deferred to the commit, where the rows put back under the same
-- name have settled every one of them, from a copy kept in a temporary table.
-- Every row is kept, except the sessions: they have no parent, so everyone
-- signs in to the dashboard once more. Every audit row is copied as it is,
-- so the chain still verifies.

PRAGMA defer_foreign_keys = ON;

CREATE TABLE members (
  id         TEXT    PRIMARY KEY,                 -- mem_<16 hex>
  email      TEXT    NOT NULL,                    -- lower-cased
  name       TEXT    NOT NULL,
  role       TEXT    NOT NULL CHECK (role IN ('owner', 'editor', 'viewer')),
  joined_at  INTEGER NOT NULL,                    -- Unix milliseconds, UTC, as in 0001
  removed_at INTEGER
) STRICT;
CREATE UNIQUE INDEX members_current_email ON members (email) WHERE removed_at IS NULL;

CREATE TEMP TABLE tokens_copy AS SELECT * FROM tokens WHERE kind <> 'session';
DROP TABLE tokens;
CREATE TABLE tokens (
  id           TEXT    PRIMARY KEY,          -- tok_<16 hex>
  hash         TEXT    NOT NULL UNIQUE,      -- sha256:<hex> of the secret
  kind         TEXT    NOT NULL CHECK (kind IN ('operator', 'session', 'app', 'ci', 'link', 'member')),
  app          TEXT    REFERENCES apps (app),
  link         TEXT,                         -- the link's name, for a link token (0020)
  scopes       TEXT    NOT NULL,             -- sorted, space-separated; empty unless kind is app or ci
  prefix       TEXT    NOT NULL,             -- e.g. kpl_live_3f9a, kpl_mem_55f1
  created_at   INTEGER NOT NULL,             -- Unix milliseconds, UTC, as in 0001
  expires_at   INTEGER,                      -- sessions only
  last_used_at INTEGER,
  revoked_at   INTEGER,
  member       TEXT    REFERENCES members (id),  -- member tokens only
  parent       TEXT    REFERENCES tokens (id),   -- sessions only: the token that signed in
  CHECK ((kind IN ('app', 'ci')) = (app IS NOT NULL)),
  CHECK ((kind = 'link') = (link IS NOT NULL)),
  CHECK ((kind = 'member') = (member IS NOT NULL)),
  CHECK ((kind = 'session') = (parent IS NOT NULL))
) STRICT;
INSERT INTO tokens (id, hash, kind, app, link, scopes, prefix, created_at, expires_at, last_used_at, revoked_at)
  SELECT id, hash, kind, app, link, scopes, prefix, created_at, expires_at, last_used_at, revoked_at FROM tokens_copy;
DROP TABLE tokens_copy;
CREATE INDEX tokens_by_link ON tokens (link) WHERE link IS NOT NULL;

CREATE TEMP TABLE audit_log_copy AS SELECT * FROM audit_log;
DROP TABLE audit_log;
CREATE TABLE audit_log (
  seq    INTEGER PRIMARY KEY,                -- the chain's order: 1, 2, 3, … (ADR-0019 §3)
  id     TEXT    NOT NULL UNIQUE,            -- aud_<ULID>
  at     INTEGER NOT NULL,                   -- Unix ms
  actor  TEXT    NOT NULL CHECK (actor IN ('operator', 'member', 'app', 'hub', 'link')),
  token  TEXT,                               -- the token id it acted with; NULL for the hub
  app    TEXT,                               -- the acting app
  apps   TEXT    NOT NULL,                   -- the apps it involves, sorted, separated by spaces
  action TEXT    NOT NULL,                   -- <kind>.<verb>
  detail TEXT    NOT NULL,                   -- a JSON object, as hashed
  prev   TEXT    NOT NULL,                   -- the hash of entry seq − 1
  hash   TEXT    NOT NULL,                   -- lowercase hex SHA-256
  CHECK ((actor = 'hub') = (token IS NULL)),
  CHECK ((actor = 'app') = (app IS NOT NULL))
) STRICT;
INSERT INTO audit_log (seq, id, at, actor, token, app, apps, action, detail, prev, hash)
  SELECT seq, id, at, actor, token, app, apps, action, detail, prev, hash FROM audit_log_copy ORDER BY seq;
DROP TABLE audit_log_copy;
CREATE INDEX audit_log_by_at ON audit_log (at);

CREATE TEMP TABLE replays_copy AS SELECT * FROM replays;
DROP TABLE replays;
CREATE TABLE replays (
  id        TEXT    PRIMARY KEY,           -- rpl_<ULID>
  at        INTEGER NOT NULL,              -- Unix ms
  actor     TEXT    NOT NULL CHECK (actor IN ('operator', 'member', 'app', 'hub')),
  token     TEXT,                          -- the token id; NULL for the hub
  against   TEXT    NOT NULL CHECK (against IN ('original', 'current')),
  selection TEXT    NOT NULL,              -- the ReplaySelection, as JSON
  count     INTEGER NOT NULL CHECK (count >= 1),
  CHECK ((actor = 'hub') = (token IS NULL))
) STRICT;
INSERT INTO replays (id, at, actor, token, against, selection, count)
  SELECT id, at, actor, token, against, selection, count FROM replays_copy;
DROP TABLE replays_copy;

CREATE TABLE invites (
  id         TEXT    PRIMARY KEY,                 -- inv_<16 hex>
  hash       TEXT    NOT NULL UNIQUE,             -- sha256:<hex> of the kpl_inv_ secret
  email      TEXT    NOT NULL,
  role       TEXT    NOT NULL CHECK (role IN ('owner', 'editor', 'viewer')),
  member     TEXT    REFERENCES members (id),     -- set for a sign-in reset
  created_by TEXT    NOT NULL,                    -- the token id; sessions expire, so no foreign key
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  used_at    INTEGER,
  revoked_at INTEGER
) STRICT;

-- The hub's settings (ADR-0038 §5): one row at most, written the first time
-- an owner changes one. Without it the hub uses its flag's name and 7 days.
CREATE TABLE hub_settings (
  id                   INTEGER PRIMARY KEY CHECK (id = 1),
  name                 TEXT,                      -- NULL: the flag's name
  event_retention_days INTEGER NOT NULL DEFAULT 7 CHECK (event_retention_days IN (7, 30, 90))
) STRICT;

-- Notifications (ADR-0038 §6): the channels an owner set up, the
-- notifications the hub made, and the outbox of each one's delivery on each
-- channel. A notification is written in the Update of the change that
-- caused it, with one delivery for each channel enabled for its kind then.
CREATE TABLE notification_channels (
  channel TEXT    PRIMARY KEY CHECK (channel IN ('email', 'slack', 'webhook')),
  enabled INTEGER NOT NULL CHECK (enabled IN (0, 1)),
  kinds   TEXT    NOT NULL,                       -- sorted, space-separated
  origin  TEXT,                                   -- shown in place of the URL
  key_id  TEXT,                                   -- ADR-0030 §3
  sealed  BLOB,                                   -- the sealed URL; NULL for email
  CHECK ((key_id IS NULL) = (sealed IS NULL))
) STRICT;

CREATE TABLE notifications (
  id   TEXT    PRIMARY KEY,                       -- ntf_<ULID>
  kind TEXT    NOT NULL,
  at   INTEGER NOT NULL,                          -- Unix milliseconds, UTC, as in 0001
  rule TEXT,                                      -- rule_failing: for the one-hour quiet period
  data TEXT    NOT NULL                           -- JSON, as sent
) STRICT;
CREATE INDEX notifications_by_rule ON notifications (rule, at) WHERE rule IS NOT NULL;
CREATE INDEX notifications_by_at ON notifications (at);

CREATE TABLE notification_deliveries (
  notification TEXT    NOT NULL REFERENCES notifications (id) ON DELETE CASCADE,
  channel      TEXT    NOT NULL,
  state        TEXT    NOT NULL CHECK (state IN ('pending', 'sent', 'failed')),
  attempts     INTEGER NOT NULL,
  next_at      INTEGER,                           -- pending only
  last_error   TEXT,
  sent_at      INTEGER,
  PRIMARY KEY (notification, channel),
  CHECK ((state = 'pending') = (next_at IS NOT NULL))
) STRICT;
CREATE INDEX notification_deliveries_due ON notification_deliveries (channel, next_at) WHERE state = 'pending';

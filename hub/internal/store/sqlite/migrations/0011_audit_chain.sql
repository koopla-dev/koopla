-- The audit log's hash chain and its webhook (ADR-0019). Entries written
-- before this migration are dropped: they have no hash, SQL can't compute
-- one, and no hub has users yet (ADR-0019 §4).
DROP TABLE audit_log;

CREATE TABLE audit_log (
  seq    INTEGER PRIMARY KEY,                -- the chain's order: 1, 2, 3, … (§3)
  id     TEXT    NOT NULL UNIQUE,            -- aud_<ULID>
  at     INTEGER NOT NULL,                   -- Unix ms
  actor  TEXT    NOT NULL CHECK (actor IN ('operator', 'app', 'hub')),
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
CREATE INDEX audit_log_by_at ON audit_log (at);

CREATE TABLE audit_webhook (
  id            INTEGER PRIMARY KEY CHECK (id = 1), -- one row at most
  url           TEXT,
  enabled       INTEGER NOT NULL CHECK (enabled IN (0, 1)),
  sent_seq      INTEGER NOT NULL,                    -- the newest entry the receiver took
  last_sent_at  INTEGER,                             -- Unix ms
  failing_since INTEGER,                             -- Unix ms of the first failure of entry sent_seq + 1
  last_error    TEXT,                                -- unreachable, timeout, http_status, url_not_allowed
  last_status   INTEGER,                             -- the HTTP status, for http_status
  CHECK (enabled = 0 OR url IS NOT NULL)
) STRICT;

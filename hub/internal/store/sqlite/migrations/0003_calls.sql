-- The call log (ADR-0009 §6): one row for each attempt of a call to an app's
-- action, kept for 7 days. A contract failure is a row whose outcome is
-- input_invalid or output_invalid.

CREATE TABLE calls (
  id          TEXT    NOT NULL,          -- call_<16 hex>, the same on every attempt
  attempt     INTEGER NOT NULL CHECK (attempt >= 1),
  app         TEXT    NOT NULL,          -- no foreign key: a refused call may name an unknown app
  action      TEXT    NOT NULL,
  version     TEXT,                      -- NULL only when the app does not exist
  rule        TEXT,
  event       TEXT,
  started_at  INTEGER NOT NULL,          -- Unix milliseconds, UTC
  duration_ms INTEGER CHECK (duration_ms >= 0),  -- NULL when nothing was sent
  outcome     TEXT    NOT NULL CHECK (outcome IN ('ok', 'app_error', 'output_invalid', 'bad_response',
                'timeout', 'interrupted', 'unreachable', 'input_invalid', 'refused')),
  reason      TEXT    CHECK ((outcome = 'refused') = (reason IS NOT NULL)),
  http_status INTEGER,
  error_code  INTEGER CHECK ((outcome = 'app_error') = (error_code IS NOT NULL)),
  params      TEXT    NOT NULL,
  response    TEXT,
  problems    TEXT,                      -- a JSON array of {code, at, message}
  detail      TEXT    NOT NULL DEFAULT '',
  CHECK ((outcome IN ('input_invalid', 'refused')) = (duration_ms IS NULL)),
  PRIMARY KEY (id, attempt)
) STRICT;

CREATE INDEX calls_by_start ON calls (started_at);

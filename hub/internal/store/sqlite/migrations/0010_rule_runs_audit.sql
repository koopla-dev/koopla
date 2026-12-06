-- "Last ran" and the audit log (ADR-0017 §6, §7).
--
-- rule_runs keeps, for each rule id across revisions, when it last matched
-- an event, since events and their deliveries are kept only 7 days. Rows of
-- removed rules stay, so a rule added back keeps its history.
--
-- audit_log is append-only: the store port can add an entry and nothing
-- else, so BORG-411 can chain hashes over the rows in id order.

CREATE TABLE rule_runs (
  rule        TEXT    PRIMARY KEY,         -- a rule id, across revisions
  last_ran_at INTEGER NOT NULL             -- Unix ms: received_at of the newest event it matched
) STRICT;

INSERT INTO rule_runs (rule, last_ran_at)
SELECT d.rule, max(e.received_at) FROM deliveries d JOIN events e ON e.id = d.event GROUP BY d.rule;

CREATE TABLE audit_log (
  id     TEXT    PRIMARY KEY,              -- aud_<ULID>: sorts by time, like event ids
  at     INTEGER NOT NULL,                 -- Unix ms
  actor  TEXT    NOT NULL CHECK (actor IN ('operator', 'app', 'hub')),
  token  TEXT,                             -- the token id it acted with; NULL for the hub itself
  app    TEXT,                             -- the app, for an app
  action TEXT    NOT NULL,                 -- rules.applied, rules.rolled_back
  detail TEXT    NOT NULL,                 -- a JSON object, shaped by the action
  CHECK ((actor = 'hub') = (token IS NULL)),
  CHECK ((actor = 'app') = (app IS NOT NULL))
) STRICT;

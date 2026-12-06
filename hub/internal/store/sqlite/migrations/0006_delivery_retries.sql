-- Delivery retries, idempotency keys and the offline queue (ADR-0013 §9).
--
-- A delivery is pending, sending (an attempt is claimed and in flight),
-- delivered, or failed with a reason: the dead letter. Each attempt is
-- claimed before it is sent, so no (call, attempt) goes out twice. An app is
-- unreachable while its last missed attempt is newer than its last contact;
-- its retries wait until then.

ALTER TABLE apps ADD COLUMN unreached_at INTEGER;  -- Unix ms; when the last attempt that didn't reach the app started

-- deliveries is rebuilt, since SQLite can't change a CHECK in place.
CREATE TABLE deliveries_new (
  event    TEXT    NOT NULL REFERENCES events (id) ON DELETE CASCADE,
  rule     TEXT    NOT NULL,
  rule_set INTEGER NOT NULL,
  call     TEXT    NOT NULL UNIQUE,         -- call_<32 hex>, or <16 hex> before 0006: the id in the calls table
  app      TEXT    NOT NULL,                -- the called app, from the rule
  params   TEXT,                            -- the call's input; NULL when the map failed
  problems TEXT,                            -- the map's problems, set exactly when params is NULL
  state    TEXT    NOT NULL CHECK (state IN ('pending', 'sending', 'delivered', 'failed')),
  attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),  -- attempts claimed
  due_at   INTEGER,                         -- Unix ms; when the next attempt may start
  reason   TEXT    CHECK (reason IN ('mapping_error', 'not_retryable', 'attempts_exhausted',
                                     'outcome_unknown', 'expired')),
  CHECK ((params IS NULL) = (problems IS NOT NULL)),
  CHECK (problems IS NULL OR reason IS 'mapping_error'),  -- IS: a NULL reason must fail it
  CHECK ((state = 'pending') = (due_at IS NOT NULL)),
  CHECK ((state = 'failed') = (reason IS NOT NULL)),
  CHECK (state NOT IN ('sending', 'delivered') OR attempts >= 1),
  PRIMARY KEY (event, rule),
  FOREIGN KEY (rule_set, rule) REFERENCES rules (revision, id)
) STRICT;

-- BORG-396 gave each delivery one attempt and set it done after recording
-- it. A done delivery is delivered when that attempt was ok, and failed
-- otherwise. A pending one with a record is a hub that stopped between the
-- two: it becomes sending at that attempt, an orphan the dispatcher
-- resolves from the record (ADR-0013 §7).
INSERT INTO deliveries_new (event, rule, rule_set, call, app, params, problems, state, attempts, due_at, reason)
SELECT d.event, d.rule, d.rule_set, d.call,
       substr(json_extract(r.document, '$.call'), 1, instr(json_extract(r.document, '$.call'), '.') - 1),
       d.params, d.problems,
       CASE
         WHEN d.state = 'pending' AND last.attempt IS NULL THEN 'pending'
         WHEN d.state = 'pending' THEN 'sending'
         WHEN last.outcome = 'ok' THEN 'delivered'
         ELSE 'failed'
       END,
       coalesce(last.attempt, 0),
       CASE WHEN d.state = 'pending' AND last.attempt IS NULL THEN e.received_at END,
       CASE
         WHEN d.state = 'pending' OR last.outcome = 'ok' THEN NULL
         WHEN d.problems IS NOT NULL THEN 'mapping_error'
         ELSE 'attempts_exhausted'
       END
FROM deliveries d
JOIN rules r ON r.revision = d.rule_set AND r.id = d.rule
JOIN events e ON e.id = d.event
LEFT JOIN calls last ON last.id = d.call
  AND last.attempt = (SELECT max(attempt) FROM calls WHERE id = d.call);

DROP TABLE deliveries;
ALTER TABLE deliveries_new RENAME TO deliveries;

-- A reachable app's due deliveries, by when they are due.
CREATE INDEX deliveries_due ON deliveries (app, due_at) WHERE state = 'pending';
-- An unreachable app's first attempts, the only ones it is sent (probes).
CREATE INDEX deliveries_first ON deliveries (app, due_at) WHERE state = 'pending' AND attempts = 0;
-- Attempts in flight: orphans after a restart, and an app's probe.
CREATE INDEX deliveries_sending ON deliveries (app) WHERE state = 'sending';
-- Expiry and retention walk events_by_received, and the primary key finds
-- each event's deliveries.

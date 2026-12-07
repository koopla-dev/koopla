-- Pausing rules, the paused queue and pinning rules to a contract version
-- (ADR-0022 §11).
--
-- A rule is paused while it has a row in rule_pauses, and its deliveries
-- wait as paused: no delivery is pending while its rule has a pause. A pin
-- holds a rule to an earlier stored version of one app. Both are keyed by
-- rule id, across revisions, like rule_runs.

ALTER TABLE apps ADD COLUMN check_against TEXT;  -- the version the current one was compared with
ALTER TABLE apps ADD COLUMN check_report  TEXT;  -- that CompatReport, as JSON
ALTER TABLE calls ADD COLUMN pinned TEXT;        -- the version the input was checked against, when pinned

CREATE TABLE rule_pauses (
  rule      TEXT    NOT NULL,              -- a rule id, across revisions
  app       TEXT    NOT NULL DEFAULT '',   -- the app whose change broke it; '' for a manual pause
  cause     TEXT    NOT NULL CHECK (cause IN ('contract', 'manual')),
  good      TEXT,                          -- the app's version the rule last worked with
  broken    TEXT,                          -- the app's version that breaks it
  findings  TEXT,                          -- JSON: the CompatFindings it uses
  paused_at INTEGER NOT NULL,              -- Unix ms
  paused_by TEXT,                          -- the token id; NULL for the hub
  PRIMARY KEY (rule, app),
  CHECK ((cause = 'manual') = (app = '')),
  CHECK ((cause = 'contract') = (good IS NOT NULL AND broken IS NOT NULL AND findings IS NOT NULL)),
  FOREIGN KEY (app, good)   REFERENCES manifests (app, version),
  FOREIGN KEY (app, broken) REFERENCES manifests (app, version)
) STRICT;

CREATE TABLE rule_pins (
  rule      TEXT    NOT NULL,
  app       TEXT    NOT NULL,
  version   TEXT    NOT NULL,
  pinned_at INTEGER NOT NULL,              -- Unix ms
  pinned_by TEXT    NOT NULL,              -- the token id
  PRIMARY KEY (rule, app),
  FOREIGN KEY (app, version) REFERENCES manifests (app, version)
) STRICT;

-- deliveries is rebuilt, as in 0006, since SQLite can't change a CHECK in
-- place. state gains paused and reason rule_removed. params may be NULL
-- with no problems while a delivery is pending or paused: it hasn't been
-- mapped yet, and the dispatcher maps it before its claim (ADR-0022 §6).
-- An unmapped delivery can still fail, as expired or rule_removed.
CREATE TABLE deliveries_new (
  event    TEXT    NOT NULL REFERENCES events (id) ON DELETE CASCADE,
  rule     TEXT    NOT NULL,
  rule_set INTEGER NOT NULL,
  call     TEXT    NOT NULL UNIQUE,         -- call_<32 hex>, or <16 hex> before 0006
  app      TEXT    NOT NULL,                -- the called app, from the rule
  params   TEXT,                            -- the call's input; NULL when the map failed or hasn't run
  problems TEXT,                            -- the map's problems, set exactly when it failed
  state    TEXT    NOT NULL CHECK (state IN ('pending', 'paused', 'sending', 'delivered', 'failed')),
  attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),  -- attempts claimed
  due_at   INTEGER,                         -- Unix ms; when the next attempt may start
  reason   TEXT    CHECK (reason IN ('mapping_error', 'not_retryable', 'attempts_exhausted',
                                     'outcome_unknown', 'expired', 'rule_removed')),
  changes  INTEGER NOT NULL DEFAULT 0 CHECK (changes >= 0),
  CHECK (params IS NULL OR problems IS NULL),
  CHECK ((problems IS NOT NULL) = (reason IS 'mapping_error')),  -- IS: a NULL reason must fail it
  CHECK (state NOT IN ('sending', 'delivered') OR params IS NOT NULL),
  CHECK ((state = 'pending') = (due_at IS NOT NULL)),
  CHECK ((state = 'failed') = (reason IS NOT NULL)),
  CHECK (state NOT IN ('sending', 'delivered') OR attempts >= 1),
  PRIMARY KEY (event, rule),
  FOREIGN KEY (rule_set, rule) REFERENCES rules (revision, id)
) STRICT;

INSERT INTO deliveries_new (event, rule, rule_set, call, app, params, problems, state, attempts, due_at, reason, changes)
SELECT event, rule, rule_set, call, app, params, problems, state, attempts, due_at, reason, changes FROM deliveries;

DROP TABLE deliveries;
ALTER TABLE deliveries_new RENAME TO deliveries;

-- The indexes of 0006 and 0009, as they were.
CREATE INDEX deliveries_due ON deliveries (app, due_at) WHERE state = 'pending';
CREATE INDEX deliveries_first ON deliveries (app, due_at) WHERE state = 'pending' AND attempts = 0;
CREATE INDEX deliveries_sending ON deliveries (app) WHERE state = 'sending';
CREATE INDEX deliveries_by_app ON deliveries (app, event);
CREATE INDEX deliveries_by_rule ON deliveries (rule, event);
CREATE INDEX deliveries_failed ON deliveries (event) WHERE state = 'failed';
CREATE INDEX deliveries_retrying ON deliveries (event)
  WHERE (state = 'pending' AND attempts >= 1) OR (state = 'sending' AND attempts >= 2);
-- A paused rule's held deliveries, which a resume releases or a removal
-- fails.
CREATE INDEX deliveries_paused ON deliveries (rule) WHERE state = 'paused';

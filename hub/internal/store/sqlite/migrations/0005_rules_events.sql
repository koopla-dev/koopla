-- Rules, events and deliveries (ADR-0010 §8).
--
-- Every apply that changes the rule set stores a new revision of the whole
-- set; the active set is the highest revision. Every event is recorded with
-- the revision it was matched against, and each rule it matched is a
-- delivery: the call the rule makes for it. Events are kept for 7 days, as
-- calls are, unless a delivery is still pending.

CREATE TABLE rule_sets (
  revision   INTEGER PRIMARY KEY CHECK (revision >= 1),
  applied_at INTEGER NOT NULL,            -- Unix milliseconds, UTC
  applied_by TEXT    NOT NULL,            -- the token id of the principal
  commit_ref TEXT    NOT NULL DEFAULT ''  -- as the CLI sent it, such as main@4f2a91c
) STRICT;

CREATE TABLE rules (
  revision INTEGER NOT NULL REFERENCES rule_sets (revision),
  id       TEXT    NOT NULL,
  source   TEXT    NOT NULL,              -- the file's path in the repo, as the CLI sent it
  digest   TEXT    NOT NULL,              -- sha256:<hex> of document
  document TEXT    NOT NULL,              -- the rule, in the canonical form of ADR-0005 §2
  PRIMARY KEY (revision, id)
) STRICT;

CREATE TABLE events (
  id          TEXT    PRIMARY KEY,        -- evt_<ULID>
  app         TEXT    NOT NULL REFERENCES apps (app),
  event       TEXT    NOT NULL,           -- the name without the app id: order.paid
  version     TEXT    NOT NULL,           -- the manifest version checked against
  received_at INTEGER NOT NULL,
  payload     TEXT    NOT NULL,           -- as the app sent it, compacted
  problems    TEXT,                       -- a JSON array, set when the event broke the contract
  rule_set    INTEGER REFERENCES rule_sets (revision),  -- NULL when no set was active or the event broke the contract
  CHECK (problems IS NULL OR rule_set IS NULL)
) STRICT;

CREATE INDEX events_by_received ON events (received_at);

CREATE TABLE deliveries (
  event    TEXT    NOT NULL REFERENCES events (id) ON DELETE CASCADE,
  rule     TEXT    NOT NULL,
  rule_set INTEGER NOT NULL,
  call     TEXT    NOT NULL UNIQUE,       -- call_<16 hex>, the id in the calls table
  params   TEXT,                          -- the call's input; NULL when the map failed
  problems TEXT,                          -- the map's problems, set exactly when params is NULL
  state    TEXT    NOT NULL CHECK (state IN ('pending', 'done')),
  CHECK ((params IS NULL) = (problems IS NOT NULL)),
  CHECK (problems IS NULL OR state = 'done'),
  PRIMARY KEY (event, rule),
  FOREIGN KEY (rule_set, rule) REFERENCES rules (revision, id)
) STRICT;

CREATE INDEX deliveries_pending ON deliveries (event) WHERE state = 'pending';

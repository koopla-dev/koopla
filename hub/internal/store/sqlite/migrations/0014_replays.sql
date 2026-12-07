-- Replaying failed calls (ADR-0024 §8).
--
-- A replay moves failed deliveries back to pending as a new run of the same
-- call: the call id stays, attempts keep counting, and base is the attempts
-- the delivery had when it was replayed. The run, attempts - base, is what
-- the budget, the hold, the probe and the retrying status count.

CREATE TABLE replays (
  id        TEXT    PRIMARY KEY,           -- rpl_<ULID>
  at        INTEGER NOT NULL,              -- Unix ms
  actor     TEXT    NOT NULL CHECK (actor IN ('operator', 'app', 'hub')),
  token     TEXT,                          -- the token id; NULL for the hub
  against   TEXT    NOT NULL CHECK (against IN ('original', 'current')),
  selection TEXT    NOT NULL,              -- the ReplaySelection, as JSON
  count     INTEGER NOT NULL CHECK (count >= 1),
  CHECK ((actor = 'hub') = (token IS NULL))
) STRICT;

ALTER TABLE deliveries ADD COLUMN replay TEXT REFERENCES replays (id);  -- the latest replay
ALTER TABLE deliveries ADD COLUMN base INTEGER NOT NULL DEFAULT 0 CHECK (base >= 0 AND base <= attempts);
CREATE INDEX deliveries_by_replay ON deliveries (replay) WHERE replay IS NOT NULL;

-- ADR-0013's probe and ADR-0015's retrying set now count the run.
DROP INDEX deliveries_first;
CREATE INDEX deliveries_first ON deliveries (app, due_at) WHERE state = 'pending' AND attempts = base;
DROP INDEX deliveries_retrying;
CREATE INDEX deliveries_retrying ON deliveries (event)
  WHERE (state = 'pending' AND attempts > base) OR (state = 'sending' AND attempts > base + 1);

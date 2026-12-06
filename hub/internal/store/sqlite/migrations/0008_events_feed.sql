-- The Events feed (ADR-0015 §4, §8).
--
-- Every move of a delivery adds 1 to its changes, so of two copies of an
-- event's row, the one whose deliveries sum to more changes is newer. Each
-- filter of the list reads from an index whose order is the event id, so
-- it yields events newest first.

ALTER TABLE deliveries ADD COLUMN changes INTEGER NOT NULL DEFAULT 0 CHECK (changes >= 0);

-- Events from an app, and invalid events (status failed).
CREATE INDEX events_by_app ON events (app, id);
CREATE INDEX events_invalid ON events (id) WHERE problems IS NOT NULL;
-- Events that call an app, and events a rule matched.
CREATE INDEX deliveries_by_app ON deliveries (app, event);
CREATE INDEX deliveries_by_rule ON deliveries (rule, event);
-- Events with a failed or a retrying delivery: small sets.
CREATE INDEX deliveries_failed ON deliveries (event) WHERE state = 'failed';
CREATE INDEX deliveries_retrying ON deliveries (event)
  WHERE (state = 'pending' AND attempts >= 1) OR (state = 'sending' AND attempts >= 2);

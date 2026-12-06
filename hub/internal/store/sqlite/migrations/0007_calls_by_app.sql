-- The traffic read (ADR-0012 §1): each app's newest call is one seek per app,
-- not a scan of 7 days of log.

CREATE INDEX calls_by_app ON calls (app, started_at);

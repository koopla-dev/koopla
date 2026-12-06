-- The traffic read's rules (ADR-0012 §9): each active rule's newest call is
-- one seek per rule, not a scan of 7 days of log. Calls made for no rule
-- stay out of the index.

CREATE INDEX calls_by_rule ON calls (rule, started_at) WHERE rule IS NOT NULL;

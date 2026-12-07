-- Drafts of rules saved from the dashboard, and the rule as the CLI sent it
-- (ADR-0026 §9).
--
-- A draft never changes the active set: only an apply does, and an apply
-- deletes the drafts it lands. It has no foreign key to rules, since it
-- outlives the revision it was based on; whether it is stale is computed on
-- read.

ALTER TABLE rules ADD COLUMN sent TEXT;    -- the rule as the CLI sent it, compacted, key order kept; NULL before this migration

CREATE TABLE rule_drafts (
  rule     TEXT    PRIMARY KEY,            -- the rule id it edits or adds
  source   TEXT    NOT NULL,               -- the file it exports to
  base     TEXT,                           -- the digest of the active rule it was edited from; NULL for a new rule
  digest   TEXT    NOT NULL,               -- sha256:<hex> of the canonical document
  document TEXT    NOT NULL,               -- as the dashboard sent it, compacted, key order kept
  saved_at INTEGER NOT NULL,               -- Unix ms
  saved_by TEXT    NOT NULL                -- the token id
) STRICT;

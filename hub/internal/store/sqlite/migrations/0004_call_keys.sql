-- The key the hub signs its calls to apps with (ADR-0009 §8). It is the one
-- secret the hub stores as it is, because it signs with it: a copy of the
-- database can sign calls to the hub's apps.

CREATE TABLE call_keys (
  secret_key TEXT    PRIMARY KEY,          -- whsk_<base64 of the Ed25519 seed>
  created_at INTEGER NOT NULL              -- Unix milliseconds, UTC, as in 0001
) STRICT;

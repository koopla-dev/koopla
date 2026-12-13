-- Sign-in links (ADR-0036 §9): a one-time secret that signs the dashboard
-- in, once, within 60 seconds of created_at. Only its hash is stored, as for
-- tokens (0002). Creating a link deletes the expired ones.

CREATE TABLE sign_in_links (
  hash       TEXT    PRIMARY KEY,   -- sha256:<hex> of the secret
  created_at INTEGER NOT NULL,      -- Unix milliseconds, UTC, as in 0001
  expires_at INTEGER NOT NULL,
  used_at    INTEGER                -- set when the link signs in
) STRICT;

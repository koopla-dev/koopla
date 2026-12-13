-- OAuth grants for MCP servers (ADR-0034 §8). A server credential's kind
-- gains oauth: its sealed secret is the grant's JSON document, and the row
-- keeps beside it, in the clear, what Settings and the refresher's
-- schedule read without opening anything. None of it is secret.
--
-- server_credentials is rebuilt, as deliveries was in 0012, since SQLite
-- can't change a CHECK in place. Every bearer row is kept as it was.

CREATE TABLE server_credentials_new (
  token         TEXT    PRIMARY KEY REFERENCES tokens (id),
  kind          TEXT    NOT NULL CHECK (kind IN ('bearer', 'oauth')),
  origin        TEXT    NOT NULL,   -- scheme://host[:port] of the url it was given for
  key_id        TEXT    NOT NULL,   -- first 16 hex characters of the SHA-256 of the sealing key
  sealed        BLOB    NOT NULL,   -- 12-byte nonce, then the AES-256-GCM ciphertext and tag
  set_at        INTEGER NOT NULL,   -- Unix ms: when it was set or consented to
  issuer        TEXT,               -- oauth: the authorization server, for Settings
  expires_at    INTEGER,            -- oauth: Unix ms when the access token expires; NULL when the server didn't say
  refresh_at    INTEGER,            -- oauth: Unix ms when the refresher refreshes next; NULL when it won't
  failed_at     INTEGER,            -- oauth: Unix ms of the first refresh failure since the last success
  failure       TEXT    CHECK (failure IN ('refused', 'unreachable', 'no_refresh_token')),
  failure_error TEXT,               -- refused: the authorization server's error code
  CHECK ((kind = 'oauth') = (issuer IS NOT NULL)),
  CHECK ((failed_at IS NULL) = (failure IS NULL))
) STRICT;

INSERT INTO server_credentials_new (token, kind, origin, key_id, sealed, set_at)
  SELECT token, kind, origin, key_id, sealed, set_at FROM server_credentials;

DROP TABLE server_credentials;
ALTER TABLE server_credentials_new RENAME TO server_credentials;

-- The refresher reads the grants due by a time, and the earliest one.
CREATE INDEX server_credentials_by_refresh ON server_credentials (refresh_at) WHERE refresh_at IS NOT NULL;

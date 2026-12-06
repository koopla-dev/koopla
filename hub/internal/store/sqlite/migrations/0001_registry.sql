-- The app registry (ADR-0005 §5): every manifest version and each app's
-- current version and presence.

CREATE TABLE manifests (
  app          TEXT    NOT NULL,
  version      TEXT    NOT NULL,  -- the exact version string
  digest       TEXT    NOT NULL,  -- sha256:<hex> of document
  document     TEXT    NOT NULL,  -- the canonical manifest
  published_at INTEGER NOT NULL,  -- Unix milliseconds, UTC
  PRIMARY KEY (app, version)
) STRICT;

CREATE TABLE apps (
  app             TEXT    PRIMARY KEY,
  current_version TEXT    NOT NULL,
  last_seen_at    INTEGER NOT NULL,  -- Unix milliseconds, UTC
  FOREIGN KEY (app, current_version) REFERENCES manifests (app, version)
) STRICT;

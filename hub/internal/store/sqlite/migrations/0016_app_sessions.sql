-- WebSocket sessions and the session hold (ADR-0031 §4).
--
-- A websocket app is reachable exactly while it has a session. The hub keeps
-- its sessions in memory; the store keeps only whether the app has one, so
-- the due query and the claim can hold everything of a websocket app that
-- has none, first attempts included. The hub clears connected_at on every
-- start, since no session survives the process.

ALTER TABLE apps ADD COLUMN kind TEXT NOT NULL DEFAULT 'http'
  CHECK (kind IN ('http', 'websocket', 'mcp'));         -- the current manifest's transport kind
ALTER TABLE apps ADD COLUMN connected_at INTEGER;       -- Unix ms; when its open sessions began, NULL while it has none

UPDATE apps SET kind = coalesce((
  SELECT json_extract(m.document, '$.transport.kind') FROM manifests m
  WHERE m.app = apps.app AND m.version = apps.current_version), 'http');

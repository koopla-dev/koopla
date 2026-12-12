---
title: Not a WebSocket app
---

## Why it happens

Only an app whose current manifest has the `websocket` transport can open a connection to the hub. This app's has another transport, such as `http`, so the hub calls it at its URL instead. The hub refuses before upgrading the connection.

`GET /api/v1/apps/{app}/socket` answers `409` with the code `not_websocket` and the app id in `app`.

## What to try

- Check the app id in the URL. The dashboard's Apps page shows each app's transport.
- For a desktop app, set `"transport": { "kind": "websocket" }` in `koopla.json`, bump `version`, and connect again: `@koopla/sdk` publishes the new manifest before it opens the connection ([Desktop apps](/docs/desktop-apps/)).
- A web app takes its calls over HTTPS and opens no connection ([Web apps](/docs/web-apps/)).

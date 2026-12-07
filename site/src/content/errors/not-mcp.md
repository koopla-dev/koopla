---
title: Not an MCP app
---

## Why it happens

Only an MCP app's tools are synced. The app's current manifest has another transport, such as `http`, so there is no tool list to read. Its manifest changes only when the app publishes a new one.

`POST /api/v1/apps/{app}/sync` answers `409` with the code `not_mcp` and the app id in `app`.

## What to try

- Check the app id in the request. The dashboard's Apps page shows each app's transport.
- To update a web app's contract, publish a new manifest from the app: `@koopla/sdk` does it when the app connects, as in [Web apps](/docs/web-apps/).

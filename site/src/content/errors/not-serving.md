---
title: The app may not receive calls
---

## Why it happens

The hub doesn't call or sync an MCP app it may not call:

- a paired MCP server whose app token was revoked in Settings
- a stdio server the hub's MCP config no longer declares

The app's history stays. `POST /api/v1/apps/{app}/sync` answers `409` with the code `not_serving`, and a replay that reaches such an app records the call as refused with the same reason.

## What to try

- For an HTTP server, create a pairing code in the dashboard and run `koopla pair --mcp <address> --app <app>` again. It gets a new token.
- For a stdio server, add its entry back to the MCP config and restart the hub.
- [MCP servers](/docs/mcp-servers/) covers both.

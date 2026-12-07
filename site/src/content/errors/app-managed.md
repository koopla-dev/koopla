---
title: The hub runs this app
---

## Why it happens

The hub's MCP config, the file it reads with `--mcp-config`, declares an app with this id. The hub runs that stdio server itself, and only its operator changes it, by editing the file and restarting the hub. No pairing code can take the id over.

### In the CLI

`koopla pair --mcp` fails with `E-APP-MANAGED` and the app id. The pairing code isn't spent.

### From the hub

`POST /api/v1/pairings` answers `409` with the code `app_managed` and the app id in `app`.

## What to try

- Pair the server under another app id: run `koopla pair --mcp <address>` with another `--app`, or none to take the default from the host name.
- If the HTTP server should replace the stdio one, ask the hub's operator to remove the entry from the MCP config and restart the hub, then pair again.

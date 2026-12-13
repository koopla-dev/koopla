---
title: The sign-in didn't finish
---

## Why it happens

The hub started an OAuth sign-in for an MCP server, and it ended without access. The problem's `reason` says how:

- `denied`: the person signing in denied access at the authorization server
- `refused`: the authorization server answered with another error, which `error` names, or sent the browser back from another issuer
- `token_request_failed`: the hub couldn't trade the sign-in for a token
- `tools_unlisted`: the hub signed in, but the server didn't list its tools with that access, so the hub kept nothing
- `expired`: nobody finished the sign-in within 10 minutes, or the hub restarted meanwhile

### In the CLI

`koopla pair --mcp` fails with [`E-MCP-SIGN-IN`](/docs/errors/mcp-sign-in/). The pairing code isn't spent.

### From the hub

`POST /api/v1/pairings` answers `409` with the code `consent_failed` when `mcp.oauth.consent` names a sign-in that failed, expired, or that the hub doesn't know.

## What to try

- Run the pairing again with the same code, while it is still good. It starts a new sign-in.
- For `tools_unlisted`, sign in with an account that can use the server's tools.
- For `refused` and `token_request_failed`, check with whoever runs the server. [MCP servers](/docs/mcp-servers/) covers signing in.

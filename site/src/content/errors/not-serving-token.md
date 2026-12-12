---
title: Not the token the hub calls the server under
---

## Why it happens

The hub presents a bearer token to a paired MCP server under that app's serving token: its newest active app token with `actions:serve`. `PUT /api/v1/tokens/{id}/server-credential` named another token, such as a CI token, an older app token, or the token of an app that isn't a paired MCP server. It answers `409` with the code `not_serving_token`, and nothing was stored.

## What to try

- In the dashboard, Settings › Tokens shows **Set bearer token** on the serving token's row. Set it there.
- From the API, list the tokens with `GET /api/v1/tokens` and use the app's newest app token with `actions:serve`.
- [MCP servers](/docs/mcp-servers/) covers bearer tokens.

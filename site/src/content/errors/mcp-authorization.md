---
title: The MCP server needs a bearer token
---

## Why it happens

The hub lists an MCP server's tools itself, and the server answered `401` or `403`. Either it needs a bearer token and none was sent, or it refused the one `--bearer-stdin` sent. `koopla pair --mcp` asks for the token in a terminal, but this run couldn't ask: its input isn't a terminal, or it has `--json` or `--yes`.

The headline says which:

- **needs a bearer token:** the hub sent none (the problem's `reason` is `authorization`).
- **refused the bearer token:** the hub sent the one you gave, and the server said no (`authorization_refused`).

The pairing code isn't spent, so the same code works for the next try. The token is never printed, in any mode.

## What to try

Pipe the token in, with the same address, app and code:

```console
$ printf %s "$MCP_TOKEN" | npx koopla pair --mcp https://mailer.acme.internal/mcp --app mailer --code KPL-7Q4-M2X --bearer-stdin
```

- Or run `koopla pair --mcp` in a terminal, without `--json` or `--yes`, and it asks for the token when the server needs one.
- When the server refused the token, check it with whoever runs the server. Paste the token alone, without `Bearer ` in front.
- To change a paired server's token later, use Settings › Tokens in the dashboard, or pair it again. [MCP servers](/docs/mcp-servers/) covers bearer tokens.

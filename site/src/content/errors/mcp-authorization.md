---
title: The MCP server needs a sign-in or a bearer token
---

## Why it happens

The hub lists an MCP server's tools itself, and the server answered `401` or `403`. `koopla pair --mcp` asks how the hub should get in when it runs in a terminal, but this run couldn't ask, or the way in it was given didn't work. The headline says which:

- **needs a bearer token:** the hub sent none, and the server named no authorization server the hub can sign in to (the problem's `reason` is `authorization`). The run couldn't ask for a token: its input isn't a terminal, or it has `--json` or `--yes`.
- **needs a sign-in:** as above, but the server signs in at an authorization server the hub can use (`authorizationServer` names it). The run couldn't ask how the hub should sign in, and had neither `--oauth` nor `--bearer-stdin`.
- **refused the bearer token:** the hub sent the one you gave, and the server said no (`authorization_refused`).
- **The hub can't sign in to the MCP server:** with `--oauth`, or after answering yes to "Sign in with a browser?", the hub couldn't start a sign-in. The why says what it found (the hub's [`oauth_unavailable`](/docs/errors/oauth-unavailable/)): no OAuth details, details that aren't valid, no PKCE with `S256`, no way to register the hub, a registration refused, or an authorization server the hub couldn't reach.

The pairing code isn't spent, so the same code works for the next try. No token, code or state is printed, in any mode.

## What to try

When the server signs in at an authorization server, sign in with a browser. The address is printed on its own line, so it can be opened on any machine:

```console
$ npx koopla pair --mcp https://mailer.acme.internal/mcp --app mailer --code KPL-7Q4-M2X --oauth
```

Otherwise, or when the hub can't sign in, pipe a bearer token in, with the same address, app and code:

```console
$ printf %s "$MCP_TOKEN" | npx koopla pair --mcp https://mailer.acme.internal/mcp --app mailer --code KPL-7Q4-M2X --bearer-stdin
```

- Or run `koopla pair --mcp` in a terminal, without `--json` or `--yes`, and it asks: "Sign in with a browser?" when the server signs in somewhere, and for the token when you answer no or it doesn't.
- When the server refused the token, check it with whoever runs the server. Paste the token alone, without `Bearer ` in front.
- When the hub can't sign in, check with whoever runs the server. For an authorization server the hub couldn't reach, check that it answers from the machine the hub runs on.
- To change a paired server's token or sign in again later, use Settings › Tokens in the dashboard, or pair it again. [MCP servers](/docs/mcp-servers/) covers bearer tokens and signing in.

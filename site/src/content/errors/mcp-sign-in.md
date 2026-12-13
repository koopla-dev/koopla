---
title: The sign-in for an MCP server didn't finish
---

## Why it happens

`koopla pair --mcp` asked the hub to sign in to the server's authorization server, printed the sign-in address, and waited while someone opened it in a browser. The hub answered that the sign-in ended without access, so it paired nothing. The why says which:

- **You denied access:** the person signing in chose not to allow the hub (the problem's `reason` is `denied`).
- **The authorization server refused the sign-in:** it answered with an error, named in brackets when it gave one, such as `invalid_scope` (`refused`).
- **It didn't give the hub a token:** the hub couldn't trade the sign-in for an access token (`token_request_failed`).
- **The server didn't list its tools with that access:** the hub signed in, but the MCP server refused the new access token, so the hub kept nothing (`tools_unlisted`).
- **It wasn't finished within 10 minutes, or the hub restarted:** nobody finished the sign-in in time, or the hub forgot it when it restarted (`expired`). `koopla pair` also stops waiting when the sign-in's 10 minutes are up.

The pairing code isn't spent, so the same code works for the next try. No token, code or state is printed, in any mode: the sign-in address is printed on its own line only, since it carries the sign-in's state.

## What to try

Run the pairing again with the same code. `--oauth` signs in with a browser without asking first:

```console
$ npx koopla pair --mcp https://mailer.acme.internal/mcp --app mailer --code KPL-7Q4-M2X --oauth
```

- For a refused sign-in, or no token, check with whoever runs the server: the authorization server may not allow the hub, or the scopes it asks for.
- When the server didn't list its tools, sign in with an account that can use them.
- When it expired, open the address within 10 minutes. If the code has expired too, get a new one in Settings › Pairing.

[MCP servers](/docs/mcp-servers/#servers-that-need-a-sign-in) covers signing in, and [`consent_failed`](/docs/errors/consent-failed/) is the hub's problem behind this error.

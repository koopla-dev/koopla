---
title: A token crosses the network unencrypted
---

## Why it happens

The hub's address starts with `http://`, and the hub isn't on this machine. Every request carries a token, so anyone on the network between you and the hub could read it. The CLI warns and carries on: a warning never changes the exit code.

The warning names the token at risk:

- `koopla pair` sends the pairing code and gets the app token back. With `--mcp`, it may also send the MCP server's bearer token.
- `koopla test` sends the app or CI token.
- `koopla rules apply`, `rules rollback`, `rules pull`, `replay` and `audit verify` send the operator token, which can change every rule.

Addresses on this machine (`localhost`, `127.x.x.x`, `[::1]`) never warn. A bare host name such as `hub.acme.internal` already gets `https://`, so the warning only follows an explicit `http://` in `--hub`, `KOOPLA_HUB` or `.env.local`.

## What to try

On a network you trust, such as your own machine's container network, you can leave it. Otherwise serve the hub over HTTPS, for example behind a reverse proxy that terminates TLS, and use that address:

```console
$ npx koopla pair --hub https://hub.acme.internal
```

[Self-hosting](/docs/self-hosting/) shows how to put the hub behind TLS, and [security](/docs/security/) explains what each token can do.

---
title: After the sign-in, the browser goes to another hub address
---

## Why it happens

When the hub signs in to an MCP server with OAuth, the authorization server sends the browser back to the hub once the person has allowed it, at the hub's `--public-url` plus `/api/v1/oauth/callback`. `koopla pair --mcp` reached the hub at another address, so the browser may be sent somewhere it can't reach the hub. The warning names both: where the browser goes, then where `pair` reached the hub.

`127.0.0.1`, `localhost` and `[::1]` on the same port count as one address, so a hub on this machine reached as `localhost:7400` doesn't warn.

`pair` warns before the browser opens, and carries on: it can't tell whether the browser can reach that address. A browser on the hub's own machine, or one that is already tunnelled, is fine. A warning never changes the exit code. With `--json`, the warning is in `warnings`, with the redirect's address and the hub's.

## What to try

When the browser goes to the hub's own machine (`127.0.0.1`), open the sign-in address in a browser there, or tunnel to the hub from the machine your browser runs on, with the same port:

```console
$ ssh -L 7400:127.0.0.1:7400 hub.acme.internal
```

When the hub has an address browsers can reach, such as one behind a reverse proxy, start the hub with it. The address `pair` used is usually the right one:

```console
$ koopla-hub --public-url https://hub.acme.internal
```

Then run `koopla pair --mcp` again with the same code. [Self-hosting](/docs/self-hosting/#signing-in-to-mcp-servers) covers `--public-url`.

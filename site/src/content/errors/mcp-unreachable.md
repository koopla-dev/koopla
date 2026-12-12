---
title: The hub can't reach the MCP server
---

## Why it happens

The hub lists an MCP server's tools itself, from where it runs, not from your machine. The list failed, so nothing was published. The problem's `reason` says why, and its `detail` says it in words:

- the hub couldn't connect, or the connection broke before the server answered
- the TLS handshake failed
- the server took longer than the hub waits
- the server answered with an HTTP status other than 2xx
- the server answered 401 or 403: it needs a bearer token (`authorization`), or refused the one the hub sent (`authorization_refused`)
- the address answered, but not as an MCP server with tools
- the hub doesn't connect to that address: plain `http://` to another host, without `--allow-http-apps`
- a stdio server the hub runs isn't running, as between restarts
- the list has more pages or tools than the hub reads

### In the CLI

`koopla pair --mcp` fails with `E-MCP-UNREACHABLE` and the server's address. The pairing code isn't spent. A server that needs a bearer token is [`E-MCP-AUTHORIZATION`](/docs/errors/mcp-authorization/) instead, or a question in a terminal.

### From the hub

`POST /api/v1/pairings` and `POST /api/v1/apps/{app}/sync` answer `502` with the code `mcp_unreachable`. A sync that fails keeps the app's current version: a server that can't be reached hasn't lost its tools. `PUT /api/v1/tokens/{id}/server-credential` answers the same when the server can't be listed with the new token, and stores nothing.

## What to try

- Check that the server answers at that address from the machine the hub runs on. A hub in a container can't reach `localhost` on its host: see [Self-hosting](/docs/self-hosting/).
- For plain HTTP to another host, start the hub with `--allow-http-apps`.
- For a stdio server, read the hub's log: it logs the server's last lines of standard error when the server exits.
- Then run `koopla pair --mcp` again with the same code. [MCP servers](/docs/mcp-servers/) covers both kinds of server.

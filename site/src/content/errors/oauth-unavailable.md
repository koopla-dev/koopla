---
title: The hub can't sign in to the MCP server
---

## Why it happens

The MCP server needs an OAuth sign-in, and the hub signs in to its authorization server itself, from where it runs. Before anyone opens a browser, the hub finds the authorization server and registers itself there. That failed, so nothing was started and nothing was stored. The problem's `reason` says why:

- `no_metadata`: the server answered `401`, but the hub found no OAuth details for it: no protected resource metadata, none that names an authorization server, or no metadata at that authorization server
- `metadata_invalid`: the details don't hold together, such as metadata for another address, or an endpoint that is plain `http://` on another host. `detail` says which
- `no_pkce`: the authorization server doesn't offer PKCE with `S256`, and the hub won't sign in without it
- `no_registration`: the authorization server has no registration endpoint, and the hub only registers itself dynamically
- `registration_refused`: the authorization server refused to register the hub
- `unreachable`: the hub couldn't reach the authorization server, or it took longer than 10 seconds

`authorizationServer` names the authorization server when the hub got that far.

### In the CLI

`koopla pair --mcp` fails with [`E-MCP-AUTHORIZATION`](/docs/errors/mcp-authorization/). The pairing code isn't spent.

### From the hub

`POST /api/v1/pairings` with `mcp.oauth` and `POST /api/v1/tokens/{id}/consents` answer `502` with the code `oauth_unavailable`.

## What to try

- If the server also takes a bearer token, give the hub one instead: pipe it to `koopla pair --mcp … --bearer-stdin`, or use **Set bearer token** in Settings.
- For `unreachable`, check that the authorization server answers from the machine the hub runs on.
- For the others, check with whoever runs the server. [MCP servers](/docs/mcp-servers/) covers what the hub needs from an authorization server.

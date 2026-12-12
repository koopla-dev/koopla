---
title: The server credential is invalid
---

## Why it happens

`PUT /api/v1/tokens/{id}/server-credential` takes `{"bearer": "<token>"}`, and the body broke `ServerCredentialRequest` in `hub-api.schema.json`. A bearer token is 1 to 4,096 visible ASCII characters with no spaces, so no line break can reach a header, and is sent without `Bearer ` in front.

The hub answers `422` with the code `server_credential_invalid`. Its `problems` say where the body is wrong, never what the token was. Nothing was stored.

## What to try

- Send the token alone, trimmed of spaces and line breaks.
- Leave out any other member: the body has only `bearer`.
- [MCP servers](/docs/mcp-servers/) covers bearer tokens.

---
title: No app or CI token has that id
---

## Why it happens

The operator tried to revoke a token with `DELETE /api/v1/tokens/{id}`, and the hub has no app or CI token with that id. It answers `404`.

Token ids look like `tok_5d1c0b7e9a2f4c11`. They aren't the token's prefix (`kpl_live_3f9a`) or its secret. The operator token and dashboard sessions have ids too, but they can't be revoked this way, so their ids also get this answer.

Revoking a token that is already revoked isn't an error: the hub answers `204` and changes nothing.

## What to try

- List the active tokens with `GET /api/v1/tokens` and take the `id` from there. The dashboard's Settings › Pairing shows the same list, with each token's prefix.
- Check that you're talking to the hub that issued the token. Each hub has its own tokens.
- To replace the operator token, restart the hub with `--reset-operator-token`. See [self-hosting](/docs/self-hosting/).

---
title: The hub doesn't accept the token
---

## Why it happens

Every API endpoint except `POST /api/v1/pairings` needs a credential: a token in `Authorization: Bearer <token>`, or the dashboard's session cookie. The hub answers `401` with the code `unauthenticated` and a `WWW-Authenticate: Bearer` header when the credential is missing, malformed, unknown, revoked or expired. It doesn't say which: that would only help someone guessing tokens.

Who sees it, and how:

- **The CLI** names the token it sent and where it came from: [`E-OPERATOR-TOKEN-INVALID`](/docs/errors/operator-token-invalid/) for `rules`, `replay` and `audit verify`, and [`E-TOKEN-INVALID`](/docs/errors/token-invalid/) for `koopla test`.
- **An app on the SDK** gets an `UnauthenticatedError` from `connect()` or `publish()`. A `401` on the heartbeat stops it, and the SDK logs that the token was revoked.
- **The dashboard** gets it when its session has ended. Sign in again.

## What to try

- Check that the header reads `Authorization: Bearer <token>`, with the whole token.
- An app whose token was revoked pairs again, which writes a new `KOOPLA_TOKEN` to `.env.local`:

  ```console
  $ npx koopla pair
  ```

- Check that the token is for this hub. A token from another hub, or from before the hub's database was reset, is unknown here.

See [security](/docs/security/) for the kinds of token and what each may do.

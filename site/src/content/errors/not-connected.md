---
title: The app isn't connected to its hub
---

## Why it happens

An app on the SDK serves a call only once it's connected: it has published its manifest and fetched the hub's call keys, which it needs to check the call's signature. When a call arrives first, the SDK connects then. If that fails, it answers `503` with the code `not_connected`, runs nothing, and logs `Can't connect to the hub, so a call was refused with 503` with the reason.

The reason is the same as `connect()` would throw:

- the hub can't be reached from the app (`hub_unreachable`)
- the token is missing or revoked ([`unauthenticated`](/docs/errors/unauthenticated/))
- `koopla.json` is invalid or doesn't match the code ([`manifest_invalid`](/docs/errors/manifest-invalid/), [`W-MANIFEST-MISMATCH`](/docs/errors/manifest-mismatch/))
- the version is already published with another manifest ([`version_conflict`](/docs/errors/version-conflict/))

The hub records the attempt as `unreachable` with HTTP status 503, and retries it as the rule's `retry` allows, whether or not the action is idempotent.

## What to try

- Read the app's log for the error after `Can't connect to the hub`, and fix that.
- Check `KOOPLA_HUB` and `KOOPLA_TOKEN` in the app's environment. On a host such as Vercel they must be set there, not only in `.env.local`.
- Connect when the app starts, so a problem shows before the first call: `app.connect().catch(log)`. See [web apps](/docs/web-apps/).

---
title: The call's signature doesn't verify
---

## Why it happens

The hub signs every call it sends, and an app on the SDK checks the signature before it reads the body. When the check fails, the SDK answers `401` with the code `signature_invalid` and runs nothing. The problem's `reason` says why:

| `reason`                | What it means                                                                     |
| ----------------------- | --------------------------------------------------------------------------------- |
| `missing_header`        | `webhook-id`, `webhook-timestamp` or `webhook-signature` is missing or empty      |
| `invalid_timestamp`     | `webhook-timestamp` isn't whole seconds since the Unix epoch                      |
| `timestamp_too_old`     | the timestamp is more than 5 minutes behind the app's clock                       |
| `timestamp_too_new`     | the timestamp is more than 5 minutes ahead of the app's clock                     |
| `no_matching_signature` | no signature verifies with the hub's keys, for this app's id, over the exact body |

On `no_matching_signature` the SDK fetches the hub's keys again, once, and checks again.

The hub records the attempt as `unreachable` with HTTP status 401, and retries it as the rule's `retry` allows.

## What to try

- `missing_header`: a proxy or a platform in front of the app drops the `webhook-*` headers. Let them through.
- `timestamp_too_old` or `timestamp_too_new`: the app's or the hub's clock is wrong. Run NTP on both.
- `no_matching_signature`:
  - Something changed the body before the SDK read it. In Express, mount `expressHandler` before `express.json()` or any other body parser.
  - The app is paired with another hub than the one calling it. Check `KOOPLA_HUB`, then pair again with `npx koopla pair`.
  - `app` in `koopla.json` differs from the app the hub calls: the signature covers the app's id.

See [security](/docs/security/) for how calls are signed.

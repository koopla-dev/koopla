---
title: Event is invalid
---

## Why it happens

The hub answers `422` with `event_invalid` to `POST /api/v1/apps/{app}/events` in two cases:

- **The message breaks the event message schema** of the Koopla spec, for example it has no `event` member. The hub didn't record it. The problem has no `id`.
- **The event breaks the app's contract:** the app's current manifest on the hub declares no such event, or the payload breaks the event's payload schema. The hub recorded the event with its problems, so it shows on the Events page, but it matched no rule. The problem's `id` is the event's id.

Either way `problems` lists what is wrong. Each item's `at` points into the message: `/event` for an undeclared event, `/payload/...` for a field of the payload.

### With the SDK

`publish()` checks the payload against the event's schema in your code and against `koopla.json` before it sends anything, and throws `PayloadInvalidError` (`payload_invalid`) when either refuses it. When the hub refuses it, the SDK throws the same error, with the event's `id` when the hub recorded it. That usually means the hub's current manifest for the app isn't the `koopla.json` this process published, such as when another instance of the app published a newer version.

## What to try

- Read `problems` and fix the payload, or the field the `at` pointer names.
- If the event or field is new, run `koopla init` to update `koopla.json`, then restart or deploy the app so it publishes the new manifest.
- Make sure every running instance of the app serves the same version.

See [Manifest](/docs/manifest/) and [Web apps](/docs/web-apps/).

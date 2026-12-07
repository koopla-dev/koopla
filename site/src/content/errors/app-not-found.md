---
title: The hub has no app with that id
---

## Why it happens

The request names an app, and no app with that id has published a manifest to this hub. The hub answers `404`, with the id in the problem's `app` member.

You can get it from:

- reading an app: `GET /api/v1/apps/{app}` and its `manifests`, `check` and `compare` paths
- an app's own requests, such as its heartbeat or `POST /api/v1/apps/{app}/events`
- creating a CI token for an app, with `POST /api/v1/tokens`
- pinning a rule to a version of an app

The id is the `app` field in `koopla.json`: lowercase letters, digits and hyphens.

## What to try

- Check the spelling against the app's `koopla.json`, and check you're on the right hub. `GET /api/v1/apps` lists the apps it has.
- If the app has never connected, pair it first with `koopla pair`, or start it so the SDK publishes its manifest.
- An app using the SDK handles this itself: when a heartbeat gets `app_not_found`, it publishes `koopla.json` again on its next call or publish.

When `koopla rules apply` refuses a rule because it names an unknown app, `app_not_found` is a problem inside [`rules_invalid`](/docs/errors/rules-invalid/), pointing at `/on` or `/call`, not this error.

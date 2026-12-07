---
title: The app has no such version
---

## Why it happens

The app exists on this hub, but it never published the version the request names. The hub answers `404`, with the app and the version in the problem's `app` and `version` members.

You can get it from:

- reading one version: `GET /api/v1/apps/{app}/manifests/{version}`
- comparing two versions on the Contracts page, or with `GET /api/v1/apps/{app}/compare?from=…&to=…`
- pinning a rule to a version of an app

## What to try

- List the versions the hub has with `GET /api/v1/apps/{app}/manifests`, and use one of those.
- If the version is only in your `koopla.json` so far, publish it first: start the app, or run `koopla pair`.
- An app id the hub doesn't know gets [`app_not_found`](/docs/errors/app-not-found/) instead.

See [contracts](/docs/contracts/) for how the hub keeps versions.

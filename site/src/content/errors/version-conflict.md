---
title: This version is already published with a different manifest
---

## Why it happens

The hub keeps every version of an app's manifest, and a published version never changes. The manifest you sent has the same `app` and `version` as one the hub has, but different content. Even a changed description counts.

- **`koopla pair`** stops before the token is created: `The hub already has shop@2.4.1, and it's different`. The code isn't spent.
- **`koopla test`** sees it coming: the hub has this version, and `koopla.json` differs from it. A deploy would fail, so the test fails with exit code 1.
- **An app using the SDK** gets a `VersionConflictError` (code `version_conflict`) from `connect()`.
- **An API client** gets `409` with the code `version_conflict`, and the `app` and `version` it hit, from `POST /api/v1/manifests` or `POST /api/v1/pairings`.

A common cause is `KOOPLA_APP_URL`: the SDK puts it in `transport.url`, so a different value changes the manifest.

## What to try

Bump `version` in `koopla.json`, then run the command again. When the change breaks something, `koopla test` names the version to use:

```console
$ npx koopla test
```

Use a new major version for breaking changes. `koopla init` warns with [`W-VERSION-UNCHANGED`](/docs/errors/version-unchanged/) when it changes the file and the version stays. See [contracts](/docs/contracts/).

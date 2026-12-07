---
title: Manifest is invalid
---

## Why it happens

`koopla.json` isn't JSON, or it breaks a rule of the Koopla spec: a missing field, a version that isn't semver, a `$ref` that names nothing. The CLI, the SDK and the hub run the same checker, so they agree on what is wrong.

### In the CLI

`koopla init`, `koopla pair` and `koopla test` check `koopla.json` before they use it. Init never merges into a file it can't read, and pair and test send nothing. Each problem is listed with its place in the file:

```console
  ✕ koopla.json isn't a valid manifest
    init only merges into a koopla.json it can read. Nothing was changed.

    · /group    must be at most 40 characters
    · /version  must be a semver version, such as 1.2.0
```

A file that isn't JSON shows the line and column instead. When the hub refuses a manifest the CLI accepted, the headline is "The hub refused koopla.json". After `koopla pair`, the pairing code isn't spent. In `--json` output, `error.problems` holds the checker's problems as `code`, `at` and `message`.

### From the hub

`POST /api/v1/manifests`, `POST /api/v1/manifests/check` and `POST /api/v1/pairings` answer `422` with `code` `manifest_invalid` and the same `problems` array. Nothing is stored. `@koopla/sdk`'s `connect()` throws `ManifestInvalidError` with these problems.

## What to try

- Fix each problem at its `at` pointer, then run the command again. [The manifest](/docs/manifest/) describes every field.
- If the file isn't JSON and you'd rather start over: `mv koopla.json koopla.old.json && npx koopla init`.
- Re-run `npx koopla init` after a fix: it rebuilds the schemas from your types and keeps what you edited by hand.

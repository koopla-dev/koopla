---
title: No koopla.json here
---

## Why it happens

`koopla pair` and `koopla test` both start from the app's `koopla.json`, and they look for it only in the current folder. They don't search parent or child folders. So the command stopped before it sent anything to a hub.

You see this when you run the command from the wrong folder, such as a monorepo's root, or before the app has a manifest at all.

## What to try

- If the app has no manifest yet, describe it first:

  ```console
  $ npx koopla init
  ```

- If it has one, `cd` into the folder that holds `koopla.json` and run the command again.
- In CI, set the step's `working-directory` to the app's folder. In a monorepo, run `koopla test` once per app, each with its own token.

An app with only `koopla.yaml` gets [`E-MANIFEST-YAML`](/docs/errors/manifest-yaml/) instead: the SDK reads only `koopla.json`. See [the manifest](/docs/manifest/) for what the file holds.

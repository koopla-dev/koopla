---
title: The app has koopla.yaml
---

## Why it happens

The app has a `koopla.yaml` or `koopla.yml` and no `koopla.json`. `@koopla/sdk` reads and publishes `koopla.json` only, so a YAML manifest would never reach the hub.

The commands that read the manifest stop instead of guessing:

- `koopla init` won't write a second manifest beside the YAML one.
- `koopla pair` has no `koopla.json` to publish.
- `koopla test` has no `koopla.json` to check.

Nothing is written or sent.

## What to try

Convert the file to JSON as `koopla.json`, delete the YAML file, then run the command again. The fields are the same in both: see [the manifest](/docs/manifest/).

Or start over and let init write `koopla.json` from the code. Keep the old file aside to copy anything you wrote by hand:

```console
$ mv koopla.yaml koopla.old.yaml && npx koopla init
```

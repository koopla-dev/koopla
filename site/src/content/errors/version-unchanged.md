---
title: The version didn't change
---

## Why it happens

`koopla init` changed `koopla.json`, and `version` is the same as before. Init never bumps `version`: it can't know which versions a hub already has.

A hub keeps every version it was sent, and a version never changes. If a hub already has this version with the old document, the app's next publish is refused with [`version_conflict`](/docs/errors/version-conflict/).

```console
! koopla.json changes, and version is still 0.1.0
    If a hub already has 0.1.0, bump version: a major bump if it breaks callers.
```

Init prints this on a later run whose plan changes `koopla.json`, with or without `--dry-run`. A first run doesn't print it.

## What to try

If this version was never published to a hub, ignore the warning.

Otherwise, bump `version` in `koopla.json` by hand:

- a minor bump for a change that breaks no caller, such as a new action
- a major bump for a breaking change: a removed or renamed action, event or field, or an input that got stricter

`koopla test` tells you whether a change breaks the rules that use this app. See [contracts](/docs/contracts/).

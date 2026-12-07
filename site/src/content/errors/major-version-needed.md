---
title: A new major version is needed
---

## Why it happens

`koopla test` found a breaking change, such as a removed field or a changed type, that no rule on the hub uses. So no rule breaks and the check passes with exit code 0. But apps and callers outside the hub's rules may still rely on the old contract, and the version's major number isn't above the live one's.

```console
$ npx koopla test
…
! 1 breaking change needs a new major version  3.1.0 → 4.0.0
    No rule uses it, but other apps may. Set version to 4.0.0 in koopla.json.
```

The suggested version is the live major version plus one, `.0.0`. With `--format github`, each such change shows as a warning on its line in `koopla.json`.

## What to try

- Set `version` in `koopla.json` to the version the warning names, then run `koopla test` again. The warning goes away once the major version is above the live one.
- Or make the change safe: keep the old field beside the new one, so the change no longer breaks anything.

```console
$ npx koopla test
```

See [Contracts](/docs/contracts/) for which changes break, and [`koopla test`](/docs/cli/test/).

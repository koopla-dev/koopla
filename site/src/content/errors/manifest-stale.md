---
title: An entry has no code behind it
---

## Why it happens

`koopla.json` keeps an action or event that `koopla init` can't trace to the code. Its route may have been deleted, its server action renamed, or its `app.action` removed. Other apps can still call that action or wait for that event, and it will fail or never come.

Init can be wrong: a route built at runtime, for example, is invisible to it. So it never removes the entry without asking.

- Asked, it offers the entry unchosen, marked `only in koopla.json`. Pressing Enter removes it, and the plan shows `- refund_order  action · no code found`.
- With `--yes`, it keeps every entry, and warns:

```console
! koopla.json keeps refund_order, and init can't find its code
    Remove it with npx koopla init, or restore its code.
```

Naming the entry in `--actions` or `--events` keeps it too, with the same warning.

## What to try

- If the code is really gone, run `npx koopla init` without `--yes` and leave the entry unchosen. Removing an action other apps use is a breaking change: bump the major `version` in `koopla.json`.
- If the code moved, restore it or declare it with `app.action` or `app.event` under the same name.
- If init simply can't see it, choose the entry to keep it. The warning stays on every run.

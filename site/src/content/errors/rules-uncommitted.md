---
title: Rules aren't committed
---

## Why it happens

`koopla rules apply` asks git about the rules folder before it plans. The folder has changes git hasn't committed: an edited, new or deleted rule file. The hub would run rules that aren't in git, and the plan's commit reads `main@4f2a91c-dirty`, so the audit log can't point at the exact files.

```console
! rules/ has changes that aren't committed
    Commit them first, so the hub runs what's in git. Fine for a local hub.
```

This is a warning. The apply goes on as usual, and the exit code doesn't change. In `--json` it is in `warnings` with the code `W-RULES-UNCOMMITTED` and the `folder`.

## What to try

On a local hub, while you try rules out, you can go on.

For a shared hub, answer no, commit, and apply again:

```console
$ git add rules/
$ git commit -m "Add notify-on-refund"
$ npx koopla rules apply rules/
```

Run `git status rules/` to see what isn't committed. See [rules](/docs/rules/).

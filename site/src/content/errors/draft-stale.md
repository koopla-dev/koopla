---
title: Draft is out of date
---

## Why it happens

A draft is a rule edit saved in the dashboard. It remembers which version of the rule it was edited from. Since then an apply changed or removed that rule in git, or a draft of a new rule now shares its id with a rule git has. Writing the draft would undo that apply, so it waits for you to decide.

### In the CLI

`koopla rules pull` skips the draft and warns, with the reason:

```console
! 1 draft is out of date, so it wasn't written
  ! old-digest         removed in git after it was saved
    Keep or discard it: http://localhost:7400/rules?filter=drafts
```

It never fails the run, and the file isn't touched. In `--json` each one is a `W-DRAFT-STALE` warning with the `rule` and its `url`.

### Over the API

`PUT /api/v1/rule-drafts/{rule}` answers `409` with `draft_stale` when `base` isn't the active rule's digest any more. The body's `digest` is the active rule's digest now, or `null` when the rule was removed. The dashboard shows this as "changed in git while you were editing".

## What to try

Open the link, which lists the drafts on the dashboard's Rules page, and settle each one from its draft bar:

- **Changed in git:** Keep my version saves the draft again on top of what runs now.
- **Removed in git:** Save as a new rule keeps it, to be added back by the next apply.
- **Id taken:** Rename… gives the new rule another id.
- **Discard draft** drops it in every case.

Then run `koopla rules pull` again.

An API client saves again with `base` set to the returned `digest`, or `null` to keep it as a new rule.

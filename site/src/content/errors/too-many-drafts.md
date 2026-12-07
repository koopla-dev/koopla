---
title: Too many drafts
---

## Why it happens

The hub holds at most 1,000 dashboard drafts, one per rule id. Saving a draft for a rule that has none yet would pass that limit, so `PUT /api/v1/rule-drafts/{rule}` answered `409` with `too_many_drafts`, and nothing was saved. Saving again over an existing draft still works.

Drafts pile up when they're saved and never reach git. A draft goes away when an apply lands it or someone discards it. `koopla rules pull` writes drafts into files but doesn't delete them.

In the dashboard, the edit bar says: "This hub already holds 1,000 drafts. Discard some, then save."

## What to try

- Get the drafts you want to keep into git, then apply. The apply removes each draft it lands:

```console
$ npx koopla rules pull
$ git commit -am "Rules from the dashboard"
$ npx koopla rules apply rules/
```

- Discard the rest in the dashboard: open Rules with the Drafts filter and use Discard draft on each. Over the API, `DELETE /api/v1/rule-drafts/{rule}`.

Then save again. See [`koopla rules pull`](/docs/cli/rules-pull/).

---
title: Contracts kept changing
---

## Why it happens

The hub checks rules against each app's current contract. If an app publishes a new manifest between the check and the write, the check is out of date, so the hub refuses the write.

`koopla rules apply` and `rules rollback` handle this on their own. They check again and resend, up to 3 times in all:

```console
↻ An app published a new contract during the check, checking again (2 of 3)
```

If the new contract breaks a rule, the run stops with [`E-RULES-INVALID`](/docs/errors/rules-invalid/). If the plan itself changed, it stops with [`E-RULES-CHANGED`](/docs/errors/rules-changed/). The CLI shows `E-CONTRACTS-CHANGED` only when an app published on every attempt. Nothing was applied.

Over the API, `PUT /api/v1/rules` answers `409` with `contracts_changed`. So do resuming a rule (`POST /api/v1/rules/{rule}/resume`) and pinning one (`PUT /api/v1/rules/{rule}/pins/{app}`) when a contract they checked changed before the write.

## What to try

Wait until the apps settle, for example until a deploy finishes, then run it again:

```console
$ npx koopla rules apply rules/
```

If it keeps happening, look for an app that publishes on every start, such as one restarting in a loop. Each publish shows on the dashboard. An API client plans again and resends. For resume or pin, try the button again in the dashboard.

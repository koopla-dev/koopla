---
title: Rule not found
---

## Why it happens

Pausing, resuming, pinning and unpinning act on a rule the hub runs now. The rule id in the path isn't in the active rule set, so the hub answered `404` with `rule_not_found` and the `rule`. It comes from:

- `POST /api/v1/rules/{rule}/pause` and `/resume`;
- `PUT` and `DELETE /api/v1/rules/{rule}/pins/{app}`.

Most often the rule was there a moment ago: an apply or a rollback removed it, or renamed it, which is a removal and an add. A removed rule loses its pauses and pins, and the events it held fail as `rule_removed`. A hub with no rules applied yet has no rule at all.

In the dashboard, the Rules and Contracts pages show the rule as removed and refresh the list.

## What to try

- Reload the Rules page, or call `GET /api/v1/rules`, to see the rules the hub runs now.
- Check the id in the path, including its case. It is the `rule` field of the rule file, not the file name.
- If the rule should still run, add it back to your rules folder and apply:

```console
$ npx koopla rules apply rules/
```

A dashboard draft of a removed rule is out of date: see [`draft-stale`](/docs/errors/draft-stale/).

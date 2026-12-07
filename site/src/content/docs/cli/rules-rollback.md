Run `koopla rules rollback` when the last apply made things worse and you need the previous rules back now. It reads no files: it asks the hub for the rule set that ran before the active one, checks it against today's contracts, shows the plan and asks. The rollback is a new revision, logged in the audit log like an apply.

It needs the operator token in `KOOPLA_OPERATOR_TOKEN`, as [`koopla rules apply`](/docs/cli/rules-apply/) does.

## Examples

Roll back the hub on this machine:

```console
$ npx koopla rules rollback
```

Roll back a hub somewhere else:

```console
$ npx koopla rules rollback --hub https://hub.example.com
```

## What it prints

```console
$ npx koopla rules rollback

✓ Found the previous set on hub.local  main@1d0e9aa · applied 2 days ago
✓ Every mapping matches · 8 apps checked

  Plan for hub.local · back to main@1d0e9aa

  + old-weekly-digest    shop.week.closed → mailer.send_digest
  ~ invoice-on-order     drops map.lines
  ~ notes-to-crm         retry.attempts 5 → 3
  - notify-on-refund     not in the previous set · last ran 3 minutes ago

  1 to add · 2 to change · 1 to remove · 10 unchanged

› Roll back hub.local? (y/N) yes

✓ Rolled back in 0.3s · no events dropped
  ✓ old-weekly-digest    live
  ✓ invoice-on-order     updated · the next event uses the new mapping
  ✓ notes-to-crm         updated
  ✓ notify-on-refund     removed · no queued calls

  hub.local now runs main@1d0e9aa's rules, and git still has the newer ones.
  Revert them in git, or the next rules apply brings them back.

Logged in the audit log as the operator · undo with npx koopla rules rollback
```

The previous set is named by its commit, by its revision when it was applied without one, or as `no rules` when the last apply was the first. Rolling back from the first apply removes every rule. Running it again rolls back the rollback.

The hub restores the whole set or nothing. If a rule in the previous set no longer matches today's contracts, nothing changes and the run fails with [`E-RULES-INVALID`](/docs/errors/rules-invalid/). Fix the rule in git and apply instead.

:::note
A rollback leaves git and the hub different. Revert the commit in git too, or the next `koopla rules apply` puts the newer rules back.
:::

### Exit codes

- **0:** rolled back, or you answered no.
- **1:** nothing has been applied yet ([`E-NOTHING-TO-ROLL-BACK`](/docs/errors/nothing-to-roll-back/)), the previous set breaks with today's contracts ([`E-RULES-INVALID`](/docs/errors/rules-invalid/)), someone applied rules meanwhile ([`E-RULES-CHANGED`](/docs/errors/rules-changed/)), apps kept publishing ([`E-CONTRACTS-CHANGED`](/docs/errors/contracts-changed/)), or the operator token is missing or refused.
- **2:** no terminal to ask in and no `--yes` ([`E-NEEDS-ANSWER`](/docs/errors/needs-answer/)).
- **3:** the hub can't be reached, or didn't answer in time ([`E-HUB-UNREACHABLE`](/docs/errors/hub-unreachable/)). The rollback may have landed. Running it again would then plan a return to the newer set, so answer no if the plan shows that.

### JSON

With `--json --yes`, the result names the revision it `restores`, its `commit`, `based_on`, the new `revision`, `applied`, the counts and each rule that changes, as `rules apply` does without `source`:

```json
{
  "ok": true,
  "hub": { "url": "http://localhost:7400", "name": "hub.local" },
  "restores": 1,
  "commit": "main@1d0e9aa",
  "based_on": 2,
  "revision": 3,
  "applied": true,
  "counts": { "added": 1, "changed": 2, "removed": 1, "unchanged": 10 },
  "rules": [
    {
      "rule": "old-weekly-digest",
      "change": "added",
      "from": "shop@1.0.0",
      "to": "mailer@1.0.0",
      "changes": []
    }
  ],
  "warnings": [],
  "next": []
}
```

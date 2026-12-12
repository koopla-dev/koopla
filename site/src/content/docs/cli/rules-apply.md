Run `koopla rules apply` to make the hub run the rules in your git repository. It reads every rule file in the folder, asks the hub to check each mapping against the live contracts, shows the plan, and changes nothing until you say yes. The folder is the whole set: a rule the hub runs that isn't in the folder is removed.

It needs the operator token in `KOOPLA_OPERATOR_TOKEN`, from the environment or `.env.local`, or on the [local daemon](/docs/local-daemon/) from its `operator-token` file. The hub prints that token once, the first time it starts. See [rules](/docs/rules/) for what goes in a rule file.

## Examples

Apply the `rules/` folder to the hub on this machine, at `http://localhost:7400`:

```console
$ export KOOPLA_OPERATOR_TOKEN=kpl_op_…
$ npx koopla rules apply
```

Apply another folder:

```console
$ npx koopla rules apply ../rules
```

Apply to a hub somewhere else. Without `--hub`, the address comes from `KOOPLA_HUB`, then `.env.local`, then `http://localhost:7400`:

```console
$ npx koopla rules apply rules/ --hub https://hub.example.com
```

Apply without the question, and read the result as JSON:

```console
$ npx koopla rules apply rules/ --yes --json
```

## What it prints

```console
$ npx koopla rules apply

✓ Read 13 rule files from rules/
✓ Every mapping matches · 8 apps checked

  Plan for hub.local · main@4f2a91c

  + notify-on-refund     shop.refund.created → mailer.send_email
  ~ invoice-on-order     adds map.lines
  ~ notes-to-crm         retry.attempts 3 → 5
  - old-weekly-digest    no longer in rules/ · last ran 41 days ago

  1 to add · 2 to change · 1 to remove · 10 unchanged

› Apply to hub.local? (y/N) yes

✓ Applied in 0.3s · no events dropped
  ✓ notify-on-refund     live
  ✓ invoice-on-order     updated · the next event uses the new mapping
  ✓ notes-to-crm         updated
  ✓ old-weekly-digest    removed · no queued calls

Logged in the audit log as the operator · undo with npx koopla rules rollback
```

The plan's header names the hub and the commit it applies from, such as `main@4f2a91c`. It ends in `-dirty` when the folder has changes git hasn't committed, with the warning [`W-RULES-UNCOMMITTED`](/docs/errors/rules-uncommitted/), and reads `not in git` outside a repository. `+` adds a rule, `~` changes one and `-` removes one. A paused rule stays paused unless the apply changes it, and the plan marks it with `!`. A paused rule whose mapping no longer matches doesn't stop the apply.

When the hub already runs these rules, nothing is asked:

```console
✓ No changes · hub.local already runs these 13 rules
```

Answering no prints `Nothing applied` and exits 0. Every apply that changes something is a new revision of the rule set, recorded in the audit log, and [`koopla rules rollback`](/docs/cli/rules-rollback/) undoes it.

### Exit codes

- **0:** applied, no changes, or you answered no.
- **1:** a file can't be read ([`E-RULE-SYNTAX`](/docs/errors/rule-syntax/)), a rule doesn't check ([`E-RULES-INVALID`](/docs/errors/rules-invalid/)), the rules or the contracts changed during the apply ([`E-RULES-CHANGED`](/docs/errors/rules-changed/), [`E-CONTRACTS-CHANGED`](/docs/errors/contracts-changed/)), the operator token is missing or refused ([`E-OPERATOR-TOKEN-MISSING`](/docs/errors/operator-token-missing/), [`E-OPERATOR-TOKEN-INVALID`](/docs/errors/operator-token-invalid/)), or the hub failed ([`E-HUB-ERROR`](/docs/errors/hub-error/)).
- **2:** the folder isn't one ([`E-BAD-ARGUMENT`](/docs/errors/bad-argument/)), or there is no terminal to ask in and no `--yes` ([`E-NEEDS-ANSWER`](/docs/errors/needs-answer/)).
- **3:** the hub can't be reached, or didn't answer the apply in time ([`E-HUB-UNREACHABLE`](/docs/errors/hub-unreachable/)). After a timeout, run it again: the plan shows whether the rules were applied.

### JSON

With `--json` it never asks, so it needs `--yes` to apply. The result has the hub, the folder, the commit, `based_on` (the revision the plan was made against), `revision` (the one active after it), `applied`, the counts, and one entry per rule that changes:

```json
{
  "ok": true,
  "hub": { "url": "http://localhost:7400", "name": "hub.local" },
  "folder": "rules",
  "commit": "main@4f2a91c",
  "based_on": 1,
  "revision": 2,
  "applied": true,
  "counts": { "added": 1, "changed": 2, "removed": 1, "unchanged": 10 },
  "rules": [
    {
      "rule": "notes-to-crm",
      "change": "changed",
      "source": "rules/notes-to-crm.yaml",
      "from": "notes@1.0.0",
      "to": "crm@1.0.0",
      "changes": [{ "at": "/retry/attempts", "before": 3, "after": 5 }],
      "last_ran_at": "2026-12-06T14:51:00.000Z",
      "queued": 0,
      "held": 0
    }
  ],
  "warnings": [],
  "next": []
}
```

## In CI

Applying from a CI job works like a terminal without the question. The plan prints in full, then `--yes` answers it. Without `--yes` the job stops with [`E-NEEDS-ANSWER`](/docs/errors/needs-answer/) after the plan, so a log still shows what would have changed.

```console
$ npx koopla rules apply rules/ --yes --hub "$KOOPLA_HUB"
```

Store the operator token as a secret named `KOOPLA_OPERATOR_TOKEN`. Run applies one at a time, for example in one concurrency group. When two runs race, the second stops with [`E-RULES-CHANGED`](/docs/errors/rules-changed/) and never re-plans on its own, so an older commit can't undo a newer one.

:::warning
The operator token can change every rule on the hub. Give it only to the job that deploys from your main branch, never to jobs that run on pull requests. To check contracts on pull requests, use [`koopla test`](/docs/cli/test/) with a CI token.
:::

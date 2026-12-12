`koopla replay` runs failed calls again, once you have fixed what made them fail. It finds the failed calls you name, shows the plan, asks, starts the replay and waits up to 30 seconds for the result. Nothing is replayed before you say yes.

A replay sends each call with its original id, so an app that de-duplicates on the id returns what it already did instead of running the action twice. Only failed calls are replayed. It needs the operator token, `KOOPLA_OPERATOR_TOKEN`, from the environment or `.env.local`, or on the [local daemon](/docs/local-daemon/) from its `operator-token` file, and finds the hub in `--hub`, then `KOOPLA_HUB`, then `.env.local`, then `http://localhost:7400`.

Name the calls to replay: event or call ids (up to 100), a filter, or `--all`. Filters combine: `--app`, `--rule`, `--since` and `--until`. `--since` and `--until` take a time such as `2026-12-07T10:00:00Z`, or a duration back from now: `30m`, `2h` or `3d`.

## Examples

Replay one event's failed calls:

```console
$ npx koopla replay evt_01KC2D4F6H8J0K2M4N6P8Q0001
```

Replay the failed calls to `budget` from the last 3 hours:

```console
$ npx koopla replay --app budget --since 3h
```

Replay with the rules the hub runs now, after you fixed a rule's map:

```console
$ npx koopla replay --rule invoice-to-budget --against current
```

Replay every failed call on the hub, without the question, and don't wait:

```console
$ npx koopla replay --all --yes --no-wait
```

## What it prints

```console
$ npx koopla replay --app budget

✓ Found 3 failed calls on hub.local  from 3 events · oldest 1 hour ago

  Replay on hub.local · with the rules as they ran

  budget.add_row    3 calls · rule invoice-to-budget · schema mismatch

  3 to replay

› Replay 3 calls on hub.local? (y/N) yes

✓ Started replay rpl_01KC2D4F6H8J0K2M4N6P8Q0R2S  3 calls
✓ Delivered 3 of 3 calls in 0.5s

Logged in the audit log as the operator
  http://localhost:7400/audit?kind=replay
```

The plan groups the calls by the action they call, with the rule and why they failed. `--against original`, the default, sends the same input with the rule version it ran under. `--against current` runs the active rule's map again on the stored event, so the plan shows `revision 8 → 9`.

- **Skipped calls** get a warning with the way forward: [`W-REPLAY-SKIPPED`](/docs/errors/replay-skipped/). The others are still replayed.
- **Nothing to replay** prints `✓ Nothing to replay · no failed calls on hub.local match` and exits 0.
- **Calls that fail again** end in [`E-REPLAY-FAILED`](/docs/errors/replay-failed/), each listed with why.
- **Calls still running** after 30 seconds, such as calls queued for an offline app, get [`W-REPLAY-RUNNING`](/docs/errors/replay-running/). They go on without the command.
- **More than 1000 matching calls** is [`E-REPLAY-TOO-LARGE`](/docs/errors/replay-too-large/). Nothing is replayed.

### Exit codes

| Code | When                                                                                        |
| ---- | ------------------------------------------------------------------------------------------- |
| 0    | Replayed, nothing to replay, or you said no. Warnings never change it                       |
| 1    | Calls failed again, too many calls match, or the hub refused                                |
| 2    | Nothing named, a bad id or time, or no terminal to ask in and no `--yes` (`E-NEEDS-ANSWER`) |
| 3    | The hub can't be reached, or the start didn't answer in time. Running it again is safe      |

### JSON

With `--json`, one object goes to stdout: `hub`, `against`, `select`, `replay` (the replay's id, or `null` when nothing was replayed), `replayed`, `calls` (each with `call`, `event`, `rule`, `app`, `action`, `rule_set`, `reason`, `attempts` and `skip`), `missing` (ids that matched no failed call), `progress` and `failures`. `--json` never asks, so add `--yes` to replay.

```json
{
  "ok": true,
  "hub": "http://localhost:7400",
  "against": "original",
  "select": { "app": "budget" },
  "replay": "rpl_01KC2D4F6H8J0K2M4N6P8Q0R2S",
  "replayed": 3,
  "progress": {
    "pending": 0,
    "sending": 0,
    "delivered": 3,
    "failed": 0,
    "untracked": 0
  },
  "failures": []
}
```

The object above leaves out `calls`, `missing`, `warnings` and `next`.

## See also

- [Rules](/docs/rules/) for rule versions and maps.
- [`koopla audit verify`](/docs/cli/audit-verify/): each replay is written to the audit log.

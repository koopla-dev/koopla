# CLI: `koopla replay`, every state (BORG-410)

`koopla replay` has no artboard. This spec is its target: the help row, the plan, skips, the confirmation, the wait, the result, each error and the JSON. It follows [`cli/OUTPUT.md`](../../cli/OUTPUT.md) and reuses the shapes of [`cli-rules.md`](cli-rules.md) (plan, confirm, "No", `E-NEEDS-ANSWER`, the audit line), so a person who has run `rules apply` already knows how it reads. [ADR-0021 §10](../../docs/adr/0021-replay-runs-selection-rule-versions-and-audit.md#10-koopla-replay) decides the flags, the session and the codes.

Samples are pretty mode shown without ANSI. Styles are named by role: **bold** subject, _dim_ (bright black) detail, green commands, blue URLs. Every sample fits 80 columns, except where an id or a URL is printed whole (OUTPUT.md §8). Sample data is made up. `cli/src/commands/replay/copy.ts` holds every string here.

**Shared words.** A failed call's reason uses the dashboard's words, so the CLI and the Events page say the same thing:

- **why**, short: `dashboard-events.md` §1's table ("app error", "schema mismatch", "timeout", "map failed", "expired", "outcome unknown").
- **{last attempt}**, long: `dashboard-events.md` §5 ("output breaks contract v3.1.0", "app error -32001 in 38 ms", "timed out after 10 s", "unreachable", "refused: app not found").

The CLI keeps its own copy of these strings (it never imports the dashboard). A unit test in each package checks its table against the same list of outcomes, so a new outcome fails both until both word it.

---

## 1. The session

```text
$ npx koopla replay --app budget

✓ Found 3 failed calls on hub.local  from 3 events · oldest 2 hours ago

  Replay on hub.local · with the rules as they ran

  budget.add_row         3 calls · rule invoice-to-budget · app error

  3 to replay

› Replay 3 calls on hub.local? (y/N) yes

✓ Started replay rpl_01KC2D4F6H8J0K2M4N6P8Q0R2S  3 calls
✓ Delivered 3 of 3 calls in 1.2s

Logged in the audit log as the operator · http://localhost:7400/audit?kind=replay
```

Line by line:

- **No header,** as `rules apply`: the command names the job.
- **The find line:** spinner `Finding failed calls`, then `✓ Found 3 failed calls on hub.local`, the count bold. Detail, dim: `from 3 events · oldest 2 hours ago`. "Oldest" is the oldest `receivedAt` in the plan, in `cli-rules.md` §2.3's relative words (`just now`, `4 minutes ago`, `3 hours ago`, `5 days ago`). `1 failed call`, `from 1 event`. When every call comes from one event, the detail is the event id: `from evt_01KC2D4F6H8J0K2M4N6P8Q0R2S`.
- **The plan** is a section (OUTPUT.md §9.4), not the `+ ~ -` plan block: nothing is added or removed. Title `Replay on hub.local` bold, then `· with the rules as they ran` dim, or `· with the current rules, revision 9`. Then one item per target action, the name in default fg padded to the longest plus 4 (capped at 32), then the detail, dim: the count, the rule (`rule invoice-to-budget`, or `rules a, b` for several), and the distinct whys joined by `, ` (`app error, timeout`). For `not_retryable` and `attempts_exhausted` the why comes from the call's `last.outcome` (`ReplayItem.last`, added to ADR-0021 §9 in this PR), as the dashboard's lines do. Items are sorted by count, most first, then by name. **Every action is listed,** however many: this is what the person confirms. Calls are counted, not listed: up to 1,000 lines would bury the question. `--json` lists each call.
- **With `--against current`,** an item whose calls ran under an older revision adds `· revision 8 → 9` after the rule (the `→` that reads "becomes", OUTPUT.md §1). An item whose rule now calls another action is listed under the new action, with `· was budget.append` after the count.
- **The summary,** dim at indent 2: `3 to replay`, then `· 1 skipped` when §3 skipped some.
- **The confirm:** `Replay 3 calls on hub.local? (y/N)`, default No, because it sends calls to apps (OUTPUT.md §7). `1 call`.
- **The start line:** spinner `Starting the replay`, then `✓ Started replay rpl_…`, the id bold and whole, and `3 calls` dim. The hub selects again (ADR-0021 §5), so when its count differs from the plan the detail says so: `4 calls · 1 failed after the plan` or `2 calls · 1 was replayed by someone else`. Calls the start skipped as `changed` are the second case.
- **The wait** (§4), then its result line.
- **The audit line** is a closing hint, as `rules apply`'s: `Logged in the audit log as` dim, `the operator` bold, then `·` and the Audit page filtered to replays, blue. "The operator" until members exist (BORG-427), as in `cli-rules.md` §1.
- **When the audit line is wider than the terminal,** it never breaks inside `Logged in the audit log as the operator`. The URL moves to its own line at indent 2, and the `·` is dropped:

  ```text
  Logged in the audit log as the operator
    http://hub.acme.internal:7400/audit?kind=replay
  ```

- **Exit 0** when every replayed call was delivered.

## 2. What to replay: arguments and `--against`

| Input                             | Selects (`select`)                                         |
| --------------------------------- | ---------------------------------------------------------- |
| `koopla replay evt_01KC…`         | that event's failed calls                                  |
| `koopla replay call_01KC… call_…` | those calls                                                |
| `--app budget`                    | failed calls whose event came from budget, or that call it |
| `--rule invoice-to-budget`        | failed calls for that rule                                 |
| `--since 2h`, `--until 30m`       | failed calls whose event arrived in that window            |
| `--all`                           | every failed call on the hub                               |

- Ids and filters combine with AND (ADR-0021 §4).
- **`--against`** is `original` by default. In the plan's title it reads `with the rules as they ran` or `with the current rules, revision 9`. Those are the words the dashboard uses too.
- **`--since` and `--until`** take an RFC 3339 time (`2026-12-07T10:00:00Z`) or a duration back from now: a whole number and `m`, `h` or `d` (`30m`, `2h`, `3d`). Nothing else: no `1h30m`, no `w`.

## 3. Skips

A call the hub can't replay is skipped, and the rest go ahead (ADR-0021 §3). Skips print after the find line and before the plan, so they're read before the question. One warning per code (OUTPUT.md §9.3: warnings of one kind share one fix line), then up to 5 event ids, dim at indent 4, then the fix in default fg at indent 4:

```text
✓ Found 4 failed calls on hub.local  from 4 events · oldest 3 hours ago
! 1 call can't be replayed with the rules as they ran
    evt_01KC2D4F6H8J0K2M4N6P8Q0R2S  budget.add_row
    Its rule's map failed, so nothing was ever sent. Replay it with the
    current rules: npx koopla replay --app budget --against current

  Replay on hub.local · with the rules as they ran

  budget.add_row         3 calls · rule invoice-to-budget · app error

  3 to replay · 1 skipped
```

| Code                | Warning                                                                        | Fix                                                                                                                                    |
| ------------------- | ------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------- |
| `no_input`          | `{n} calls can't be replayed with the rules as they ran`                       | `Their rule's map failed, so nothing was ever sent. Replay them with the current rules:` and the same command with `--against current` |
| `rule_not_active`   | `{n} calls can't be replayed: rule {rule} isn't active any more`               | `Replay them with the rules as they ran:` and the same command without `--against current`                                             |
| `rule_not_matching` | `{n} calls can't be replayed: rule {rule} no longer listens for {app}.{event}` | as `rule_not_active`                                                                                                                   |
| `map_failed`        | `{n} calls can't be replayed: the current map of {rule} fails on their events` | the first call's first problem, `$.total: must be a number`, then `Fix the map and apply it, then replay again.`                       |
| `changed`           | `{n} calls changed after the plan, so they weren't replayed`                   | `Someone may have replayed them first. Nothing more to do.` Printed after the start line, not before the plan (ADR-0021 §5)            |

- **The code** is `W-REPLAY-SKIPPED` for every skip, with `code` and `calls` in JSON's `warnings`. Catalogue summary: `Failed calls the replay takes can't be replayed with the rules it was asked for, or changed before it started.`
- **One warning per code and rule.** Two rules no longer active are two warnings, so each names its rule.
- **More than 5 ids:** `… and 12 more · add --json to list them` (OUTPUT.md §8). Not `--all`, which selects here.
- **The fix command** is the one the person ran, with the flag changed, shell-quoted. When they named ids, they're repeated; over 3 ids, the command keeps the first and adds `…`, and `--json` has them all.
- **Every call skipped:** the warnings, then `✓ Nothing to replay · it can't be replayed as asked` (one call) or `· none of them can be replayed as asked`. Exit 0: nothing failed, and the warnings say what to do.

## 4. The wait

After the start line, the CLI asks for the replay every 500 ms for up to 30 seconds (ADR-0021 §10). A spinner shows how far it has got, its label rewritten in place:

```text
⠹ Waiting for 3 calls  1 delivered · 2 sending
```

- Parts, in this order and only when not 0: `delivered`, `failed again`, `sending` (the hub's `pending` and `sending` together), `no longer tracked`.
- No spinner in plain or JSON, and nothing is printed until it ends (OUTPUT.md §6).
- **A read that fails** prints the kit's retry line on stderr (`↻ Can't reach hub.local, trying again (2 of 3)`). After 3 in a row, the wait ends as §4.3.

### 4.1 All delivered

```text
✓ Delivered 3 of 3 calls in 1.2s
```

The time is from the start line to the last read. `1 of 1 call`.

### 4.2 Some failed again: `E-REPLAY-FAILED`

Delivered calls first, then the error. The list comes from the replay's `failures`, newest first, up to 10:

```text
✓ Started replay rpl_01KC2D4F6H8J0K2M4N6P8Q0R2S  3 calls
✓ Delivered 1 of 3 calls

  ✕ 2 replayed calls failed again
    The cause may not be fixed yet. Each call is kept, with every attempt.

    budget.add_row  evt_01KC2D4F6H8J0K2M4N6P8Q0R2S
    · output breaks contract v3.1.0

    budget.add_row  evt_01KC2D5A7B9C1D3E5F7G9H1J3K
    · timed out after 10 s

    Try
    · see why: http://localhost:7400/events?event=evt_01KC2D4F6H8J0K2M4N6P8Q0R2S
    · fix the cause, then: npx koopla replay --app budget

  E-REPLAY-FAILED · koopla.dev/docs/errors/replay-failed
```

- **The headline** counts the failures: `1 replayed call failed again`. When none was delivered, the `✓ Delivered` line is left out.
- **Each failure** is a group of facts (OUTPUT.md §5): its title is the action, bold, and the event id whole, dim; its one item is the "{last attempt}" words. Two lines, because the id is 30 characters and the words up to 45. In plain mode the title is a `- ` record, as OUTPUT.md §5 says. For `expired`: `expired after 72 h`. For `outcome_unknown`: `outcome unknown · not retried, the action isn't idempotent`.
- **More than 10:** `… and 14 more` after the tenth, dim. The replay's `progress.failed` gives the number.
- **"See why"** links the first failure's event. With more than one event, it links the Events page with `status=failed` and the person's `--app` or `--rule`: `http://localhost:7400/events?app=budget&status=failed`.
- **"Fix the cause, then"** repeats the command. It's safe: delivered calls aren't failed any more, so only the failures run again.
- **Exit 1.**

### 4.3 Still running after 30 s: `W-REPLAY-RUNNING`

Some calls wait for an app that is offline (ADR-0013's hold), or retry slowly. The command stops waiting; the replay goes on:

```text
✓ Delivered 1 of 3 calls
! 2 calls are still running after 30s  budget is offline, so they're queued
    They go out when it's back, without this command. Follow them at
    http://localhost:7400/events?app=budget
```

- **The detail** says why when the hub can tell: `budget is offline, so they're queued` when every running call waits for one offline app, `retrying` when they're retrying, otherwise nothing.
- **With no offline app to name,** the fix reads `They go on without this command. Follow them at` and the URL. The detail is left out: `Replay` doesn't say which calls are retrying.
- **When the reads failed (§4)**, the warning is `! Lost touch with hub.local while waiting`, with the same fix. The calls go on.
- **Exit 0,** unless some calls failed again: then this warning prints before §4.2's error, and the exit is 1.

### 4.4 `--no-wait`

```text
✓ Started replay rpl_01KC2D4F6H8J0K2M4N6P8Q0R2S  3 calls
  Not waiting · follow them at http://localhost:7400/events?app=budget

Logged in the audit log as the operator · http://localhost:7400/audit?kind=replay
```

The aside is dim at indent 2, with the URL in blue. Exit 0.

## 5. Answers other than yes

### 5.1 Nothing to replay

```text
✓ Nothing to replay · no failed calls on hub.local match

Docs koopla.dev/docs/cli/replay · add --json for machine-readable output
```

- With ids: `· evt_01KC2D4F6H8J0K2M4N6P8Q0R2S has no failed calls`. With several ids, `· none of these 3 ids has a failed call`, and `--json`'s `missing` lists them.
- **At the start** (`409 nothing_to_replay`, ADR-0021 §10 step 5): `✓ Nothing to replay · these calls stopped failing after the plan`. Someone else replayed them, or they were deleted.
- Nothing is asked. Exit 0, as `rules apply`'s "No changes".

### 5.2 "No"

```text
› Replay 3 calls on hub.local? (y/N) no

  Nothing replayed

Docs koopla.dev/docs/cli/replay · add --json for machine-readable output
```

Exit 0.

### 5.3 No terminal and no `--yes`: `E-NEEDS-ANSWER`

The plan prints in full, then:

```text
  ✕ Can't ask: Replay 3 calls on hub.local?
    There's no terminal to ask in.

    Try
    · say yes with: --yes

  E-NEEDS-ANSWER · koopla.dev/docs/errors/needs-answer
```

Exit 2. `--json` without `--yes` is the same error.

### 5.4 `--yes`

The confirm prints answered: `› Replay 3 calls on hub.local? (y/N) yes`.

## 6. Errors

Every error has the layout of OUTPUT.md §5. Codes and exits are ADR-0021 §10's. `{command}` in a try is the command as the person ran it, shell-quoted.

| Code                 | Headline                                                  | Why                                                                                                             | Try                                                                                                                                          |
| -------------------- | --------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| `E-BAD-ARGUMENT`     | `Name the calls to replay`                                | `koopla replay takes event or call ids, or a filter, so it never replays everything by accident.`               | `· one event: koopla replay evt_…` · `· the failed calls to an app: koopla replay --app budget` · `· every failed call: koopla replay --all` |
| `E-BAD-ARGUMENT`     | `--all can't be combined with ids or filters`             | `--all already takes every failed call on the hub.`                                                             | `· replay only what you named: drop --all`                                                                                                   |
| `E-BAD-ARGUMENT`     | `invoice-123 isn't an event or call id`                   | `Ids start with evt_ or call_. The Events page shows both.`                                                     | `· filter instead: koopla replay --app budget`                                                                                               |
| `E-BAD-ARGUMENT`     | `Too many ids: 140`                                       | `koopla replay takes up to 100 at a time.`                                                                      | `· filter by app, rule or time instead: --app, --rule, --since`                                                                              |
| `E-BAD-ARGUMENT`     | `2days isn't a time`                                      | `--since takes a time like 2026-12-07T10:00:00Z, or a duration back from now: 30m, 2h or 3d.` (`--until` alike) | none                                                                                                                                         |
| `E-BAD-ARGUMENT`     | `--since is later than --until`                           | `Nothing can arrive after 10:00 and before 09:00.`, the two times as local `HH:MM`, or dates when they differ   | none                                                                                                                                         |
| `E-BAD-ARGUMENT`     | `--against takes original or current, not latest`         | `original replays with the rules as they ran. current replays with the rules the hub runs now.`                 | none                                                                                                                                         |
| `E-REPLAY-TOO-LARGE` | `More than 1000 failed calls match`                       | `A replay takes up to 1000 calls, so you can check what runs before it does.`                                   | `· narrow it by app: --app budget` · `· by rule: --rule invoice-to-budget` · `· by time: --since 3h --until 2h`                              |
| `E-REPLAY-FAILED`    | §4.2                                                      | §4.2                                                                                                            | §4.2                                                                                                                                         |
| `E-RULES-CHANGED`    | `The rules on hub.local kept changing during the replay`  | `It mapped the calls 3 times, and someone applied rules each time. Nothing was replayed.`                       | `· run it again: {command}`                                                                                                                  |
| `E-HUB-UNREACHABLE`  | timed out at the start: `hub.local didn't answer in time` | `The replay may have started.`                                                                                  | `· run it again, it's safe: {command}`. Calls the replay started aren't failed any more, so none runs twice                                  |
| `E-HUB-ERROR`        | `hub.local couldn't replay the calls`                     | the problem's `detail`, cleaned, then `(<problem code>)`                                                        | `· run it again: {command}`                                                                                                                  |

- **Examples in tries** use the person's own values when they gave them (`--app shop` stays `--app shop`). Otherwise they're the placeholders above, `evt_…`, `budget` and `invoice-to-budget`. `E-REPLAY-TOO-LARGE` comes before any plan, so it can't suggest a real app: its tries add the flags the person didn't use, after the ones they did.
- **Reused, with their copy from `cli-rules.md` §9:** `E-OPERATOR-TOKEN-MISSING`, `E-OPERATOR-TOKEN-INVALID`, `E-HUB-UNREACHABLE` (exit 3), `E-NOT-A-HUB` and `W-PLAIN-HTTP`, with `koopla replay` in their tries. `E-OPERATOR-TOKEN-MISSING`'s why becomes `Only the operator can replay calls. …`.
- **Ctrl-C** at the prompt prints nothing and exits 130: nothing is replayed. During the wait it stops waiting, not the replay, and exits 130.

## 7. Help

**In `koopla --help`,** the Hub group, first, before `audit verify`. Replaying is the more common job:

```text
  Hub
    replay           Run failed calls again
    audit verify     Check that no audit entry was changed or removed
```

**`koopla replay --help`:**

```text
  koopla replay · Run failed calls again

  Usage
    koopla replay [id...] [flags]

  Arguments
    <id>                Event or call ids, up to 100

  Options
    --app <app>         Only failed calls that involve this app
    --rule <rule>       Only failed calls for this rule
    --since <when>      Events received since: a time, or 30m, 2h or 3d
    --until <when>      Events received before: a time, or 30m, 2h or 3d
    --all               Every failed call on the hub
    --against <rules>   original (default): the rules as they ran. current:
                        the rules the hub runs now
    --no-wait           Start the replay, then exit without the result
    --hub <url>         The hub to replay on (default: KOOPLA_HUB,
                        .env.local, then localhost:7400)

  Global options
    …

  Docs https://koopla.dev/docs/cli/replay
```

- **`[id...]`** is new to the router: an optional argument that repeats. If `router/command.ts` has no repeating argument yet, this PR adds one, shown in usage as `[id...]`.
- **The help board** (`CliHelp.dc.html`) has no `replay` row, and no `audit verify` either. Both are in "Known issues in the canvas".

## 8. `--json`

One object, as ADR-0021 §10 lists, snake_case:

```json
{
  "ok": false,
  "hub": "http://localhost:7400",
  "against": "original",
  "select": { "app": "budget" },
  "replay": "rpl_01KC2D4F6H8J0K2M4N6P8Q0R2S",
  "replayed": 3,
  "calls": [
    {
      "call": "call_01KC2D4F6H8J0K2M4N6P8Q0R2T",
      "event": "evt_01KC2D4F6H8J0K2M4N6P8Q0R2S",
      "received_at": "2026-12-07T08:58:00.120Z",
      "rule": "invoice-to-budget",
      "app": "budget",
      "action": "add_row",
      "rule_set": { "from": 8, "to": 8 },
      "reason": "not_retryable",
      "attempts": 1,
      "skip": null
    }
  ],
  "missing": [],
  "progress": {
    "pending": 0,
    "sending": 0,
    "delivered": 1,
    "failed": 2,
    "untracked": 0
  },
  "failures": [
    {
      "call": "call_01KC2D4F6H8J0K2M4N6P8Q0R2T",
      "event": "evt_01KC2D4F6H8J0K2M4N6P8Q0R2S",
      "app": "budget",
      "action": "add_row",
      "reason": "not_retryable",
      "outcome": "output_invalid",
      "message": "output breaks contract v3.1.0"
    }
  ],
  "warnings": [],
  "next": ["koopla replay --app budget"],
  "error": {
    "code": "E-REPLAY-FAILED",
    "message": "2 replayed calls failed again"
  }
}
```

- `calls` lists every call the plan took, skips included (`skip` is `{ "code", "problems" }`), or, after a start, the start's calls.
- `replay` is `null` and `replayed` 0 when nothing was replayed. `progress` and `failures` are `null` with `--no-wait`.
- `missing` is the plan's: ids that took no failed call.
- `next` holds the fix commands from §3 and §4.2.

## 9. Plain mode and odd data

**Plain** uses words in the 6-character column. The section keeps the kit's indent and blank lines, as `rules apply`'s plain plan does today:

```text
ok    Found 3 failed calls on hub.local  from 3 events, oldest 2 hours ago

  Replay on hub.local, with the rules as they ran

  budget.add_row    3 calls, rule invoice-to-budget, app error

  3 to replay


ok    Started replay rpl_01KC2D4F6H8J0K2M4N6P8Q0R2S  3 calls
ok    Delivered 3 of 3 calls in 1.2s

Logged in the audit log as the operator, http://localhost:7400/audit?kind=replay
```

- **Long action names** (over 32 columns) keep a 2-space gap on their own row (OUTPUT.md §8). Ids, actions and rule ids are never cut.
- **A wide plan item** drops whole details from the end with `…`: the whys first, then the rule. The count stays.
- **Untrusted text:** app, action and rule ids, `hub.name`, problem messages and every hub message are cleaned (OUTPUT.md §8).
- **Counts** pluralise and have no separators: `1 call`, `1000`.
- **Durations** follow OUTPUT.md §8: `<0.1s`, `1.2s`, `1m 12s`.

## 10. Snapshots for the build

Each state gets `pretty`, `no-color` and `json` snapshots in `cli/test/__snapshots__/commands/replay.<state>.<mode>.txt`. The Designer reviews the pretty ones against this spec:

`session` (§1), `yes`, `no`, `needs-answer`, `nothing`, `nothing-ids`, `nothing-at-start`, `one-event`, `several-actions`, `current`, `current-moved-action`, each skip code of §3, `skips-more-than-5`, `all-skipped`, `start-differs`, `delivered`, `failed-again`, `failed-again-more-than-10`, `still-running-offline`, `still-running-and-failed`, `lost-touch`, `no-wait`, `long-action`, `hub-name-injection`, `help`, and one per error in §6.

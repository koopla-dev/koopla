# CLI: `koopla rules apply` and `koopla rules rollback`, every state (BORG-402)

The "koopla rules apply" artboard (`artboards/cli/rules-apply.png`, `source/CliRules.dc.html`) shows one state: a plan with one rule of each kind, a yes, and the result. This spec is the target for everything else: how a change is worded, paused and pinned rules, check failures with their file and line, the warnings, the two conflicts, the rollback session, each error, and the flags. Where it changes the board, it says why, and "Known issues in the canvas" in [`../README.md`](../README.md) lists the change.

It builds on [`cli/OUTPUT.md`](../../cli/OUTPUT.md), the kit's spec, and on [ADR-0017](../../docs/adr/0017-koopla-rules-apply-rollback-audit-and-last-ran.md), which decides how the commands read `rules/`, find the hub and token, handle the conflicts, roll back and log. Samples are pretty mode shown without ANSI, as in OUTPUT.md. Styles are named by role: **bold** subject, _dim_ (bright black) detail, green commands, blue URLs and paths outside the detail. Every sample fits 80 columns. Sample data is made up.

---

## 1. Apply (the artboard)

```text
$ npx koopla rules apply rules/

✓ Read 14 rule files from rules/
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

Line by line, where the board leaves a choice open:

- **No header.** The board goes straight from the command to the first step, and the command already names the job.
- **The read line** is the board's: spinner `Reading rule files`, then `✓ Read 14 rule files from rules/`, the count bold and `from rules/` dim, joined by one space because it finishes the sentence. `1 rule file`. The folder is the argument as typed, with one trailing `/` added when it has none, so `rules apply rules` prints `from rules/`. With no argument it's `rules/`.
- **The check line** is the board's: spinner `Checking mappings against live contracts`, then `✓ Every mapping matches · 8 apps checked`. `1 app checked`. "Apps checked" counts the distinct apps in the plan's `from` and `to` (ADR-0017 §5). An empty set has nothing to check: `✓ No mappings to check`.
- **The plan** is the kit's plan block (OUTPUT.md §9.5), as on the board and in `specs/cli-init.md` §6: `Plan` bold at indent 2, then `for hub.local · main@4f2a91c` dim, a blank line, the items at indent 2, a blank line, the dim summary at indent 2. The header's second part is the commit (§2.5).
- **Items:** the marker in its colour, the rule id bold, padded to the longest id in the block plus 4, as on the board (OUTPUT.md §8's "plus 2 or more"), capped at 32. Then the detail, dim. Order: added, then changed, then removed, as on the board, each sorted by rule id. Unchanged rules are counted, never listed. Nothing is capped: a plan someone confirms shows every change.
- **The summary** counts each kind and leaves zero parts out: `2 to change · 10 unchanged`. When the plan removes every rule, it ends with `· no rules left`: `14 to remove · no rules left`.
- **The confirm** is the kit's: `Apply to hub.local? (y/N)`, default No, because it changes a hub (OUTPUT.md §7). `hub.local` is the hub's `name`, cleaned (OUTPUT.md §8).
- **The applied line:** spinner `Applying`, then `✓ Applied in 0.3s · no events dropped`, the duration bold. The duration covers the `PUT`s, re-checks included (§5.2). "No events dropped" is true for every running rule: events switch over between two revisions (ADR-0010 §6), so it's printed as the promise it is. The one exception is a removed paused rule, whose held events fail as `rule_removed` (ADR-0022 §4). Then the line counts them in their place, `✓ Applied in 0.3s · 3 held events dropped`, summed over every removed rule. It keeps the `✓`: the plan said `drops 3 held events` and the user said yes.
- **Result lines,** one per rule in the plan, in the plan's order, at indent 2: green `✓`, the id in default fg (not bold, as on the board), padded to the plan's column, then the detail, dim. §2.4 lists them.
- **The audit line** is a closing hint (OUTPUT.md §9.7): `Logged in the audit log as` dim, `the operator` bold, `· undo with` dim, the command green. **The board's `Alex N.` becomes `the operator`.** In v0.1 the actor is the operator token, which has no person's name (ADR-0017 §7). When members exist (BORG-427), the line names the member, as on the board.
- **Exit 0.**

## 2. Wording the plan

### 2.1 Added

`+` green, then the rule's flow: `shop.refund.created → mailer.send_email`. The names are dim and `→` is default fg (OUTPUT.md §1: `→` is never dim). On the board the whole flow is dim; this follows the style guide and `specs/cli-pair.md` §3.

### 2.2 Changed: one detail, then how many more

`~` yellow, then **the first change, and `+N more` when there are others**: `retry.attempts 3 → 5 · +2 more`. The board and the issue promise "the one detail that changed", and a line stays one line. The full list is in `git diff` of the rule files, in the pull request the board's design note 2 asks you to review, and in `--json`'s `changes`.

Changes come from `rules/diff.ts` as `{ at, before, after }`, ordered `on`, `call`, `map`, `retry`, then the rest (ADR-0017 §5). A moved file counts as one more change, after all of them. Each is worded:

| Change                                             | Detail                                                             |
| -------------------------------------------------- | ------------------------------------------------------------------ |
| `on` or `call`                                     | `on shop.order.paid → shop.order.settled`                          |
| a `map` field added, its expression a plain path   | `adds map.amount from $.total`                                     |
| a `map` field added, any other expression          | `adds map.lines`                                                   |
| a `map` field removed                              | `drops map.lines`                                                  |
| a `map` expression changed, both plain paths       | `map.billTo $.customer.email → $.billing.email`                    |
| a `map` expression changed, otherwise              | `changes map.lines`                                                |
| `retry.attempts`                                   | `retry.attempts 3 → 5`. A missing value is its default, 5: `5 → 3` |
| anything else (`retry.backoff`, `$schema`)         | `changes retry.backoff`, with the pointer read as dots             |
| only the file moved                                | `moved from rules/old/notes-to-crm.yaml`, the active `source`      |
| the hub says changed, but no field or file differs | `same fields, new document`                                        |

- **A plain path** is `$` followed by `.name` steps only, such as `$.customer.email`. Anything else is an expression the line doesn't print: expressions are code, and code is never cut (OUTPUT.md §8), so a long one would push the line past 80.
- **`before → after`** is the board's `retry.attempts 3 → 5`. `→` reads "becomes" here, which OUTPUT.md §1 now lists as its second role. Values are shown as YAML writes them: numbers bare, strings without quotes.
- **The board's `adds map.lines (sku, qty, price)`** named the fields the expression builds. Reading them needs a JSONata parser, which the CLI doesn't have (ADR-0017 §1: `yaml` is its one new dependency). It's `adds map.lines`.
- **Moved and changed:** the first field change, and the move counts in `+N more`.

### 2.3 Removed

`-` red, then `no longer in rules/`, then queued calls if any, then held events if any, then when it last ran. Queued calls and held events come before "last ran" so that a narrow line drops "last ran" first (§11): they're what the user may want to wait for, or keep.

| Case                     | Detail                                                           |
| ------------------------ | ---------------------------------------------------------------- |
| ran before               | `no longer in rules/ · last ran 41 days ago` (the board)         |
| never ran                | `no longer in rules/ · never ran`                                |
| calls queued             | `no longer in rules/ · 3 calls queued · last ran just now`       |
| paused, with held events | `no longer in rules/ · drops 3 held events · last ran 1 day ago` |

In a rollback, `no longer in rules/` is `not in the previous set`.

**"Last ran"** is relative to now: `just now` under a minute, then `1 minute ago`, `4 minutes ago`, `3 hours ago`, `41 days ago`. Days keep counting: no months or years, so two numbers compare at a glance. JSON has the timestamp.

**Queued calls** show only when there are some. They still go out, with the rule as it was (ADR-0010 §7), and the result line says so (§2.4). Saying it before the confirm lets the user wait for them. That holds for a running rule's calls only: a paused rule's events are held, not queued (§2.6), and removing the rule drops them (ADR-0022 §4).

### 2.4 Result lines

| Plan item                             | Result detail                                                                                   |
| ------------------------------------- | ----------------------------------------------------------------------------------------------- |
| added                                 | `live` (the board)                                                                              |
| changed, `map` among its changes      | `updated · the next event uses the new mapping` (the board)                                     |
| changed, `on` or `call` but not `map` | `updated · the next event uses it`                                                              |
| changed, otherwise                    | `updated` (the board)                                                                           |
| only moved                            | `moved`                                                                                         |
| changed, and it resumes (§2.6)        | `updated · resumed · 12 held events go out now`                                                 |
| changed, and it stays paused (§2.6)   | `updated · still paused by hand · 1 event held`                                                 |
| removed, nothing queued or held       | `removed · no queued calls` (the board)                                                         |
| removed, with held events (§2.6)      | `removed · 3 held events dropped`. The applied line then reads `3 held events dropped` too (§1) |
| removed or changed, with queued calls | `… · 3 queued calls go out as before`, after the detail above                                   |
| unchanged, and it stays paused (§2.6) | `! still paused by shop@2.4.1 · 4 events held`, the row's `✓` a yellow `!`                      |

`1 queued call goes out as before`, `1 held event goes out now`. A resumed rule's held events go out with the rule as it is after the apply: each is mapped again (ADR-0022 §6). Its next events need no words of their own, so `the next event uses the new mapping` is left out.

### 2.5 The commit in the header

| State                             | Header                                                        |
| --------------------------------- | ------------------------------------------------------------- |
| on a branch, clean                | `Plan for hub.local · main@4f2a91c`                           |
| detached `HEAD`                   | `Plan for hub.local · 4f2a91c`                                |
| uncommitted changes in the folder | `Plan for hub.local · main@4f2a91c-dirty`, and §3.1's warning |
| outside git, or no git            | `Plan for hub.local · not in git`                             |

### 2.6 Paused and pinned rules

The hub pauses a rule when an app's new contract breaks it, and holds its events for up to 72 hours (ADR-0022). A plan says what the apply does to each paused rule, so the user sees before the yes whether their fix resumes it:

```text
✓ Read 13 rule files from rules/
! Every mapping matches, except in 1 paused rule · 8 apps checked

  Plan for hub.local · main@4f2a91c

  + notify-on-refund     shop.refund.created → mailer.send_email
  ~ invoice-on-order     adds map.lines · resumes with 12 held events
  ~ notes-to-crm         retry.attempts 3 → 5 · stays paused by hand · 1 event held
  - old-weekly-digest    no longer in rules/ · drops 3 held events …
  ! ship-on-paid         stays paused by shop@2.4.1 · 4 events held
    · /map/order  reads id, which order.paid doesn't declare
  ! slack-on-paid        stays paused by hand · pinned to slack@1.2.0

  1 to add · 2 to change · 1 to remove · 2 stay paused · 8 unchanged
```

| The rule                           | Its row                                                                                                      |
| ---------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| changed, and the change resumes it | `~` and the change, then `resumes with 12 held events`, or `resumes` with none held                          |
| changed, but paused by a person    | `~` and the change, then `stays paused by hand` and its held events: only a resume ends a manual pause       |
| removed while paused               | `-`, with `drops 3 held events` (§2.3): they fail as `rule_removed`                                          |
| unchanged and paused               | `!` yellow, the id bold, `stays paused by …`, its held events and its pins. Its problems as bullets under it |
| unchanged, running, pinned or not  | not listed, as before: nothing about it changes                                                              |

- **Unchanged paused rules are listed,** though unchanged rules otherwise aren't. "Re-applying" doesn't resume a rule (ADR-0022 §4), and a user who expected it to would only learn otherwise from the dashboard. `!` is the style guide's "needs a look", and it never changes the exit code. They sort after the removed rules, by id, and the summary counts them as `1 stays paused`, `2 stay paused`, before `unchanged`, which no longer counts them.
- **By what:** `stays paused` names what keeps the rule paused, from the plan's `pausedBy`: `by shop@2.4.1`, the app and the version that broke the rule, for a contract pause; `by shop@2.4.1, slack@2.0.0` for several; `by hand` for a manual pause; `by shop@2.4.1 and by hand` for both. The result line says the same after `still paused`: `updated · still paused by hand · 1 event held`. It is in the same part as `stays paused`, so a narrow line drops the held events before it (§11): at 80 columns the `notes-to-crm` row above ends `stays paused by hand …`.
- **Held events** are the rule's paused deliveries (`held`): `4 events held`, `1 event held`. None, no part. They come right after the change, before `+2 more`, so a narrow line drops `+2 more` first (§11).
- **Pins** name the version the rule is held to, from the plan's `from` or `to`: `pinned to slack@1.2.0`, or `pinned to shop@2.3.0, slack@1.2.0`. Only an unchanged rule can be pinned: a change ends its pins (ADR-0022 §8). A running pinned rule isn't listed, as above.
- **Problems:** an unchanged paused rule that fails its check against the contracts it is held to doesn't refuse the set (ADR-0022 §8). Its problems print under its row, one per bullet: dim `·` at indent 4, the pointer read from the rule (the hub's `/rules/10/rule/map/order` is `/map/order`), padded to the longest of the rule's pointers plus 2, then the hub's message in default fg. Nothing is capped. A running rule that fails still refuses the set: §6.
- **The check line** says so when any paused rule fails: `! Every mapping matches, except in 1 paused rule · 8 apps checked`, `except in 2 paused rules`. The `!` is yellow, and the run goes on to the plan.
- **No changes:** paused rules are still listed under §4.1's line, as rows without a plan.
- **JSON:** each rule of `rules` gains `held`, beside `queued`, and `paused`, `paused_by`, `resumes`, `pinned` and `problems` as the plan has them (`paused_by` is the plan's `pausedBy`). An unchanged paused rule is in `rules` with `"change": "unchanged"`. `counts.unchanged` still counts every unchanged rule.

## 3. Warnings

Warnings print where they help most and never stop the run. Each has the kit's two-line shape: the warning, then its fix in default fg at indent 4.

### 3.1 Uncommitted rules: `W-RULES-UNCOMMITTED`

Right after the read line, so it's read before the plan:

```text
✓ Read 14 rule files from rules/
! rules/ has changes that aren't committed
    Commit them first, so the hub runs what's in git. Fine for a local hub.
✓ Every mapping matches · 8 apps checked
```

- The folder is the subject, bold.
- JSON: `{ "code": "W-RULES-UNCOMMITTED", "message": "rules/ has changes that aren't committed. Commit them first, so the hub runs what's in git. Fine for a local hub.", "folder": "rules" }`.
- Catalogue summary: `The rules folder has uncommitted changes, so the hub would run rules that aren't in git.`

### 3.2 Plain HTTP: `W-PLAIN-HTTP`

Before the first request: after the read line in `apply`, first in `rollback`.

```text
! The operator token will cross the network unencrypted  plain HTTP to hub.lan
    Fine on a network you trust. Otherwise serve the hub over HTTPS first.
```

- Pair's warning (`specs/cli-pair.md` §2.3), naming the operator token, the hub's master credential. It doesn't ask to continue, for pair's reason.
- The catalogue summary widens to cover both commands: `A token crosses plain HTTP to a hub that isn't on this machine.`

## 4. Answers other than yes

### 4.1 No changes

```text
✓ Read 14 rule files from rules/
✓ Every mapping matches · 8 apps checked

✓ No changes · hub.local already runs these 14 rules

Docs koopla.dev/docs/cli/rules-apply · add --json for machine-readable output
```

Nothing is asked. ADR-0017 §5 step 3's "No changes" is the line's start, and the rest says what that means. The closing hint is init's. Exit 0.

With paused rules, they follow the line as §2.6's rows, so a user who applied to resume one sees that it didn't:

```text
✓ Read 13 rule files from rules/
! Every mapping matches, except in 1 paused rule · 8 apps checked

✓ No changes · hub.local already runs these 13 rules

  ! ship-on-paid     stays paused by shop@2.4.1 · 4 events held
    · /map/order  reads id, which order.paid doesn't declare
  ! slack-on-paid    stays paused by hand · pinned to slack@1.2.0

Docs koopla.dev/docs/cli/rules-apply · add --json for machine-readable output
```

### 4.2 "No"

```text
› Apply to hub.local? (y/N) no

  Nothing applied

Docs koopla.dev/docs/cli/rules-apply · add --json for machine-readable output
```

Init's shape (`specs/cli-init.md` §6.1): a dim note at indent 2, then the closing hint. Declining is a choice, so it's exit 0. Enter alone takes the default, No.

### 4.3 No terminal and no `--yes`: `E-NEEDS-ANSWER`

The plan prints in full, so a CI log shows what would have changed, then the kit's error:

```text
  ✕ Can't ask: Apply to hub.local?
    There's no terminal to ask in.

    Try
    · say yes with: --yes

  E-NEEDS-ANSWER · koopla.dev/docs/errors/needs-answer
```

Exit 2. `--json` without `--yes` is the same error: JSON never prompts.

### 4.4 `--yes`

The confirm line prints answered, so a log shows the decision and how it was made: `› Apply to hub.local? (y/N) yes`. Everything else is §1.

### 4.5 An empty folder

`✓ Read 0 rule files from rules/`, `✓ No mappings to check`, then a plan of `-` lines and `14 to remove · no rules left`, behind the same `(y/N)`. The "0" and "no rules left" are how a mistyped or emptied folder shows before anything changes.

## 5. Conflicts

### 5.1 Someone applied after this plan: `E-RULES-CHANGED`

The applying spinner ends in the error. Nothing is applied, and it never re-plans or re-asks, even with `--yes` (ADR-0017 §5):

```text
› Apply to hub.local? (y/N) yes

  ✕ Someone applied other rules to hub.local after this plan
    It now runs revision 9. Nothing was applied, so this run can't undo it.

    Try
    · see the new plan: koopla rules apply rules/

  E-RULES-CHANGED · koopla.dev/docs/errors/rules-changed
```

- The why says what is safe: the newer set stands.
- In `rollback` the try is `· check what runs now, then if you still want to: koopla rules rollback`. "The previous set" now means another one, so the user looks first.
- Exit 1.

### 5.2 An app published during the check

The run checks again by itself, up to 3 attempts in all (ADR-0017 §5). Each retry is the kit's retry line on stderr (OUTPUT.md §6), then the applying spinner resumes:

```text
› Apply to hub.local? (y/N) yes
↻ An app published a new contract during the check, checking again (2 of 3)
✓ Applied in 0.8s · no events dropped
```

- **A re-check that finds problems** ends as `E-RULES-INVALID` (§6), with the headline `A contract published during the apply breaks 1 rule`.
- **A re-check against a newer revision** ends as §5.1.
- **Three in a row:** `E-CONTRACTS-CHANGED`:

  ```text
    ✕ Apps kept publishing while hub.local checked the rules
      It checked 3 times and an app changed its contract each time.
      Nothing was applied.

      Try
      · run it again in a moment: koopla rules apply rules/

    E-CONTRACTS-CHANGED · koopla.dev/docs/errors/contracts-changed
  ```

  Exit 1.

## 6. Check failures, with file and line: `E-RULES-INVALID`

The check step's spinner ends in the error block (OUTPUT.md §6). Nothing is asked. Problems are grouped by file, in the style of a linter: the file is the group's title, and each problem gives its line and column, so the file is one click away in editors that link `path:line:col`.

**From the hub,** a rule that doesn't fit the live contracts:

```text
✓ Read 14 rule files from rules/

  ✕ 2 rules don't match the live contracts
    Nothing was applied.

    rules/invoice-on-order.yaml  shop.order.paid → invoicer.create_invoice
    · 7:11  /map/billTo  reads customer.emial, which order.paid doesn't declare
    · 9:10  /map/total   total is a string, and create_invoice wants a number

    rules/notes-to-crm.yaml  notes.note.created → crm.add_notes
    · 3:7   /call        crm has no action add_notes

    Try
    · fix them, then: koopla rules apply rules/

  E-RULES-INVALID · koopla.dev/docs/errors/rules-invalid
```

- **Headline:** `1 rule doesn't match the live contracts`, `2 rules don't …`. The why is `Nothing was applied.`
- **Group title:** the file, bold (a path that's the subject), then the rule's flow as in §2.1. When a problem stops the flow from being known (`/on` or `/call` missing), the title is the file alone.
- **Items:** dim `·`, then `line:column` dim, padded to the longest in the block plus 2, then the pointer in default fg, padded the same way, then the message in default fg. The pointer is relative to the rule, as in `specs/cli-pair.md` §3: the hub's `/rules/3/rule/map/billTo` reads `/map/billTo`. The message is needed to act, so it isn't dim. A line too wide wraps at a space, under the message's column (OUTPUT.md §8).
- **Line and column** come from `locate.ts` (ADR-0017 §3; `cli/src/locate.ts` since ADR-0021). A pointer to something missing, such as a required field, lands on its parent: a missing `map.currency` points at the `map:` line.
- **Order:** files by path, problems by line. Nothing is capped.
- **Two files with one id** (`rule_duplicate`) list both files, each with its `rule:` line.

**From the CLI's own check,** before any request (a rule that breaks `rule.schema.json`):

```text
  ✕ rules/digest.yaml isn't a valid rule
    Nothing was sent to the hub.

    rules/digest.yaml
    · 1:1  /             must have required property 'on'
    · 6:3  /retry/delay  must NOT have additional properties

    Try
    · fix it, then: koopla rules apply rules/

  E-RULES-INVALID · koopla.dev/docs/errors/rules-invalid
```

- Headline: `rules/digest.yaml isn't a valid rule`, or `3 rule files aren't valid rules`. Messages are `@koopla/spec/validate`'s, unchanged. Today most rule messages are Ajv's wording, as in the sample. Plainer ones belong in the spec's checker, as the manifest's got in `manifest.messages.json`, so every tool gains them at once.
- It prints instead of the read line: the read step failed.
- JSON keeps each problem's `{ code, at, message }` and adds `file`, `line` and `column` (ADR-0017 §3).

## 7. Files that can't be read: `E-RULE-SYNTAX`

```text
  ✕ rules/invoice-on-order.yaml isn't valid YAML
    Nothing was sent to the hub.

    · rules/invoice-on-order.yaml:7:9  a mapping value isn't allowed here

    Try
    · fix it, then: koopla rules apply rules/

  E-RULE-SYNTAX · koopla.dev/docs/errors/rule-syntax
```

- Every file is read before this error prints, so all broken files show at once: headline `2 rule files can't be read`, one item per file. Here the item holds `path:line:column` whole, because each file has one problem.
- `isn't valid JSON` for a `.json` file. The parser's message is shown in its own words, cleaned, with a capital first letter dropped to lower case to fit after the location.
- **Several documents in one file:** headline `rules/digests.yaml holds 2 rules`, why `A rule file holds one rule.`, the item at the second `---`, the try `· split it, one rule per file, then: koopla rules apply rules/`.

## 8. Rollback

### 8.1 The session

```text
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

✓ Rolled back in 0.2s · no events dropped
  ✓ old-weekly-digest    live
  ✓ invoice-on-order     updated · the next event uses the new mapping
  ✓ notes-to-crm         updated
  ✓ notify-on-refund     removed · no queued calls

  hub.local now runs main@1d0e9aa's rules, and git still has the newer ones.
  Revert them in git, or the next rules apply brings them back.

Logged in the audit log as the operator · undo with npx koopla rules rollback
```

- **It reads no files.** The first spinner is `Reading the previous rule set`, and its line names the set by its commit and age, `hub.local` bold. A set without a commit is named by revision: `✓ Found the previous set on hub.local  revision 7 · applied 2 days ago`.
- **The plan** is §2's, from the active set to the previous one. Its header says where it goes: `back to main@1d0e9aa`, `back to revision 7`, or `back to no rules`.
- **The confirm** is `Roll back hub.local? (y/N)`, default No. "No" prints `Nothing rolled back`.
- **The result** is §2.4's, under `✓ Rolled back in 0.2s · no events dropped`. A rollback that removes a paused rule drops its held events, and the line reads `✓ Rolled back in 0.2s · 3 held events dropped`, as in §1.
- **The git note** is an aside at indent 2 in default fg: it's something to act on, so it isn't dim. Without a commit, `hub.local now runs the previous rules, and git still has the newer ones.`
- **The audit line** is §1's. "Undo" is true: rolling back again restores the set this replaced (ADR-0017 §4).

### 8.2 From the first set

When the active set is revision 1, the previous set is empty:

```text
✓ Found the previous set on hub.local  no rules
✓ No mappings to check

  Plan for hub.local · back to no rules

  - invoice-on-order     not in the previous set · last ran 2 minutes ago
  - notes-to-crm         not in the previous set · never ran

  2 to remove · no rules left

› Roll back hub.local? (y/N)
```

### 8.3 A rollback a contract refuses

If a restored rule no longer fits today's contracts, nothing changes (ADR-0017 §4):

```text
  ✕ Can't roll back: 1 rule in the previous set breaks with today's contracts
    A rollback restores the whole set or nothing, so nothing changed.

    rules/old-weekly-digest.yaml  in main@1d0e9aa
    · /map/week   reads week.number, which week.closed doesn't declare

    Try
    · fix the rule in git, then: koopla rules apply rules/

  E-RULES-INVALID · koopla.dev/docs/errors/rules-invalid
```

- The group title is the rule's `source` in that set, then `in <commit>` dim, since today's file may differ or be gone. There's no line and column: the hub holds the document, not the file.
- The try names `rules/`, the default folder: the rollback had no folder argument.

### 8.4 Nothing to roll back: `E-NOTHING-TO-ROLL-BACK`

```text
  ✕ No rules have been applied to hub.local yet
    There's no earlier set to go back to.

    Try
    · apply your rules: koopla rules apply rules/

  E-NOTHING-TO-ROLL-BACK · koopla.dev/docs/errors/nothing-to-roll-back
```

Exit 1.

## 9. Errors

Every error has the layout of OUTPUT.md §5. Codes and exits are ADR-0017 §9's. `rules/` in a try is the folder as the user typed it, shell-quoted when needed; for `rollback`, it's the default.

| Code                       | Headline                                                              | Why                                                                                                                                                                                                                        | Try                                                                                                                                                                                                                          |
| -------------------------- | --------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `E-OPERATOR-TOKEN-MISSING` | `No operator token`                                                   | `Only the operator can change a hub's rules. Set KOOPLA_OPERATOR_TOKEN in the environment or in .env.local.`                                                                                                               | `· find it where the hub first started: it prints it once` · `· lost it? reset it: koopla-hub --reset-operator-token` · `· in CI, store it as a secret named KOOPLA_OPERATOR_TOKEN`                                          |
| `E-OPERATOR-TOKEN-INVALID` | `KOOPLA_OPERATOR_TOKEN isn't an operator token`                       | `The one in .env.local looks like an app's token (kpl_live_). Operator tokens start with kpl_op_.` Anything else: `The one in the environment doesn't look like a Koopla token. …`                                         | `· set it to the token the hub printed when it first started`                                                                                                                                                                |
| `E-OPERATOR-TOKEN-INVALID` | `The hub at http://localhost:7400 doesn't accept this operator token` | `It may have been reset. KOOPLA_OPERATOR_TOKEN comes from .env.local.` (or `the environment`)                                                                                                                              | `· set it to the hub's current operator token` · `· lost it? reset it: koopla-hub --reset-operator-token`                                                                                                                    |
| `E-RULE-SYNTAX`            | §7                                                                    | §7                                                                                                                                                                                                                         | §7                                                                                                                                                                                                                           |
| `E-RULES-INVALID`          | §6 and §8.3                                                           | §6 and §8.3                                                                                                                                                                                                                | §6 and §8.3                                                                                                                                                                                                                  |
| `E-RULES-CHANGED`          | §5.1                                                                  | §5.1                                                                                                                                                                                                                       | §5.1                                                                                                                                                                                                                         |
| `E-CONTRACTS-CHANGED`      | §5.2                                                                  | §5.2                                                                                                                                                                                                                       | §5.2                                                                                                                                                                                                                         |
| `E-NOTHING-TO-ROLL-BACK`   | §8.4                                                                  | §8.4                                                                                                                                                                                                                       | §8.4                                                                                                                                                                                                                         |
| `E-BAD-ARGUMENT`           | `rule/ isn't a folder`                                                | `Nothing is there. rules apply reads every rule file in a folder.`                                                                                                                                                         | `· apply your rules folder: koopla rules apply rules/`, when `rules/` exists                                                                                                                                                 |
| `E-BAD-ARGUMENT`           | `rules/one.yaml is a file, and rules apply takes a folder`            | `The folder is the whole set: a rule that isn't in it is removed from the hub.`                                                                                                                                            | `· apply its folder: koopla rules apply rules/`                                                                                                                                                                              |
| `E-HUB-UNREACHABLE`        | `Can't reach a hub at http://localhost:7400`                          | pair's whys and sources (`specs/cli-pair.md` §2.2)                                                                                                                                                                         | pair's, with `koopla rules apply rules/ --hub …` in place of `koopla pair --hub …`                                                                                                                                           |
| `E-HUB-UNREACHABLE`        | timed out while applying: `hub.local didn't answer in time`           | `The rules may have been applied.` In `rollback`: `The rules may have been rolled back. If they were, running it again plans a return to main@4f2a91c: answer no.`, naming the commit (or revision) that was active before | `· see where it stands: koopla rules apply rules/`. If it applied, the plan says No changes. In `rollback`: `· see where it stands: koopla rules rollback`, never `rules apply`, whose yes would undo a rollback that landed |
| `E-NOT-A-HUB`              | pair's                                                                | pair's                                                                                                                                                                                                                     | pair's, with this command                                                                                                                                                                                                    |
| `E-HUB-ERROR`              | `hub.local couldn't apply the rules`, `… couldn't roll back`          | the problem's `detail`, cleaned, then `(<problem code>)`                                                                                                                                                                   | `· run it again: koopla rules apply rules/`                                                                                                                                                                                  |

- **No token value ever prints,** in any mode. `E-OPERATOR-TOKEN-INVALID` shows only a known prefix (`kpl_live_`, `kpl_op_`), never more.
- **`koopla-hub --reset-operator-token`** is the hub's command, run where the hub's database is (ADR-0007 §3).
- **Ctrl-C** at the prompt prints nothing and exits 130: nothing is applied. After yes, the apply is one request: Ctrl-C stops waiting, not the hub. Running the command again shows where it stands.

## 10. Flags and help

| Flag          | Command       | What it does                                                                                             |
| ------------- | ------------- | -------------------------------------------------------------------------------------------------------- |
| `[folder]`    | `rules apply` | the rules folder, `rules` by default                                                                     |
| `--hub <url>` | both          | the hub, instead of `KOOPLA_HUB` or localhost. Invalid: pair's `E-BAD-ARGUMENT` (`specs/cli-pair.md` §5) |
| `--yes`       | both          | global. Answers the confirm, after the plan prints                                                       |

- **The help page** (OUTPUT.md §9.9) gains a row in Rules: `rules rollback   Restore the rules from before the last apply`. The help board doesn't show it yet: see the README's known issues.
- **Per-command help:** `koopla rules apply · Apply rule files to the hub`, usage `koopla rules apply [folder]`, `--hub <url>` described as `The hub to apply to, instead of KOOPLA_HUB or localhost`, then `Docs koopla.dev/docs/cli/rules-apply`. `koopla rules rollback · Restore the rules from before the last apply`, with `--hub <url>`, then `Docs koopla.dev/docs/cli/rules-rollback`. Each command has its own docs page, as `init` and `pair` do, and its closing hints (§4.1, §4.2, §8.1) link that page.

## 11. Long and odd data

- **Plain mode** uses words in the 6-character column: `add`, `edit`, `del` for plan items, `ok` for results, `->` for `→`, and `, ` between details. Plan items start at column 0 under the word column, and the header is `Plan for hub.local, main@4f2a91c`:

  ```text
  ok    Read 14 rule files from rules/
  ok    Every mapping matches, 8 apps checked
  Plan for hub.local, main@4f2a91c
  add   notify-on-refund     shop.refund.created -> mailer.send_email
  edit  invoice-on-order     adds map.lines
  edit  notes-to-crm         retry.attempts 3 -> 5
  del   old-weekly-digest    no longer in rules/, last ran 41 days ago
  1 to add, 2 to change, 1 to remove, 10 unchanged
  ```

- **Long rule ids** (over 32) keep a 2-space gap on their own row (OUTPUT.md §8). Ids are subjects and never cut.
- **A wide detail** drops whole items from the end with `…` (OUTPUT.md §8), so the order of items decides what goes first: `+2 more`, then `last ran`, then held events, then queued calls. The first change is never dropped: it wraps. A paused rule's problems are bullets of their own, and wrap.
- **Untrusted text:** rule ids, `hub.name`, file paths, commits and every hub message are cleaned (OUTPUT.md §8). A snapshot covers a hub name with ANSI in it.
- **Folders with spaces** are quoted in every try: `koopla rules apply "my rules/"`.
- **Many rules:** the plan lists every added, changed and removed rule. A first apply of 200 rules lists 200 `+` lines: that is what the user confirms.
- **Counts** pluralise: `1 rule file`, `1 app checked`, `1 to add`, `1 call queued`.

## 12. Snapshots for the build

ADR-0017 §10 lists the command tests. Each state gets `pretty`, `no-color` and `json` snapshots in `cli/test/__snapshots__/commands/rules-apply.<state>.<mode>.txt` and `rules-rollback.<state>.<mode>.txt`. The Designer reviews the pretty ones against this spec and the board:

`apply` (the board), `apply-yes`, `apply-no`, `no-changes`, `needs-answer`, `empty-folder`, `dirty`, `detached`, `not-in-git`, `plain-http`, `changes-several` (`+2 more`), `moved`, `moved-and-changed`, each row of §2.2, `removed-never-ran`, `queued`, `paused-stays`, `paused-resumes`, `paused-removed`, `paused-no-changes` (§2.6), `hub-invalid` (§6), `local-invalid`, `duplicate-id`, `syntax`, `syntax-several`, `multi-document`, `rules-changed`, `contracts-changed-then-applied`, `contracts-changed-three`, `contracts-changed-breaks`, `long-id`, `hub-name-injection`, and one per error of §9. Rollback: `rollback`, `rollback-no`, `rollback-from-first`, `rollback-refused`, `nothing-to-roll-back`, `rollback-rules-changed`.

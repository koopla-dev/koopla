# CLI: `koopla test`, every state (BORG-409, BORG-481)

The "koopla test" artboard (`artboards/cli/test.png`, `source/CliTest.dc.html`) shows one state: a change that breaks two rules, the two ways to fix it, and exit 1. This spec is the target for that state and every other one: no live manifest, no change, safe changes only, breaking changes no rule uses, a version conflict, a large manifest, each error, what `--format github` adds, and whether `koopla.json` is behind the code (§10, BORG-481). Where it changes the board, it says why, and "Known issues in the canvas" in [`../README.md`](../README.md) lists the change.

It builds on [`cli/OUTPUT.md`](../../cli/OUTPUT.md), the kit's spec, and on [ADR-0021](../../docs/adr/0021-koopla-test-the-check-endpoint-ci-tokens-and-output.md), which decides the check endpoint, the token, the exit codes, `TestResult` and the github format, and in §11 what drift is. ADR-0021 §4.2 says which field of the hub's `ContractCheck` feeds each part below. Findings, their `reason` and which rules use them are [ADR-0020](../../docs/adr/0020-compatibility-checker-findings-and-rule-use.md)'s. Samples are pretty mode shown without ANSI, as in OUTPUT.md. Styles are named by role: **bold** subject, _dim_ (bright black) detail, green commands, blue URLs and paths outside the detail. Every sample fits 80 columns, except §7.1's raw workflow commands, which no one reads as text. Sample data is made up.

---

## 1. The failing case (the artboard)

```text
$ npx koopla test

  budget@3.1.0 against hub.local · 2 rules use this app

✓ Compared with v3.0.2, live on hub.local
✓ Compared with the code  koopla.json is up to date

  ✕ add_row     input.amount    number → string     breaking
  ✕ add_row     input.category  now required        breaking
  ✕ add_row     input.currency  removed             breaking
  ✓ add_row     output          matches
  ! sync_row    input.rowId     string → integer    breaking · no rule uses it
  ✓ sync_row    output          2 safe additions

  Rules this would break
  ✕ invoice-to-budget    maps $.amount → add_row.amount
                         doesn't set add_row.category, now required
  ✕ expenses-to-budget   doesn't set add_row.category, now required
                         maps $.currency → add_row.currency

  Two ways to fix it
  1  Keep the old fields and add the new ones beside them (safe)
  2  Release 4.0.0 and update the rules  npx koopla rules apply

✕ 4 breaking changes · 2 passed · 0.6s
exit code 1 · koopla.dev/docs/contracts
```

The board's layout, order, columns and copy, with its data made consistent with ADR-0020: rules read an action's **input**, never its output, so the changes the two rules use are input changes. §1.1 to §1.7 give each part's rules.

**Where it changes the board, and why:**

- **The output changes become input changes.** The board lists `output.amount` and `output.currency` and then says rules break through `add_row.amount` and `add_row.currency`. A rule sets an action's input; no rule reads its output in spec 0.1 (ADR-0020 §5), so those output changes would break nothing. The sample moves them to `input.amount` and `input.currency`, which the two rules' map entries do set.
- **`✓ add_row input matches` goes.** It contradicted `✕ add_row input.category now required` two lines below. A part with a breaking change never gets a `✓` line of its own (§1.3).
- **`sync_row input.rowId` is `!`, not `✕`.** Both rules call `add_row`, so nothing uses `sync_row`. A breaking change that no rule uses can't fail the run (ADR-0021 §5), so it's a warning in yellow, and its tag says why. The sample keeps one, so the failing case shows both kinds side by side.
- **`input.category now required` is used by both rules.** A newly required input field breaks every rule that calls the action and doesn't set it (ADR-0020 §5), so both rules list it.
- **`●` becomes `✕`** in "Rules this would break". `●` means live or online (OUTPUT.md §1). This was already in the known issues.
- **`maps $.amount (number) → …` loses `(number)`.** That is the type in the other app's event, and the check doesn't return the other app's manifest (ADR-0021 §2: a CI token learns only the ids, ends and expressions of rules that use its own app).
- **`npx koopla rules update --app budget` becomes `npx koopla rules apply`.** There is no `rules update` command: rules change in git and reach the hub through `rules apply` (ADR-0017).
- **`✓ Comparing with` becomes `✓ Compared with`.** A result line is past tense (OUTPUT.md §2, "Published", "Applied"). "Comparing" is the spinner's tense.
- **A second step line, `✓ Compared with the code`,** sits under the first. It is the drift check of §10, added after the board was drawn (BORG-481). The samples in §2 to §9 show the contract check only and leave it out; every run that gets past the first step prints it.

### 1.1 The header

`  budget@3.1.0 against hub.local · 2 rules use this app`, at indent 2, then a blank line.

- `budget@3.1.0` is `koopla.json`'s `app` and `version`, bold. The rest is dim: `against`, the response's `hub.name`, then `using`.
- **One space** after the subject, as on the board, because `against …` finishes the sentence (as `specs/cli-rules.md` §1's read line).
- `using` counts: `1 rule uses this app`, `2 rules use this app`, `no rules use this app`.
- **It prints after the step returns,** because `hub.name` and `using` come from the response (ADR-0021 §4.2). While the request runs, only the spinner shows. A run that stops before the response prints no header.

### 1.2 The step

Spinner `Fetching the live contract` (the board), then:

| `live`     | Result line                                                       |
| ---------- | ----------------------------------------------------------------- |
| a manifest | `✓ Compared with v3.0.2, live on hub.local`                       |
| `null`     | `✓ budget isn't on hub.local yet · its first deploy adds it` (§2) |

- `v3.0.2` bold, the rest default fg, as on the board. The `v` is the board's: it reads as "version" in a sentence, where `budget@3.1.0` is an identifier.
- One blank line before it, as on the board. The code step's line (§10.1) follows it with no blank between, and the blank line comes after that.

### 1.3 One line per part

A **part** is an action's input or output, or an event's payload. The lines are built from `koopla.json`, `live` and the findings (`lines.ts`, ADR-0021 §4.2), at indent 2, in the report's order: actions by name, then events by name, and in each, input before output.

| What                                                 | Lines                                                                                       |
| ---------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| a part with no findings                              | one: `✓ add_row  output  matches`                                                           |
| a part with safe findings only                       | one: `✓ sync_row  output  2 safe additions`. `1 safe change` when any isn't a `field_added` |
| a part with a breaking finding                       | one per finding at it, in the report's order: breaking ones and safe ones (§1.4)            |
| an action or event only in `koopla.json` (`*_added`) | one: `✓ export_csv  action  added`. Its parts get no lines                                  |
| an action or event only in `live` (`*_removed`)      | one: `✕ close_month  action  removed  breaking`, or `!` when no rule uses it. No part lines |

**Columns,** as on the board:

1. The symbol, then one space.
2. The action or event name, default fg, padded to the longest in the block plus 4.
3. The field, default fg: the part (`input`, `output`, `payload`), then the finding's `path` joined by `.`: `input.category`, `payload.customer.email`. `action` or `event` for a whole one. Padded to the longest plus 2.
4. The reason, dim: the finding's `reason` as the hub wrote it, cleaned. `matches`, `N safe additions` and `added` are the CLI's. Padded to the longest reason on a line that has a tag, plus 4.
5. The tag, on finding lines only: `breaking` red for a breaking finding a rule uses; `breaking` yellow then `· no rule uses it` dim for one no rule uses; `safe` dim for a safe finding in a part that also has a breaking one.

- **Symbols:** `✕` red for a breaking finding a rule uses, `!` yellow for one no rule uses, `✓` green for everything else. The symbol is what decides the exit code (§1.6), so a glance down the column shows it.
- **Safe findings in a broken part are listed,** each with `✓` and `safe`. A part summary such as `✓ add_row input 1 safe addition` beside a `✕ add_row input…` line would contradict it, which is the board's own mistake. The person about to change that part sees all its changes.
- **Merged findings** (an array and its items, ADR-0020 §3.4) have reasons joined with `; ` by the hub. They print as one line, as the hub sends them.
- **Field names** that contain `.`, a space or a quote print as a JSON string: `input."unit.price"`. `--json` has the path as an array.
- **Line and column in `koopla.json` aren't printed here.** They don't fit in 80 columns beside the board's four columns. `--json` and `--format github` carry them (§6, §7).

### 1.4 Rules this would break

Printed when `report.affected` isn't empty: the kit's section block, `Rules this would break` bold at indent 2, then one item per affected rule.

- **The item:** red `✕` at indent 2, the rule id in default fg (as on the board) padded to the longest id plus 3, then what the rule uses, dim, with `→` in default fg (OUTPUT.md §1).
- **One line per use,** the first beside the id and the rest under it, at the same column. Each finding that lists the rule gives one use:

  | The rule uses the finding                   | Line                                                 |
  | ------------------------------------------- | ---------------------------------------------------- |
  | through a map entry (`fields`)              | `maps $.amount → add_row.amount`, one line per entry |
  | a new required input field it doesn't set   | `doesn't set add_row.category, now required`         |
  | an action it calls, removed                 | `calls close_month, which is removed`                |
  | an event it runs on, removed                | `runs on row.deleted, which is removed`              |
  | an action's input as a whole (`path` empty) | `calls add_row, whose input changed`                 |
  - `maps <expression> → <target>.<field>`: the expression is the rule's map entry from the response's `rules[].map`; the target is the rule's `call`, written without the app when it's this app's action (`add_row.amount`, as on the board) and with it otherwise (`ledger.add_entry.amount`, for a rule on this app's event).
  - Identical lines (two findings through one entry) print once.

- **Order:** rules in the order of the first breaking finding each uses, as listed above, so the section reads in the same order as the lines; ties by id. Uses in the report's order.
- **Only breaking findings** give uses here. A rule that a safe finding touches isn't listed.
- **Expressions are code, never cut** (OUTPUT.md §8). A long one wraps under the use column. Runs of whitespace, newlines included, print as one space; `--json` keeps them raw.

### 1.5 Two ways to fix it

Printed when `report.affected` isn't empty: `Two ways to fix it` bold at indent 2, then two items at indent 2: the number dim, two spaces, the text in default fg.

1. `Keep the old fields and add the new ones beside them` then `(safe)` dim. The board's words, for every kind of change.
2. `Release ` then the version bold, then ` and update the rules`, two spaces, the command green: `npx koopla rules apply`. The version is `nextVersion`, or `koopla.json`'s `version` when `nextVersion` is `null` (its major is already above the live one's).

### 1.6 The summary and the closing line

At column 0, one blank line after the last section:

| Outcome                                            | Summary                                                  | Exit |
| -------------------------------------------------- | -------------------------------------------------------- | ---- |
| a rule uses a breaking change                      | `✕ 4 breaking changes · 2 passed · 0.6s` (the board)     | 1    |
| breaking changes, no rule uses them, a bump needed | `! 1 breaking change, no rule uses it · 3 passed · 0.5s` | 0    |
| the same, the major already bumped                 | `✓ 1 breaking change, no rule uses it · 3 passed · 0.5s` | 0    |
| safe changes only                                  | `✓ No breaking changes · 5 passed · 0.5s`                | 0    |
| no change                                          | `✓ No changes · 4 passed · 0.4s`                         | 0    |
| no live manifest                                   | `✓ Nothing to compare · 0.4s`                            | 0    |

- **The first part is in the symbol's colour,** symbol included, as on the board's red `✕ 4 breaking changes`. The rest is dim.
- **Breaking changes** count every breaking finding, used or not: the board's 4 includes `!` lines. `1 breaking change`; `no rule uses them` for several.
- **Passed** counts the parts and whole actions or events with no breaking finding: each `✓` line of the summary kind, and each part a collapsed line stands for (§5). A `✓ … safe` line inside a broken part doesn't count: its part failed.
- **The time** is the whole run, in the kit's durations (OUTPUT.md §8).
- **The closing line,** right under it with no blank line, dim: `exit code 1 · koopla.dev/docs/contracts`. It states the outcome where a log ends, and `0` on every exit-0 run. A run that ends in an error block (§3, §4) has the block's footer instead, and no closing line.
- `E-RULES-INCOMPATIBLE` is returned with `failed(result, …)` as a failure, not a thrown error (ADR-0021 §5), so pretty and plain print no error block: the summary and the rules section say it. `--json` carries the `error` object, and `--format github` its annotation (§7).

### 1.7 A rule that uses a breaking change and a version conflict at once

The run fails with `E-RULES-INCOMPATIBLE` (ADR-0021 §5). The conflict prints as its own line, after "Two ways to fix it" and before the summary, in the kit's line-with-fix shape:

```text
  2  Release 4.0.0 and update the rules  npx koopla rules apply

✕ hub.local already has budget@3.1.0, and it's different
    Set version to 4.0.0 in koopla.json, or the deploy gets version_conflict.

✕ 4 breaking changes · 2 passed · 0.6s
exit code 1 · koopla.dev/docs/contracts
```

`budget@3.1.0` bold. The fix line names `nextVersion`, or says `Bump version in koopla.json, or the deploy gets version_conflict.` when it is `null`.

## 2. No live manifest

```text
$ npx koopla test

  budget@1.0.0 against hub.local · no rules use this app

✓ budget isn't on hub.local yet · its first deploy adds it

✓ Nothing to compare · 0.4s
exit code 0 · koopla.dev/docs/contracts
```

- **No part lines.** The report is empty, and listing every part as new says nothing the user doesn't know.
- `budget` bold, `on hub.local yet` default fg, the detail dim. `using` is always 0 here (ADR-0021 §2).

## 3. A version conflict: `E-VERSION-CONFLICT`

`publish` is `conflict` and no rule is affected: the contract changed and the version didn't, so the deploy would fail. The comparison prints as usual, then the kit's error block:

```text
$ npx koopla test

  budget@3.0.2 against hub.local · 2 rules use this app

✓ Compared with v3.0.2, live on hub.local

  ✓ add_row     input   matches
  ✓ add_row     output  1 safe addition
  ✓ sync_row    input   matches
  ✓ sync_row    output  matches

✓ No breaking changes · 4 passed · 0.5s

  ✕ hub.local already has budget@3.0.2, and it's different
    A published version can't change: the deploy would get version_conflict.

    Try
    · bump version in koopla.json, then: koopla test

  E-VERSION-CONFLICT · koopla.dev/docs/errors/version-conflict
```

- **The summary stays green.** The contract is compatible; it's the version that fails, and the block says so. The block's footer ends the output, so there's no closing line. Exit 1.
- **The headline** is pair's (`specs/cli-pair.md` §6) with the hub's name in place of "The hub": the name is known here.
- **The try** names the version when `nextVersion` is set (breaking changes no rule uses, under an unbumped version): `· set version to 4.0.0 in koopla.json, then: koopla test`. Then `W-MAJOR-VERSION-NEEDED` (§4.4) doesn't print: the try says the same.
- **The stored version may not be the live one:** `koopla.json` at `3.0.1` while `3.0.2` is live. The headline names `koopla.json`'s version, and the step line still names the live one.

## 4. Passing states

### 4.1 No change

```text
  budget@3.0.2 against hub.local · 2 rules use this app

✓ Compared with v3.0.2, live on hub.local

  ✓ add_row     input   matches
  ✓ add_row     output  matches
  ✓ sync_row    input   matches
  ✓ sync_row    output  matches

✓ No changes · 4 passed · 0.4s
exit code 0 · koopla.dev/docs/contracts
```

The same output whether `version` was bumped or not (`publish` is `new` or `unchanged`): neither changes what a deploy does to rules.

### 4.2 Safe changes only

```text
  ✓ add_row       input   1 safe change
  ✓ add_row       output  matches
  ✓ export_csv    action  added
  ✓ sync_row      input   matches
  ✓ sync_row      output  2 safe additions

✓ No breaking changes · 5 passed · 0.5s
exit code 0 · koopla.dev/docs/contracts
```

### 4.3 A safe change in a broken part

The lines of one part when it has both:

```text
  ✕ add_row    input.amount  number → string    breaking
  ✓ add_row    input.note    added              safe
  ✓ add_row    output        matches
```

### 4.4 Breaking changes that no rule uses: `W-MAJOR-VERSION-NEEDED`

```text
  budget@3.1.0 against hub.local · 2 rules use this app

✓ Compared with v3.0.2, live on hub.local

  ✓ add_row     input            matches
  ! add_row     output.currency  removed    breaking · no rule uses it
  ✓ sync_row    input            matches
  ✓ sync_row    output           matches

! 1 breaking change needs a new major version  3.1.0 → 4.0.0
    No rule uses it, but other apps may. Set version to 4.0.0 in koopla.json.

! 1 breaking change, no rule uses it · 3 passed · 0.5s
exit code 0 · koopla.dev/docs/contracts
```

- **The warning** prints when `nextVersion` is set and no rule is affected, after the lines and before the summary. Its fix line is default fg at indent 4: it's what to do. `3.1.0 → 4.0.0` is the detail, dim, with `→` reading "becomes" (OUTPUT.md §1).
- `2 breaking changes need …`; `No rule uses them, but other apps may.`
- **When a rule is affected** the warning doesn't print: "Two ways to fix it" already names the version. `--json`'s `next_version` holds it either way.
- **When the major is already bumped** (`nextVersion` is `null`), there's no warning and the summary's symbol is `✓` (§1.6).
- JSON: `{ "code": "W-MAJOR-VERSION-NEEDED", "message": "1 breaking change needs a new major version. No rule uses it, but other apps may. Set version to 4.0.0 in koopla.json.", "version": "4.0.0" }`.
- Catalogue summary: `A breaking change that no rule uses still needs a new major version, because other callers may rely on it.`

### 4.5 Actions and events

Removed and added actions and events, and changes to a payload:

```text
  ✓ add_row        input          matches
  ✓ add_row        output         matches
  ✕ row.added      payload.total  number → string | null    breaking
  ✕ row.deleted    event          removed                   breaking

  Rules this would break
  ✕ budget-to-ledger   maps $.total → ledger.add_entry.amount
  ✕ purge-ledger       runs on row.deleted, which is removed
```

## 5. A large manifest: unchanged parts collapsed

When there are more than 8 parts and whole actions or events in all, the parts with no findings collapse into one line, last in the list. Every part with a finding still prints:

```text
  budget@3.1.0 against hub.local · 6 rules use this app

✓ Compared with v3.0.2, live on hub.local

  ✕ add_row        input.amount  number → string    breaking
  ! close_month    action        removed            breaking · no rule uses it
  ✓ export_csv     output        1 safe addition
  ✓ 46 other parts match

  Rules this would break
  ✕ invoice-to-budget   maps $.amount → add_row.amount

  Two ways to fix it
  1  Keep the old fields and add the new ones beside them (safe)
  2  Release 4.0.0 and update the rules  npx koopla rules apply

✕ 2 breaking changes · 47 passed · 0.7s
exit code 1 · koopla.dev/docs/contracts
```

- **8 or fewer** list every part, as on the board's 4. The threshold is on the total, so a small app always reads like the board.
- **The collapsed line** is `✓` green, then `46 other parts match` in default fg, and it doesn't count towards the column widths. `1 other part matches`. With no other parts it doesn't print.
- **The same in plain mode.** A part that matches carries nothing beyond its count, so the log loses nothing; it isn't a cut list (OUTPUT.md §8 is about lists a reader acts on). JSON lists findings only, as always.
- **No finding is ever collapsed or capped.** A change to a shared schema prints at every part that reaches it (ADR-0020 §3.2): that is how many places it breaks.
- **A part too large to compare** is one breaking `schema_changed` at its root, with the hub's reason: `✕ add_row  input  too large to compare node by node  breaking`.

## 6. Errors

Every error has the layout of OUTPUT.md §5. Codes and exits are ADR-0021 §5's. A failure while reading `koopla.json`, the hub or the token prints only its error, before any request (ADR-0021 §4.3). A failure of the request ends the spinner in the error, with no header.

| Code                 | Headline                                                              | Why                                                                                                                                                                                                                                             | Try                                                                                                                                                        |
| -------------------- | --------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `E-TOKEN-MISSING`    | `No token to check budget with`                                       | `test sends koopla.json to the hub with this app's token or its CI token. Set KOOPLA_TOKEN in the environment or in .env.local.`                                                                                                                | `· on your laptop, pair this app: koopla pair` · `· in CI, store a CI token as the secret KOOPLA_TOKEN: koopla.dev/docs/contracts`                         |
| `E-TOKEN-INVALID`    | malformed: `KOOPLA_TOKEN isn't an app or CI token`                    | `The one in .env.local looks like the operator token (kpl_op_). test takes the app's token (kpl_live_) or a CI token (kpl_ci_).` Anything else: `The one in the environment doesn't look like a Koopla token. …`, then the same second sentence | `· on your laptop, pair this app: koopla pair` · `· in CI, set it to budget's CI token`                                                                    |
| `E-TOKEN-INVALID`    | `401`: `The hub at https://hub.example.com doesn't accept this token` | `It may have been revoked. KOOPLA_TOKEN comes from the environment.` (or `.env.local`)                                                                                                                                                          | a `kpl_ci_` token: `· create a new CI token for budget and update the secret: koopla.dev/docs/contracts`. A `kpl_live_` token: `· pair again: koopla pair` |
| `E-TOKEN-OTHER-APP`  | `KOOPLA_TOKEN belongs to another app, not budget`                     | `A token checks only its own app's contract. KOOPLA_TOKEN comes from the environment.` (or `.env.local`)                                                                                                                                        | `· run it in budget's folder with budget's token` · `· in a monorepo, give each app its own CI token`                                                      |
| `E-SCOPE-MISSING`    | `This token can't check contracts`                                    | `It has neither contracts:check nor contracts:publish. KOOPLA_TOKEN comes from .env.local.` (or `the environment`)                                                                                                                              | `· in CI, use a CI token: koopla.dev/docs/contracts` · `· on your laptop, pair with a code that grants contracts:publish: koopla pair`                     |
| `E-MANIFEST-MISSING` | `No koopla.json in this folder`                                       | `test checks this app's koopla.json, so it runs in the app's root.`                                                                                                                                                                             | `· describe this app first: koopla init` · `· in CI, set the step's working-directory to the app's folder`                                                 |
| `E-MANIFEST-YAML`    | `This app has koopla.yaml, and test checks koopla.json`               | `The SDK publishes koopla.json only.`                                                                                                                                                                                                           | `· convert it to koopla.json, then: koopla test`                                                                                                           |
| `E-MANIFEST-INVALID` | local: `koopla.json isn't a valid manifest`                           | `Nothing was sent to the hub.` Then the problems, as in pair. A problem at the document's root shows its pointer as `/`, as in `specs/cli-rules.md` §6, never a blank column                                                                    | `· fix it, then: koopla test`                                                                                                                              |
| `E-MANIFEST-INVALID` | `422`: `The hub refused koopla.json`                                  | `It doesn't pass the hub's manifest check.` Then the problems                                                                                                                                                                                   | `· fix it, then: koopla test`                                                                                                                              |
| `E-VERSION-CONFLICT` | §3                                                                    | §3                                                                                                                                                                                                                                              | §3                                                                                                                                                         |
| `E-HUB-UNREACHABLE`  | `Can't reach a hub at http://localhost:7400`                          | pair's whys and sources (`specs/cli-pair.md` §2.2). In CI with no hub set: see below                                                                                                                                                            | pair's, with `koopla test --hub …` in place of `koopla pair --hub …`                                                                                       |
| `E-HUB-UNREACHABLE`  | timed out: the same headline                                          | `hub.local didn't answer in time.` with the address's host                                                                                                                                                                                      | `· run it again: koopla test`. A check changes nothing, so it's safe to repeat                                                                             |
| `E-NOT-A-HUB`        | pair's                                                                | pair's                                                                                                                                                                                                                                          | pair's, with this command                                                                                                                                  |
| `E-HUB-ERROR`        | `The hub couldn't check koopla.json`                                  | the problem's `detail`, cleaned, then `(<problem code>)`                                                                                                                                                                                        | `· run it again: koopla test`                                                                                                                              |
| `E-BAD-ARGUMENT`     | `--format github and --json can't be used together`                   | `Each is a machine format, and a run prints one.`                                                                                                                                                                                               | `· annotations on a pull request: koopla test --format github` · `· or JSON: koopla test --json`                                                           |
| `E-BAD-ARGUMENT`     | `test has no format "xml"`                                            | `--format takes text or github.`                                                                                                                                                                                                                | `· for pull-request annotations: koopla test --format github`                                                                                              |
| `E-BAD-ARGUMENT`     | `--hub` invalid: pair's (`specs/cli-pair.md` §5)                      | pair's                                                                                                                                                                                                                                          | pair's, with this command                                                                                                                                  |

- **The hub in CI.** When `CI` is set and the hub is the localhost default (no `--hub` or `KOOPLA_HUB`), `E-HUB-UNREACHABLE`'s why is `KOOPLA_HUB isn't set, so test tried localhost.` and its one try is `· set KOOPLA_HUB in the job's env to an address the runner can reach`. That is the usual first CI failure, and "start one with docker" would be the wrong advice there. ADR-0021 §8's README explains reachability.
- **`budget`** in the token errors is `koopla.json`'s `app`, read before the token. Without a readable `koopla.json` the manifest error comes first.
- **No token value ever prints,** in any mode. The malformed token's why names only a known prefix (`kpl_op_`, `kpl_live_`, `kpl_ci_`), never more.
- **The headlines name `KOOPLA_TOKEN`,** the one variable `test` reads (ADR-0021 §4.1). `KOOPLA_OPERATOR_TOKEN` is never read or named.
- **A `403` names the app** in the `app` detail. When it's a third app (the token is for `invoicer`), the why still doesn't print it: the CLI didn't send it, and an id the user didn't choose is noise. `details.app` has it in JSON.
- **Exit codes:** 1 for every row but `E-BAD-ARGUMENT` (2) and `E-HUB-UNREACHABLE` (3). Ctrl-C during the request prints nothing and exits 130: the check changed nothing.
- **Catalogue summaries** for the new codes: `E-TOKEN-MISSING` `Neither KOOPLA_TOKEN nor .env.local holds a token, so the hub can't check this app.`; `E-TOKEN-INVALID` `KOOPLA_TOKEN isn't an app or CI token, or the hub doesn't accept it.`; `E-TOKEN-OTHER-APP` `KOOPLA_TOKEN belongs to another app than koopla.json's.`

### 6.1 Plain HTTP: `W-PLAIN-HTTP`

Pair's warning, before the spinner, naming the token's kind:

```text
! The CI token will cross the network unencrypted  plain HTTP to hub.lan
    Fine on a network you trust. Otherwise serve the hub over HTTPS first.
```

`The app token` for a `kpl_live_` token. The catalogue summary stays as `specs/cli-rules.md` §3.2 widened it.

## 7. `--format github`

The same run in a GitHub Actions log, plus annotations on the pull request's files. ADR-0021 §7 decides the mechanism; this is what the annotations say.

### 7.1 The log

Actions' log isn't a TTY, so the run prints in plain mode (pretty under `FORCE_COLOR`), between the stop and resume commands, then the annotations. Raw stdout of the failing case:

```text
::stop-commands::6f0e3b6a-…
budget@3.1.0 against hub.local, 2 rules use this app

ok    Compared with v3.0.2, live on hub.local

fail  add_row     input.amount    number -> string     breaking
fail  add_row     input.category  now required         breaking
fail  add_row     input.currency  removed              breaking
ok    add_row     output          matches
warn  sync_row    input.rowId     string -> integer    breaking, no rule uses it
ok    sync_row    output          2 safe additions

Rules this would break
fail  invoice-to-budget    maps $.amount -> add_row.amount
                           doesn't set add_row.category, now required
fail  expenses-to-budget   doesn't set add_row.category, now required
                           maps $.currency -> add_row.currency

Two ways to fix it
1  Keep the old fields and add the new ones beside them (safe)
2  Release 4.0.0 and update the rules  npx koopla rules apply

fail  4 breaking changes, 2 passed, 0.6s
exit code 1, koopla.dev/docs/contracts
::6f0e3b6a-…::
::error file=apps/budget/koopla.json,line=21,col=9,title=add_row input.amount breaks 1 rule::number → string%0ARule invoice-to-budget maps $.amount → add_row.amount.%0AKeep the old fields and add the new ones beside them, or release 4.0.0 and update the rules.
…
```

GitHub hides the workflow-command lines, so the job log reads as plain output. Plain mode is OUTPUT.md §4's, the same as `NO_COLOR`, with the kit's blank lines between blocks, and the closing line's link without `https://`, as every command's closing line prints it in plain mode.

### 7.2 What each annotation says

| What                                    | Level     | Title                                                    | Message, one item per line                                                                                                                                                                                        |
| --------------------------------------- | --------- | -------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| a breaking finding a rule uses          | `error`   | `add_row input.amount breaks 1 rule`, `… breaks 2 rules` | the reason; then one line per rule, `Rule invoice-to-budget maps $.amount → add_row.amount.` with §1.4's use; then `Keep the old fields and add the new ones beside them, or release 4.0.0 and update the rules.` |
| a breaking finding no rule uses         | `warning` | `sync_row input.rowId is a breaking change`              | the reason; then `No rule uses it, but other apps may.` and, when `nextVersion` is set, `Release it as 4.0.0.`                                                                                                    |
| `publish` is `conflict`                 | `error`   | `hub.local already has budget@3.1.0`                     | `It has a different contract, and a published version can't change: the deploy would get version_conflict.` then `Set version to 4.0.0.` or `Bump the version.`                                                   |
| `E-RULES-INCOMPATIBLE` (the failed run) | `error`   | `E-RULES-INCOMPATIBLE`                                   | `4 breaking changes · 2 rules would break on hub.local` then the docs URL                                                                                                                                         |
| any thrown error                        | `error`   | its code: `E-TOKEN-MISSING`                              | the headline, then the why, then the docs URL                                                                                                                                                                     |

- **Titles are a subject and a verdict,** short enough for the file view's one-line header. A rule that uses one finding through two entries counts once.
- **Messages are plain text:** no glyphs other than `→`, no ANSI. `→` is UTF-8, which annotations render.
- **Where:** each finding at its `location` (ADR-0021 §7), the conflict at `/version`, errors with no file. A safe finding has no annotation.
- **One annotation per problem.** When the run's error is `E-VERSION-CONFLICT` (§3), the conflict's annotation at `/version` is its annotation: no second one without a file says the same.
- **Order:** findings in the report's order, then the conflict, then the run's error. All are written; GitHub shows the first 10 errors and 10 warnings of a step, and the summary line in the log counts all of them.
- **A failed run's annotation without a file** is what shows on the run's summary page, so a reader who never opens the log sees why the check is red.
- **Untrusted data stays data:** every name, rule id, expression and hub message is between the stop and resume commands in the log, and escaped in an annotation. A snapshot covers a field named `::error::x` and an expression with a newline.

## 8. Flags and help

| Flag                      | What it does                                                                                                               |
| ------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| `--hub <url>`             | the hub, instead of `KOOPLA_HUB` or localhost. Invalid: pair's `E-BAD-ARGUMENT`                                            |
| `--format <text\|github>` | `github` adds pull-request annotations. `text` is the default. Only `test` has it, so only its help lists it (ADR-0021 §7) |
| `--json`                  | global. `TestResult` (ADR-0021 §6). Not with `--format github`                                                             |

- **The help page** gains the help board's row in Contracts: `test             Check this app against its live contract`. The group shows once `test` is registered (OUTPUT.md §9.9).
- **Per-command help:** `koopla test · Check this app against its live contract`, usage `koopla test`, `--hub <url>` described as `The hub to check against, instead of KOOPLA_HUB or localhost`, `--format <text|github>` as `github adds annotations to pull requests`, then `Docs koopla.dev/docs/cli/test`.
- **No flag takes a token** (ADR-0021 §4.1). `--yes` changes nothing: `test` never asks.

## 9. Long and odd data

- **Plain mode** uses words in the 6-character column: `ok`, `fail`, `warn`; `->` for `→`; `, ` between details. Section titles and the header start at column 0, as §7.1 shows. Nothing is wrapped or dropped.
- **Long names** (over 32) keep a 2-space gap on their own row (OUTPUT.md §8). Action, event and rule ids, and field paths, are subjects and never cut.
- **A wide part line** first drops whole detail items from the end with `…`: `· no rule uses it` first. If it is still too wide, it wraps at the last space that fits, and the rest continues at indent 4, under the name. The tag `breaking` is never split, and never left to the terminal's soft wrap:

  ```text
    ✕ reconcile_quarterly_bank_statement_rows  input.amount  number → string
      breaking
  ```

- **A rule id over 32** prints alone on its row, and its uses follow it at indent 4, one per line, so a long target has the width of the line:

  ```text
    Rules this would break
    ✕ quarterly-bank-statements-to-budget-reconciliation
      maps $.amount → reconcile_quarterly_bank_statement_rows.amount
  ```

  Rules with shorter ids in the same block keep their column, capped at 32.

- **Untrusted text:** `hub.name`, names, paths, reasons, rule ids and expressions are cleaned (OUTPUT.md §8). A snapshot covers a hub name with ANSI in it.
- **Counts** pluralise: `1 rule uses this app`, `1 breaking change`, `1 safe addition`, `1 other part matches`.
- **Display width** is measured in cells, so a CJK field name keeps the columns aligned.

## 10. Drift: `koopla.json` behind the code

`koopla test` checks `koopla.json` against the hub. When the code has changed and nobody re-ran `koopla init`, that check compares a contract the code no longer serves. A second step says so. [ADR-0021 §11](../../docs/adr/0021-koopla-test-the-check-endpoint-ci-tokens-and-output.md#11-drift-kooplajson-behind-the-code-borg-481) fixes the data: drift is exactly the `koopla.json` part of `koopla init --dry-run --yes`'s plan, it is the warning `W-MANIFEST-DRIFT`, and it never changes the exit code. This section sets what it says.

**The shape, in one line each:** the code step's line sits under the contract step's line at the top. When `koopla.json` is behind, what `koopla init` would change and the warning come last, just above the summary. That way the contract's own lines stay together, and the warning sits where a log is read from: its end.

### 10.1 The step

Spinner `Reading the code`, after the contract step returns (ADR-0021 §11.5), then one line right under the contract step's result, with no blank line between them:

| `drift.status` | Line                                                          |
| -------------- | ------------------------------------------------------------- |
| `current`      | `✓ Compared with the code  koopla.json is up to date`         |
| `behind`       | `✓ Compared with the code  koopla.json is behind · 2 changes` |
| `skipped`      | an aside, one per reason (§10.4)                              |

- **`✓` even when behind,** as the contract step reads `✓ Compared with v3.0.2` above a failing contract: the step did its job. The verdict comes at the end, in the warning (§10.3), as the contract's comes in the summary. The two `Compared with` lines read as a pair: the same file, compared with the hub and with the code.
- **Styles:** `Compared with the code` default fg, the detail dim. `2 changes` counts the change lines of §10.2: `1 change`.
- **The order on screen:** the header and the contract step's line print when the check returns (§1.1). The code step's spinner then runs under them, and its line replaces it. The part lines and everything after print once both steps are done.
- **No line** when the run stops at the contract step (an error of §6): the code step never runs. The runs that fail with a result (`E-RULES-INCOMPATIBLE`, `E-VERSION-CONFLICT`) do run it, and print it.

### 10.2 `behind`: what `koopla init` would change

A section, after everything the contract prints (the part lines, "Rules this would break", "Two ways to fix it", the conflict line of §1.7 and `W-MAJOR-VERSION-NEEDED`) and before the warning:

```text
  What koopla init would change
  + row.archived    event · app.event · src/events.ts:18
  ~ add_row         input adds note · input.amount is now string, was number
  ~ Category        schema · adds icon
```

- **The title** is the kit's section title, bold at indent 2, as `Rules this would break` is.
- **The items are `koopla init`'s plan items, word for word** (`specs/cli-init.md` §6.1, `commands/shared/plan.ts`): the same markers and colours (`+` green, `~` yellow, `-` red), the same order (added, changed, removed; in each, actions, events, then schemas), the same name column and the same details, at most two then `+3 more`. A person who runs `koopla init` next sees these lines again in its plan.
- **What can appear,** given `--yes` (ADR-0021 §11.1): `~` for an action, event or schema whose shape changed; `+` for an action or event declared with the SDK that `koopla.json` lacks, with init's origin (`event · app.event · src/events.ts:18`, as `specs/cli-init.md` §1 labels a declaration); `-` for a schema nothing uses now (`schema · nothing uses it now`). No `- … not chosen` or `no code found` line: `--yes` never removes an action or event.
- **No plan summary** (`2 to change · 6 unchanged`): the step line has the count, and this isn't a plan anyone confirms.
- **No cap.** Every change prints, as in init's plan: a reader acts on each.

### 10.3 `W-MANIFEST-DRIFT`

Right after the section, one blank line between, in the kit's two-line warning shape (OUTPUT.md §9.3):

```text
! This checked koopla.json, which is behind the code
    Update it with npx koopla init, then run npx koopla test again.
```

- **The line:** `!` yellow, `koopla.json` bold, the rest default fg. It says what the result above is worth: the contract that was checked isn't the one the code serves.
- **The fix line,** default fg at indent 4, both commands green, with the kit's runner prefix. It is the order that clears the warning and re-checks the real contract.
- **Plain:** `warn  This checked koopla.json, which is behind the code`, the fix under the word column.
- **JSON,** in `warnings`, the command without a runner as everywhere in JSON:

  ```json
  {
    "code": "W-MANIFEST-DRIFT",
    "message": "This checked koopla.json, which is behind the code. Update it with koopla init, then run koopla test again.",
    "changes": 2
  }
  ```

  The message is the line and its fix, as the kit builds every warning's, so it carries no count. `changes` counts `drift.changes`. `next` gains `koopla init` (ADR-0021 §11.6).

- **Catalogue summary:** `koopla.json is behind the code, so koopla test checked an older contract than the one the app serves.`

### 10.4 `skipped`: one line, and why

An aside at indent 2 (OUTPUT.md §9.3), in the code step's place under the contract step's line. No section and no warning follow:

| `reason`        | Line                                                                          |
| --------------- | ----------------------------------------------------------------------------- |
| `no_project`    | `  Didn't compare with the code · no package.json beside koopla.json`         |
| `not_installed` | `  Didn't compare with the code · install the app's dependencies to compare`  |
| `nothing_found` | `  Didn't compare with the code · init finds no actions or events in it`      |
| `scan_failed`   | `  Didn't compare with the code · reading it failed: Unexpected token (3:14)` |

- **Styles:** `Didn't compare with the code` default fg, the reason dim. `not_installed`'s reason is an instruction, so it is default fg, not dim: nothing someone needs in order to act is only dim (OUTPUT.md §2). It names no command, since `drift` doesn't carry the package manager and `npm ci`, `pnpm install` and `yarn install` are all right (ADR-0021 §11.7).
- **No symbol.** It isn't done (`✓`), and it isn't a warning (`!`): a run without the install step is a choice the README offers for a faster job, and a hand-written manifest has no code to compare. It is a fact about this run, so it is an aside. It stays one line every run, so a log always says whether the code was compared.
- **`scan_failed`'s message** is the error's, cleaned as untrusted text (OUTPUT.md §8). It is never dropped: it's the one clue for a bug report. A long one wraps under the aside, at its indent, as advice does (OUTPUT.md §8). `--json` keeps it in `drift.message`.
- **Plain:** the same words at indent 2, as init's `  Dry run, nothing written`.

### 10.5 The summary doesn't mention drift

The summary and the closing line keep §1.6's meaning: the contract check and the exit code. They don't change when `koopla.json` is behind.

- **One verdict per line.** The summary's symbol is the exit code at a glance (§1.6). A drift item there would put a yellow word into a green or red line that drift can't change.
- **The warning is right above it,** so a reader who looks only at the end of the log still sees both: `! This checked koopla.json …` and then the verdict on what was checked.
- **The time** in the summary is still the whole run, the code step included.

### 10.6 `behind`, with a passing contract

The code changed after the last `koopla init`: `add_row` takes a `note` and its `amount` is now a string, and a new event is declared with the SDK. `koopla.json` still has the old shapes, so the contract check finds nothing:

```text
$ npx koopla test

  budget@3.0.2 against hub.local · 2 rules use this app

✓ Compared with v3.0.2, live on hub.local
✓ Compared with the code  koopla.json is behind · 2 changes

  ✓ add_row     input   matches
  ✓ add_row     output  matches
  ✓ sync_row    input   matches
  ✓ sync_row    output  matches

  What koopla init would change
  + row.archived    event · app.event · src/events.ts:18
  ~ add_row         input adds note · input.amount is now string, was number

! This checked koopla.json, which is behind the code
    Update it with npx koopla init, then run npx koopla test again.

✓ No changes · 4 passed · 1.4s
exit code 0 · koopla.dev/docs/contracts
```

Exit 0. This is the case drift exists for: `input.amount is now string` is a breaking change the contract check couldn't see. After `koopla init`, `koopla test` reports it as `✕ add_row input.amount number → string`.

### 10.7 `behind`, with a failing contract

The board's case (§1), with one schema behind the code. The top:

```text
✓ Compared with v3.0.2, live on hub.local
✓ Compared with the code  koopla.json is behind · 1 change
```

The end:

```text
  Two ways to fix it
  1  Keep the old fields and add the new ones beside them (safe)
  2  Release 4.0.0 and update the rules  npx koopla rules apply

  What koopla init would change
  ~ Category    schema · adds icon

! This checked koopla.json, which is behind the code
    Update it with npx koopla init, then run npx koopla test again.

✕ 4 breaking changes · 2 passed · 1.6s
exit code 1 · koopla.dev/docs/contracts
```

Exit 1, from the contract alone. With `W-MAJOR-VERSION-NEEDED` (§4.4) or the conflict line (§1.7) the order is the same: theirs first, as part of the contract, then drift. With `E-VERSION-CONFLICT` (§3) drift prints before the summary, and the error block after it, as usual.

### 10.8 Plain and `--format github`

Plain, as in §7.1's log:

```text
ok    Compared with v3.0.2, live on hub.local
ok    Compared with the code  koopla.json is behind, 2 changes

…

What koopla init would change
add   row.archived    event, app.event, src/events.ts:18
edit  add_row         input adds note, input.amount is now string, was number

warn  This checked koopla.json, which is behind the code
      Update it with npx koopla init, then run npx koopla test again.
```

The section is flush, at column 0, as test's other sections are in plain (§9). Markers are the kit's words: `add`, `edit`, `del`.

**Annotations,** one `warning` per change, after the contract's (ADR-0021 §11.6). §7.2's table gains:

| What         | Level     | Title                                      | Message, one item per line                                                    |
| ------------ | --------- | ------------------------------------------ | ----------------------------------------------------------------------------- |
| a `~` change | `warning` | `add_row is behind the code`               | every detail, in init's words, one per line; then the fix                     |
| a `+` change | `warning` | `row.archived is missing from koopla.json` | `The code declares this event with @koopla/sdk at src/events.ts:18.`; the fix |
| a `-` change | `warning` | `Category is no longer used`               | `Nothing in koopla.json uses this schema now.`; the fix                       |

- **The fix,** the message's last line: `This check used koopla.json as it is. Update it with koopla init, then run koopla test again.` Commands without a runner, as in JSON: the person reading the pull request runs them on their own machine.
- **Every detail,** not two and `+3 more`: an annotation has the room, and it's the one place a reviewer sees them.
- **Titles are a subject and a verdict,** as in §7.2. The subject is the entry's name, as `koopla.json` keys it.
- **A `+` change** names its kind and init's origin: `… this event with @koopla/sdk at src/events.ts:18.`, `… this action with @koopla/sdk at POST /api/rows.`
- **Where:** ADR-0021 §11.6. A `+` change isn't in the file yet, so it lands on `"events"` or `"actions"`.
- **No annotation** for `current` or `skipped`: the log's line says it.

```text
::warning file=apps/budget/koopla.json,line=34,col=5,title=add_row is behind the code::input adds note%0Ainput.amount is now string, was number%0AThis check used koopla.json as it is. Update it with koopla init, then run koopla test again.
```

### 10.9 Long and odd data

- **Names** in the section follow init's plan: aligned, capped at 32, never cut (`specs/cli-init.md` §6.1, OUTPUT.md §8).
- **A long step line** drops `· 2 changes` before `koopla.json is behind`, by OUTPUT.md §8's rule; the section under it still lists every change.
- **Untrusted text:** names, paths in an origin and `scan_failed`'s message are cleaned (OUTPUT.md §8). In annotations they are escaped, as §7.2's last item says.

## 11. Snapshots for the build

ADR-0021 §10 step 6 lists the command tests. Each state gets `pretty`, `no-color` and `json` snapshots in `cli/test/__snapshots__/commands/test.<state>.<mode>.txt`, the failing case first. The Designer reviews the pretty ones against this spec and the board:

`failing` (the board, §1), `failing-conflict` (§1.7), `no-live`, `version-conflict`, `version-conflict-next`, `no-change`, `safe-only`, `safe-in-broken-part`, `unused-breaking` (`W-MAJOR-VERSION-NEEDED`), `unused-breaking-major-bumped`, `actions-and-events` (§4.5), `large-manifest` (§5), `too-large`, `several-entries`, `long-expression`, `odd-field-names`, `long-id`, `plain-http`, `hub-name-injection`, `unreachable-in-ci`, and one per error of §6.

Drift (§10), on top of a contract state: `drift-current` (the `failing` contract, as on the board), `drift-behind` (§10.6, `no-change`), `drift-behind-failing` (§10.7), `drift-behind-many` (more than two details on one entry, `+3 more`, and a `-` schema), `drift-skipped-no-project`, `drift-skipped-not-installed`, `drift-skipped-nothing-found` and `drift-skipped-scan-failed`. The other states keep the contract's samples; their fixtures decide which code-step line they print.

`github` snapshots: `failing`, `version-conflict`, `unused-breaking`, `token-missing`, `data-injection` (§7.2's last item) and `drift-behind` (§10.8: one `~`, one `+` and one `-` annotation).

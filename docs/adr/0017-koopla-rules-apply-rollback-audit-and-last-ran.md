# ADR-0017: koopla rules apply and rollback: reading rules/, conflicts, the audit record and "last ran"

- **Status:** Accepted
- **Date:** 2026-12-06
- **Issue:** BORG-402

## Context

BORG-402 builds `koopla rules apply`, which applies the rule files in git to a hub like an infrastructure plan, and `koopla rules rollback`, which restores the previous set. It is done when it matches the "koopla rules apply" session (`design/source/CliRules.dc.html`):

- "Read 14 rule files from rules/", then "Every mapping matches · 8 apps checked"
- "Plan for hub.local · main@4f2a91c", one line per added, changed and removed rule with "the one detail that changed", and "1 to add · 2 to change · 1 to remove · 10 unchanged"
- `- old-weekly-digest  no longer in rules/ · last ran 41 days ago`
- "Apply to hub.local? (y/N)", with `--yes` for CI
- "Applied in 0.3s · no events dropped", a line per rule ("removed · no queued calls"), and "Logged in the audit log as Alex N. · undo with npx koopla rules rollback"

**What is already fixed elsewhere:**

- **[ADR-0010 §6 and §9](0010-events-and-rules.md#6-rule-sets-plan-and-apply)**: the hub holds one active rule set, stored as numbered revisions that never change. `POST /api/v1/rules/plan` checks a set and classifies each rule; `PUT /api/v1/rules` applies it only while `basedOn` is still active (`409 rules_changed`) and the checked manifests are still current (`409 contracts_changed`). An apply that changes nothing stores nothing. Events switch over between two revisions, so nothing in flight is dropped or run twice. "A rollback applies an older revision's rules again, as a new revision." The CLI words each change itself, from `GET /api/v1/rules`.
- **[ADR-0006](0006-cli-structure-output-kit-and-errors.md)**: one `defineCommand` per command, `ui.confirm` answered by `--yes`, exit codes 0 to 3, typed `CliError`s with catalogue codes.
- **[ADR-0016 §1 to §3](0016-koopla-pair-finding-the-hub-contract-check-and-the-token.md)**: `HubClient`, address parsing, `candidateOf` and the timeouts. "BORG-402 reuses `HubClient` with an operator token."
- **[ADR-0007 §3](0007-hub-authentication-pairing-tokens-and-scopes.md#3-the-operator)**: one operator token, `kpl_op_…`, printed when the hub first starts. Only the operator plans and applies rules.

This ADR decides what those leave open: how the CLI finds the hub and the operator token, how it reads `rules/`, how it handles the two conflicts, what `rollback` restores and through which endpoint, the audit record, and "last ran".

## Decision

### 1. Layout

```text
cli/src/
├── env-file.ts          reads .env.local, for pair and the rules commands
├── rules/               the rule files. No Ui, no prompts, no hub
│   ├── index.ts         its public API
│   ├── read.ts          finds, parses and checks the files of a folder (§3)
│   ├── locate.ts        a problem's pointer → file, line and column (§3); moved to cli/src/locate.ts by ADR-0021 §4
│   ├── commit.ts        asks git for the commit and whether the folder is clean (§3)
│   └── diff.ts          what changed between two rule documents. Pure (§5)
├── hub/                 + hubInfo(), activeRules(), ruleRevision(n), rules(req, apply), and their problems
└── commands/rules/
    ├── apply.ts         defineCommand ["rules", "apply"]
    ├── rollback.ts      defineCommand ["rules", "rollback"]
    ├── session.ts       plan → show → confirm → apply, shared by both (§5)
    ├── operator.ts      the hub address and the operator token (§2)
    ├── copy.ts          what the commands say (the Designer's spec)
    ├── invalid.ts       E-RULES-INVALID's groups: problems → files, lines and columns (§3, §4)
    └── errors.ts
```

- **`rules/` has no errors.** It returns what it found as a discriminated result (`read`, `unreadable`, `invalid`; `commit` or `not-in-git`), and `commands/rules` words each one as an error, because only the command knows the folder as typed and the command to run again.

- **Imports point inward:** `commands/rules` → `rules`, `hub` and the kit. `rules` → the kit, `@koopla/spec/validate` and `yaml`. `hub` imports neither.
- **`.env.local` reading** moves out of `commands/pair/env-file.ts` into `src/env-file.ts`, so `pair` and the rules commands read it the same way. `pair` keeps its writer.
- **Conformance:** the CLI's subject for the `rules` fixtures switches from the spec's checker to `rules/read.ts`'s read path (ADR-0004 §5, ADR-0010 §10's table).

### 2. The hub and the operator token

Nothing is asked. The artboard goes straight from the command to "Reading rule files", and CI has no one to ask.

| What           | Read from, first that is set                                                                                      | When none is                                                                            |
| -------------- | ----------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| The hub        | `--hub`, `KOOPLA_HUB` in the environment, then in `.env.local` of the current folder: `candidateOf` (ADR-0016 §2) | `http://localhost:7400`                                                                 |
| Operator token | `KOOPLA_OPERATOR_TOKEN` in the environment, then in `.env.local`                                                  | `E-OPERATOR-TOKEN-MISSING`, whose try names the variable and where the token comes from |

> [ADR-0032 §7](0032-local-daemon-single-user-hub-autostart-and-discovery.md#7-finding-the-daemon): when the hub is the local daemon, the operator token has a third source after these two: the daemon's `operator-token` file.

- **A separate variable.** `KOOPLA_TOKEN` is an app's token in its `.env.local`. Running `rules apply` in an app's folder must never send it as the operator.
- **No flag for the token.** A secret in argv shows in `ps` and shell history (ADR-0007, Options).
- **The format is checked before any request:** `kpl_op_` and 64 hex characters. An app token, or anything else, is `E-OPERATOR-TOKEN-INVALID`, naming what it looks like without printing it. The hub's `401 unauthenticated` gets the same code, with "it may have been reset" as the cause.
- **No probe.** The first request authenticates, so it also tells a hub from anything else (`E-NOT-A-HUB`) and an unreachable address (`E-HUB-UNREACHABLE`, exit 3).
- **`W-PLAIN-HTTP`** is reused: the operator token, the hub's master credential, would cross a network in the clear.
- **Timeouts:** 10 s for reads (`GET`), 30 s for the plan and the apply. Nothing is retried except §5's re-check. A timed-out `PUT` may have applied; running the command again is safe, because the next plan shows "No changes" if it did.

### 3. Reading `rules/`

**The argument is a folder,** `rules` by default: `koopla rules apply [folder]`.

- A path that is a file, or doesn't exist, is `E-BAD-ARGUMENT` (exit 2). The set is the whole folder, and any rule not in it is removed, so `rules apply rules/one.yaml` would remove every other rule.
- An existing empty folder is a valid empty set. Its plan removes every rule, behind the same `(y/N)`.

**Files.**

- Every `.yaml`, `.yml` and `.json` file under the folder, recursively, sorted by path. Names starting with `.` are skipped, files and folders alike. Symlinks to files are read; symlinked folders aren't followed. Other files, such as a README, are ignored, and "Read 14 rule files" shows what was read.
- **One rule per file.** A YAML stream with more than one document is `E-RULE-SYNTAX`.
- **One parser for both formats:** the [`yaml`](https://eemeli.org/yaml/) package, which reads JSON too, with `version: "1.2"`, the core schema and unique keys. YAML 1.2 matters: in YAML 1.1, a rule's `on:` key is the boolean `true`. A test pins that `on: shop.order.paid` reads as the key `"on"`. `yaml` is loaded inside `run`.
- **`source`** is the file's path relative to the git root, with `/` separators, such as `rules/invoice-on-order.yaml`. Outside git, it's relative to the current folder. Running from a subfolder then sends the same sources, so no rule shows as `changed` just because of where the command ran.

> [ADR-0036 §7](0036-koopla-dev-dev-hub-live-model-terminal-renderer-and-rules-on-save.md#7-rules-the-folder-applied-on-save-merged-by-folder): under `koopla dev`, `source` is the file's absolute path, so several sessions can share one dev hub, each replacing only the rules from its own folder.

**Checking.** Each document is checked with `@koopla/spec/validate`'s rule checker before any request. The hub then checks the set (ids unique, every mapping against the live contracts), and its `422 rules_invalid` problems point into the request, such as `/rules/3/rule/map/billTo`.

- `rules/locate.ts` (now `cli/src/locate.ts`, shared with `koopla test`, ADR-0021 §4) maps every problem, the CLI's and the hub's, to its file, line and column: the index picks the file, and the rest of the pointer finds the node through `yaml`'s source ranges. A pointer to something missing, such as a required key, lands on its closest parent.
- Problems keep the checker's `{ code, at, message }`, with `file`, `line` and `column` added (ADR-0006 §5: the CLI never renames a spec code). They fail the run as `E-RULES-INVALID` through `failed()`, exit 1, before anything is asked.

**The commit** comes from git through `ctx.exec`:

- `<branch>@<7-character sha>`, such as `main@4f2a91c`, or only the sha on a detached `HEAD`. The branch is shortened so the whole fits the API's 100 characters.
- When the folder has uncommitted or untracked changes, the commit gains `-dirty`, and the run warns `W-RULES-UNCOMMITTED`: the hub would run rules that aren't in git. It doesn't stop, so a local hub can be tried before a commit.
- Outside git, or without git, `commit` is left out.

### 4. Rollback

**`koopla rules rollback` restores the set that was active before the active one:** revision `N − 1` when `N` is active.

- Rolling back twice returns to where you started, like `cd -`: the second rollback restores the revision the first one replaced. Every step is a revision, so nothing is lost.
- From revision 1, the previous set is the empty one: the plan removes every rule.
- With no rules applied, it's `E-NOTHING-TO-ROLL-BACK`, exit 1.
- Going further back is done in git: check out an older `rules/` and apply it. A `--to <revision>` flag is additive if it's ever needed (Options).

**The endpoint is the existing pair, with `restore` instead of `rules`.** `RuleSetRequest` gains `restore`, a revision number, 0 for the empty set:

```json
{ "basedOn": 9, "restore": 8 }
```

- `restore` excludes `rules` and `commit`. `POST /api/v1/rules/plan` plans it and `PUT /api/v1/rules` applies it, with the same checks, conflicts, switch-over and `rules` topic as an apply. One write path.
- **`core.Rules` resolves it first,** in its own `View`, into that revision's rules: each one's `source` and document, ordered by id. A revision never changes, so reading it outside the plan's `View` is safe. A revision the hub doesn't have is a new `*RevisionNotFoundError{Revision}`, `404 revision_not_found` with `revision`.
- **The new revision copies the restored revision's `commit`,** since its rules came from that commit. The Rules page's "deployed from" stays true.
- **`GET /api/v1/rules/revisions/{revision}`** (operator) returns that revision as a `RuleSet`, and revision 0 as the empty one. The CLI needs its documents to word the rollback's plan (§5), and the hub's problems index its `rules`.

> [ADR-0026 §2](0026-rules-page-drafts-preview-and-read-model.md#2-a-dashboard-edit-is-a-draft-on-the-hub-never-a-live-rule): an apply or a rollback also deletes the dashboard drafts it lands, in the same `Update`. Neither ever reads a draft: the active set still comes only from what the CLI sends.

**When the contracts have changed since,** the restored rules are checked against today's manifests, like any apply. If one no longer matches, the rollback is refused as a whole: `422 rules_invalid`, `E-RULES-INVALID`, and nothing changes. Each problem names the rule, its file in that revision and the field. The way forward is to fix the rule in git and `apply`.

- **Not partial.** Restoring only the rules that still match would leave a set that never existed, silently.
- **No `--force`.** Every active rule matches the contracts it was checked against (ADR-0010 §5). That invariant holds for rollbacks too.

### 5. The session, and the two conflicts

Both commands run `session.ts`:

1. Read the hub and the token (§2). For `apply`, read and check the files (§3) and ask git for the commit, under "Reading rule files".
2. Under "Checking mappings against live contracts", in parallel: `GET /api/v1/hub` for the name, `GET /api/v1/rules` for the active set, and `POST /api/v1/rules/plan`. A rollback needs the active revision `N` first, then reads `GET /api/v1/rules/revisions/{N − 1}` and plans `restore: N − 1` in parallel. The plan's `basedOn` must equal the active set's `revision`, so the words and the plan describe the same revision. When they differ, an apply landed in between, and the step reads both once more.
3. Print the plan. "8 apps checked" counts the distinct apps in the plan's `from` and `to`. A plan with no changes prints "No changes" and ends with exit 0, without asking.
4. `ui.confirm` with default No: "Apply to hub.local?". A "no" ends with "Nothing applied" and exit 0, as `init` does. No TTY and no `--yes` is `E-NEEDS-ANSWER`.
5. `PUT /api/v1/rules` with the plan's `basedOn`, then the result lines and the audit line.

**Wording a change** is `rules/diff.ts`: a structural diff of the active `definition` and the file's rule, as a list of `{ at, before, after }`, ordered `on`, `call`, `map`, `retry`, then the rest. The plan line shows the first, such as "retry.attempts 3 → 5", and how the rest is summed up is the Designer's. A rule whose only change is its `source` says where it moved from.

**`409 rules_changed`** means someone applied after this plan. **The run stops** with `E-RULES-CHANGED`, exit 1, naming the new revision. Nothing is applied, and the try is to run the command again.

- Never re-planned automatically, with or without `--yes`. When two CI runs race, the older commit's run must not undo the newer one's apply.
- Not re-asked either. Rerunning costs seconds and needs no second flow.
- A rollback's target is "the revision before the active one", so after someone else's apply it means something else. Stopping is the only right answer there.

**`409 contracts_changed`** means an app published while the hub checked. The rules the user confirmed are unchanged. **The run checks again by itself:** it re-plans the same request and, if the plan still has the same rules and changes and no problems, sends the `PUT` again without asking.

- At most 3 attempts in all, then `E-CONTRACTS-CHANGED`, exit 1.
- A re-plan with problems ends as `E-RULES-INVALID`, the new contract having broken a rule.
- A re-plan against a newer revision is handled as `rules_changed`.

**After a rollback,** the output says that the hub now differs from `rules/` in git: revert the change there, or the next apply brings it back.

### 6. "Last ran" and queued calls

The removed-rule line needs "last ran 41 days ago", and the result line needs "no queued calls". Events and their deliveries are kept 7 days (ADR-0010 §8), so neither can come from them alone.

**`rule_runs`** holds, for each rule id across revisions, when it last ran: the `received_at` of the newest event it matched, whether or not its call then succeeded.

- `AddEvent` upserts it for each delivery it records, in the same transaction, keeping the later time. That is one small upsert per delivery, with no index beyond the key.
- Rows of removed rules stay. They are tiny, and a rule added back keeps its history.

**`PlannedRule` gains two fields,** on every rule that is in the active set (`changed`, `unchanged`, `removed`):

- `lastRanAt`: a `Timestamp`, or `null` if it never ran
- `queued`: the number of its deliveries that are `pending` or `sending` (ADR-0013 §2)

Queued deliveries of a removed or changed rule still go out, with the revision they name (ADR-0010 §7). The copy says so when `queued` isn't 0.

[ADR-0022 §8](0022-auto-pause-paused-queue-and-pinning.md#8-plans-and-applies-with-paused-and-pinned-rules) adds `held`, a rule's `paused` deliveries, beside `queued`: a change that resumes the rule releases them under the new revision, and a removal fails them as `rule_removed`.

Both come from one store read in the plan's `View`, `RuleActivity(ctx) (map[domain.RuleID]domain.RuleActivity, error)`. `Apply` returns the numbers its plan read.

### 7. The audit record

> [ADR-0019](0019-audit-log-hash-chain-verify-export-and-webhook.md) builds the audit log on this record. It renames the two actions `rule.applied` and `rule.rolled_back`, adds `seq`, `apps`, `prev` and `hash` to the table, and drops the entries written before its migration.

Every apply or rollback that stores a revision writes one **audit entry**, in the same `Update` as the revision. An apply that changes nothing, or fails, writes none. The entry is the start of BORG-411's audit log, not a rules-only table.

```sql
-- migrations/00NN_rule_runs_audit.sql: the next free number when it merges
CREATE TABLE rule_runs (
  rule        TEXT    PRIMARY KEY,         -- a rule id, across revisions
  last_ran_at INTEGER NOT NULL             -- Unix ms: received_at of the newest event it matched
) STRICT;

INSERT INTO rule_runs (rule, last_ran_at)
SELECT d.rule, max(e.received_at) FROM deliveries d JOIN events e ON e.id = d.event GROUP BY d.rule;

CREATE TABLE audit_log (
  id     TEXT    PRIMARY KEY,              -- aud_<ULID>: sorts by time, like event ids
  at     INTEGER NOT NULL,                 -- Unix ms
  actor  TEXT    NOT NULL CHECK (actor IN ('operator', 'app', 'hub')),
  token  TEXT,                             -- the token id it acted with; NULL for the hub itself
  app    TEXT,                             -- the app, for an app
  action TEXT    NOT NULL,                 -- rules.applied, rules.rolled_back
  detail TEXT    NOT NULL,                 -- a JSON object, shaped by the action
  CHECK ((actor = 'hub') = (token IS NULL)),
  CHECK ((actor = 'app') = (app IS NOT NULL))
) STRICT;
```

**What an entry holds.** `actor`, `token` and `app` come from the `domain.Principal`. `token` has no foreign key: expired sessions are deleted (ADR-0007 §3), and an entry must outlive the credential it names. Both rule actions share one `detail`:

```json
{
  "revision": 8,
  "basedOn": 7,
  "commit": "main@4f2a91c",
  "added": ["notify-on-refund"],
  "changed": ["invoice-on-order", "notes-to-crm"],
  "removed": ["old-weekly-digest"],
  "unchanged": 10
}
```

`rules.rolled_back` adds `"restores": 7`. That is enough for the Audit artboard's "deployed 2 rule changes from main@4f2a91c" and its Details. The full sets are the revisions themselves.

**How it stays open for BORG-411:**

- **Generic.** The actor kinds are the artboard's People, Apps and Hub filters. `action` is a dotted name and `detail` belongs to the action, so pairing, tokens, contracts, replays and pauses add actions, not columns.
- **Append-only.** The store port gets only `AddAuditEntry(ctx, domain.AuditEntry) error` in `Tx`, and no update or delete. BORG-411 decides retention, the read API, the page and the `audit` topic. Because no row is ever changed, it can also add the artboard's hash chain over the existing rows in id order.
- **No person's name yet.** In v0.1 the actor is the operator, and the token doesn't know a name. "as Alex N." needs members (BORG-427).
- **`domain`** gains `AuditEntry`, `AuditID` (with the ULID encoding `EventID` uses, shared) and the two actions. `core.NewRules` gains the `io.Reader` that ids need, as `Events` has.
- Revisions applied before this migration have no entry. We have no users yet.

### 8. The API and `spec/`

| Change                                   | Where                                                                 |
| ---------------------------------------- | --------------------------------------------------------------------- |
| `restore`                                | `RuleSetRequest`: an integer ≥ 0, exclusive with `rules` and `commit` |
| `lastRanAt`, `queued`                    | `PlannedRule`, on rules in the active set (§6)                        |
| `GET /api/v1/rules/revisions/{revision}` | `RuleSet`, operator, 200 or `404 revision_not_found`                  |
| `revision_not_found`                     | a problem code. `Problem.revision` says it is set for it too          |

The README's §8 table and §9 gain them, the TypeScript types are regenerated, and the `httpapi` golden tests check each new body against the schema. All of it is additive.

### 9. Results, errors and warnings

The `--json` result of `apply`:

```json
{
  "ok": true,
  "hub": { "url": "http://localhost:7400", "name": "hub.local" },
  "folder": "rules",
  "commit": "main@4f2a91c",
  "based_on": 7,
  "revision": 8,
  "applied": true,
  "counts": { "added": 1, "changed": 2, "removed": 1, "unchanged": 10 },
  "rules": [
    {
      "rule": "notes-to-crm",
      "change": "changed",
      "source": "rules/notes-to-crm.yaml",
      "from": "notes@1.0.4",
      "to": "crm@3.1.0",
      "changes": [{ "at": "/retry/attempts", "before": 3, "after": 5 }],
      "last_ran_at": "2026-12-06T09:12:44.120Z",
      "queued": 0
    }
  ],
  "warnings": [],
  "next": []
}
```

- `applied` is `false` after a "no" or when nothing changed, and `revision` is then `based_on`.
- `next` is empty. The undo hint is the audit line, a closing note (spec cli-rules §1), not a Next step, and the kit's `next` comes only from `ui.next`, which would print a second block.
- `rollback`'s result has `restores` in place of `folder`, and its rules have no `source` change.

| Code                       | Exit | When                                                                                      |
| -------------------------- | ---- | ----------------------------------------------------------------------------------------- |
| `E-OPERATOR-TOKEN-MISSING` | 1    | No `KOOPLA_OPERATOR_TOKEN` (§2)                                                           |
| `E-OPERATOR-TOKEN-INVALID` | 1    | Not an operator token, or the hub's `unauthenticated` (§2)                                |
| `E-RULE-SYNTAX`            | 1    | A file that isn't YAML or JSON, or holds more than one document. Names file and line      |
| `E-RULES-INVALID`          | 1    | Through `failed()`: the checker's or the hub's problems, each with file and line (§3, §4) |
| `E-RULES-CHANGED`          | 1    | `rules_changed` (§5)                                                                      |
| `E-CONTRACTS-CHANGED`      | 1    | `contracts_changed` three times in a row (§5)                                             |
| `E-NOTHING-TO-ROLL-BACK`   | 1    | `rollback` on a hub with no rules (§4)                                                    |
| `W-RULES-UNCOMMITTED`      | n/a  | The folder has uncommitted changes (§3)                                                   |

Reused: `E-BAD-ARGUMENT`, `E-NEEDS-ANSWER`, `E-HUB-UNREACHABLE`, `E-NOT-A-HUB`, `E-HUB-ERROR` and `W-PLAIN-HTTP`. Each new code gets its catalogue row, class and snapshots in the build.

### 10. Tests

Tests come first.

| Test           | Covers                                                                                                                                                                                                                                                                                                                                               |
| -------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| hub `core`     | Plan and apply with `restore`: 0, an older revision, an unknown one (404), and a restored rule broken by a newer contract, with problems indexed as the revision lists its rules. One audit entry exactly when a revision is stored, by apply and rollback, none on a no-op or a conflict. `lastRanAt` and `queued` per rule                         |
| hub `store`    | `AddEvent` keeps the later `last_ran_at`. `queued` counts `pending` and `sending` only. The migration's backfill. The port has no way to change an audit entry                                                                                                                                                                                       |
| hub `httpapi`  | Goldens for the revision endpoint, plan and `PUT` with `restore`, `revision_not_found`, and the new `PlannedRule` fields, checked against the schema                                                                                                                                                                                                 |
| `rules/read`   | Recursion, order, dotfiles, extensions, symlinks, multi-document YAML, `on:` read as `"on"`, JSON files, `source` relative to the git root from a subfolder. It is the `rules` conformance subject                                                                                                                                                   |
| `rules/locate` | Pointers into YAML and JSON, and a missing key landing on its parent                                                                                                                                                                                                                                                                                 |
| `rules/diff`   | Each kind of change, the order, and a moved file                                                                                                                                                                                                                                                                                                     |
| `rules/commit` | Branch, detached, dirty, untracked, no git, and the 100-character limit, with `exec` scripted                                                                                                                                                                                                                                                        |
| commands       | `pretty`, `no-color` and `json` snapshots of the board's session. Also no changes, a "no", `--yes` without a TTY, local and hub check failures, an empty folder, `rules_changed`, `contracts_changed` then success, and three in a row. Rollback, rollback from revision 1, a rollback refused by a contract, nothing to roll back, and each §9 code |

## Options considered

**Rollback**

- **The CLI fetches the old revision and applies its documents as an ordinary apply.** No hub change, but the audit log can't tell a rollback from an apply, and the hub would vouch for documents that went through a client. Rejected.
- **A separate `POST /api/v1/rules/rollback`.** A second write path, which would also need its own plan. Rejected for `restore` on the existing pair.
- **Rolling back walks further back each time,** skipping revisions that were rollbacks. That's an undo stack kept on the hub, and it surprises in its own way. Rejected for "the revision before the active one".
- **`--to <revision>`.** Cheap on top of `restore`, but nothing lists revisions in P1, and git already restores any older set. Deferred; it is additive.
- **Restoring the rules that still match,** or a `--force`. Rejected (§4).

**Conflicts**

- **On `rules_changed`, plan again and ask again.** A second flow for a rare case, and wrong under `--yes`. Rejected (§5).
- **On `contracts_changed`, stop.** The user would rerun to confirm the same rules. Rejected.

**The audit record**

- **Fold it into `rule_sets`,** a `restores` column and counts. BORG-411 would then assemble its log from many tables, with no append-only guarantee. Rejected.
- **A log file.** Not in the database's backups or transactions, and an entry could exist for an apply that rolled back. Rejected.

**"Last ran"**

- **From deliveries or the call log.** Both keep 7 days, so they can't say "41 days ago". Rejected.

**The token and the files**

- **Asking for the token.** The kit has no masked prompt, and CI can't answer. Rejected.
- **`koopla login` and a credential file.** A new command and a secret store, for one variable. Deferred until there are members (BORG-427).
- **`js-yaml`.** It has no source positions, so problems couldn't name a line. Rejected for `yaml`.
- **A file argument.** Rejected (§3).

## Consequences

- **The hub changes in a CLI issue:** `restore`, the revision endpoint, two `PlannedRule` fields, `rule_runs` and `audit_log`. All of it is additive. [ADR-0010 §11](0010-events-and-rules.md#11-what-later-issues-add) now points here.
- **BORG-411 inherits `audit_log`** and its one writer. It adds the reads, the other writers, retention and the hash chain.
- **The CLI depends on `yaml`** and reads `KOOPLA_OPERATOR_TOKEN`.
- **The kit gains what the spec's lines need**, and no command-specific code:
  - a plan item's `more`: details after the first, dropped from the end with `…` when the line is too wide (OUTPUT.md §8)
  - `ui.plan`'s `ending` ("no rules left")
  - the line option `separated`: "Applied in 0.3s · no events dropped"
  - `→` never inherits dim (OUTPUT.md §1)
  - an `UnreachableContext` `title`, for "hub.local didn't answer in time"
  - a wrapped line paints each run of one colour as one span, not a span per word
- **Every hub command's unreachable tries name that command:** `koopla rules apply rules/ --hub …`, where pair's said `koopla pair --hub …`.
- **Accepted risks:**
  - Two `--yes` runs that race make one of them stop; CI should run applies one at a time, with a concurrency group.
  - The operator token may sit in a `.env.local`, like an app's token.
  - Revisions applied before the migration have no audit entry.
- **The Designer's spec (`design/specs/cli-rules.md`) covers:**
  - the plan's lines, how several changes in one rule are summed up, and "moved from"
  - check failures with files and lines, the conflicts, and the rollback session
  - "as Alex N.", which becomes the operator until members exist, added to "Known issues in the canvas"

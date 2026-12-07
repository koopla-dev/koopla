# ADR-0023: The Rules page: drafts back to git, the preview on the hub, and the read model

- **Status:** Accepted
- **Date:** 2026-12-07
- **Issue:** BORG-412

## Context

BORG-412 builds the Rules page, where people see and edit the rules that connect their apps:

- a list of rules with trigger, target, status (active, paused, pinned) and recent runs
- a rule's detail: its YAML, its JSONata map with a live preview against a recent event, and its run history
- editing in the dashboard "writes a change that can be exported back to the rule files in git"
- pause and resume, with the reason shown when the hub paused a rule itself

It is done when a mapping edited in the dashboard previews correctly before it is saved, and the page matches the Rules artboard (`design/source/Rules.dc.html`, `design/artboards/dashboard/rules.png`).

**What is already fixed elsewhere:**

- **[ADR-0010 §6](0010-events-and-rules.md#6-rule-sets-plan-and-apply):** the hub holds one active rule set, stored as revisions that never change. `koopla rules apply` sends every rule file, "and anything it doesn't send is removed. That is how … git stays the source of truth." **§4:** maps are JSONata through gnata, and `spec/mapping` is the only package that imports it. **§1** expected "the first TypeScript reader, such as the Rules page's 'Test run' (P2)" to port `spec/mapping`. §4 below changes that.
- **[ADR-0017](0017-koopla-rules-apply-rollback-audit-and-last-ran.md):** apply and rollback are the one write path to the active set (`POST /api/v1/rules/plan`, then `PUT /api/v1/rules`), with `409 rules_changed` when someone applied in between. After a rollback, "the hub now differs from `rules/` in git". That is the one accepted drift.
- **[ADR-0012 §9 and §10](0012-dashboard-read-model-traffic-groups-pairing.md#9-rules-wait-for-borg-396-in-borg-446):** `GET /api/v1/traffic` has each active rule's `callsPerMinute` and `lastCall` (`outcome`, `at`, `durationMs`, `retrying`). "+ New rule" was left to this page.
- **[ADR-0015](0015-events-feed-read-model-activity-and-filters.md):** `GET /api/v1/events?rule=…` lists the events a rule matched, newest first, kept current by `activity` messages. `GET /api/v1/events/{id}` has an event's payload.
- **[ADR-0022 §9](0022-auto-pause-paused-queue-and-pinning.md#9-the-api-the-audit-entries-and-the-cli):** `GET /api/v1/rules/state` gives each active rule's pauses (cause, app, `good`, `broken`, findings, when, by whom), pins and `held` count. Pause, resume, pin and unpin are routes. The Rules page's paused state and pin picker are this issue's.
- **[ADR-0008 §3 and §6](0008-dashboard-serving-live-updates-and-theming.md#3-live-updates-one-server-sent-events-stream):** the stream sends `invalidate` with topics, and a topic is the first segment of the client's query keys.

**The artboard** shows a header ("212 rules from git · main@4f2a91c · 3 paused · 1 failing", "Sync from git", "+ New rule"), a list with All, Active, Paused and Failing filters, and a detail. The detail has a status pill, "Defined in rules/invoice-on-order.yaml · deployed 2 h ago from main@4f2a91c", "Pause rule", "Open in git →", a WHEN / MAP / THEN strip, and four tabs. Mapping has TARGET FIELD, FROM EVENT, SAMPLE and TYPE. YAML shows the file. Test run says "Runs the rule against the sample: match, map, check schemas and call the action in dry-run mode". History lists commits with author and message.

Five of those can't be built as drawn, and §11 settles each: syncing from git, a link into the repository, commit authors and messages, a dry-run call, and "the busiest 8 of 212".

This ADR decides where a dashboard edit lives and how it reaches git, where the preview runs, and the page's read model, including how the pause reason reaches it.

**Not decided here:**

- the page's layout, copy and states. The Designer's spec, `design/specs/dashboard-rules.md`, covers them.
- `koopla rules pull`. §3 fixes its contract, and its own issue builds it.
- people's names ("Alex N.", "Mira K."), which need members (BORG-427)

## Decision

### 1. What changes, by package

```text
spec/
├── mapping/                Evaluate: every field's value or error. Apply is built on it (§4)
└── hub-api.schema.json     RulePreviewRequest, RulePreview, RuleDraftRequest, RuleDraft, RuleDrafts,
                            RuleRevisionsQuery, RuleRevisions; EventQuery.on; Topic rule-drafts (§8)

hub/internal/
├── domain/                 RuleDraft, ParseRuleDraft; RulePreview; EventFilter.On; RuleRecord.Sent (§2, §4, §5, §6)
├── core/                   Drafts (list, save, discard); Rules.Preview, Rules.Revisions;
│                           Apply deletes the drafts it lands (§2, §4, §6)
├── store/sqlite/           + migrations/NNNN_rule_drafts.sql, the next free number (§9)
└── transport/httpapi/      five routes (§8)

dashboard/src/
├── api/                    the new queries and mutations (§10)
├── features/rules/         ruleStatus: one status for the Rules page, Overview's Rules panel and Rule lanes (§6)
└── pages/rules/            the page (§10)
```

No new package, port or Go dependency. The dashboard gains [`yaml`](https://eemeli.org/yaml/), which the CLI already uses, loaded only where YAML is shown or exported (§3).

### 2. A dashboard edit is a draft on the hub, never a live rule

**The invariant stays: only `PUT /api/v1/rules` changes the active set, and only `koopla rules apply` and `rollback` send it.** The dashboard never calls it. Git stays the one source of the rules that run, and "deployed from main@4f2a91c" stays true.

**A draft** is one rule document the operator saved from the dashboard: an edit of an active rule, or a new rule. It runs nothing until it reaches git and an apply lands it.

| Field        | Holds                                                                                                                                                      |
| ------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `rule`       | The rule id. It is the key: one draft per rule id                                                                                                          |
| `source`     | The file it exports to. An edit keeps the active rule's `source`, and a new rule proposes `rules/<id>.yaml`                                                |
| `base`       | The digest of the active rule it was edited from, or `null` for a new rule                                                                                 |
| `definition` | The rule document, as the dashboard sent it (§6, "Key order")                                                                                              |
| `digest`     | The digest of its canonical form (ADR-0005 §2), as for an applied rule                                                                                     |
| `savedAt`    | When it was last saved. `saved_by` is stored too: the token id, which is the operator in v0.1                                                              |
| `stale`      | Computed on read: the active rule's digest is no longer `base`. That covers a rule that changed or was removed in git, and a new rule whose id git now has |

```mermaid
stateDiagram-v2
  [*] --> saved: Save (PUT, base = the active digest, or null)
  saved --> saved: Save again
  saved --> stale: an apply changes or removes the rule, or adds its id
  stale --> saved: Save again with the new base ("keep my version")
  saved --> [*]: an apply lands it (same digest), or Discard (DELETE)
  stale --> [*]: an apply lands it, or Discard
```

**Saving** (`PUT /api/v1/rule-drafts/{rule}`, `core.Drafts.Save`):

1. **Authorise.** The operator only, as for plan and apply.
2. **Parse** the body against `RuleDraftRequest`, at most 64 KiB. A rule is about 1 KiB.
   - `source` is a relative path with `/` separators. It has no empty, `.` or `..` segment, ends in `.yaml`, `.yml` or `.json`, and has at most 1024 characters. `koopla rules pull` writes files from it (§3), so the hub refuses anything that could point outside the repository, and the CLI checks again.
   - `rule` goes through `domain.ParseRule`, which checks it with `rule.schema.json` and compiles its map.
   - A document whose `rule` isn't `{rule}` is `rule_mismatch` at `/rule/rule`. That is the hub's own code, in `domain`, like `rule_duplicate`.
   - A document equal to the active rule (same digest) is `draft_unchanged` at `/rule`: it has nothing to export.
   - All of these are `422 rules_invalid`, with problems pointing into the body.
3. **In one `Update`:**
   - `base` must still be the active rule's digest, or `null` when the active set has no rule with that id. Otherwise the answer is `409 draft_stale`, with the active `digest` (`null` if none). This catches an apply that landed while the person was editing. To keep their version, they save again with the new base.
   - The hub holds at most 1,000 drafts. A new one past that is `409 too_many_drafts`.
   - Write the draft.
4. **After the commit,** publish `rule-drafts`.

**A draft can fail the contract check.** Saving stores work in progress, and the preview (§4) shows the problems. `koopla rules apply` refuses the rule until they are fixed, with file and line (ADR-0017 §3).

**Discard** is `DELETE /api/v1/rule-drafts/{rule}`: `204`, or `404 draft_not_found`.

**Landing.** An apply or a rollback deletes, in its own `Update`, every draft whose `rule` and `digest` equal a rule of the new set (`DeleteLandedDrafts`). After the commit it publishes `rule-drafts` when it deleted any. A draft that git changed differently stays, and reads as stale. A removed rule's draft stays too: it reads as stale, and the person discards it or saves it as a new rule.

**Drafts aren't audited.** The audit log records what changes the hub's behaviour (ADR-0019), and a draft changes nothing. The apply that lands it is audited as usual.

### 3. Getting a draft into git

**From the dashboard (this issue):** "Copy YAML" and "Download" for one draft. The Designer places them and words them.

- **The dashboard writes YAML and never reads it.** `yaml`'s `stringify` with `version: "1.2"` renders the draft's `definition`, keeping its key order. The YAML tab renders active rules the same way.
- **A test round-trips every `spec/fixtures/rules/valid` document** through `stringify`, then through `yaml`'s `parse` with the options `koopla rules apply` reads with (ADR-0017 §3: YAML 1.2, the core schema, unique keys). It requires the result to equal the document. A key such as `on` or a literal such as `'"support_ticket"'` can't come back different.
- **Editing is a form, not a YAML editor** (Options). The form covers `on`, `call`, the map's rows, each a target field and an expression, and `retry`. It can offer the action's input fields and the apps' events and actions from their manifests.
- An exported file replaces the file in git, so the comments in that file are lost. `koopla rules pull` keeps them, and the export's copy says so.

**From the CLI (its own issue): `koopla rules pull [folder]`** writes every draft that isn't stale into the repository:

- **An edit** (`base` set): the file at `source` must still hold the rule that has digest `base`. The CLI compares the file's document with that rule's `definition` from `GET /api/v1/rules`, as the CLI never computes digests (ADR-0005, Options). If they match, it changes only the paths that differ (`rules/diff.ts`, ADR-0017 §5) through `yaml`'s document API, so comments and order stay. Otherwise that file is a conflict, which the CLI reports and skips.
- **A new rule** (`base` `null`): it creates `source`. If the file exists, that is a conflict.
- **`source` must resolve inside `folder`** (default `rules`) under the git root. Otherwise the draft is refused.
- **It never commits and never deletes a draft.** The person reviews `git diff`, commits, and runs `koopla rules apply`. That apply lands the drafts (§2).

**No drift, by construction:**

| Path                                            | Changes the active set | Leaves git and the hub different      |
| ----------------------------------------------- | ---------------------- | ------------------------------------- |
| Save a draft                                    | no                     | no: a draft isn't a rule the hub runs |
| Export or `rules pull`, then commit and `apply` | yes, through `apply`   | no                                    |
| `rules rollback` (ADR-0017 §4)                  | yes                    | yes, as before, and the CLI says so   |

### 4. The preview runs on the hub

**`POST /api/v1/rules/preview`** runs a rule document, saved or not, against one payload. It uses the hub's own code, so the preview uses the same engine, the same gnata version and the same limits as routing. Nothing is sent to any app.

```jsonc
// request
{
  "rule": {
    "rule": "invoice-on-order",
    "on": "shop.order.paid",
    "call": "invoicer.create_invoice",
    "map": { "billTo": "$.customer.email" },
  },
  "event": "evt_01M95W1M3YKGZ538QGFD6HHSN1", // a recorded event; or
  "sample": "one", // one, two or least: built from the event's schema (ADR-0010 §5). Exactly one of the two
}
```

```jsonc
// 200 RulePreview
{
  "against": {
    "event": "evt_01M95W1M3YKGZ538QGFD6HHSN1", // or "sample": "one"
    "receivedAt": "2026-12-07T10:02:11.214Z", // events only
    "valid": true, // events only: false when it broke its app's contract
    "version": "2.4.1", // the on app's version it was checked against, or the sample built from
    "payload": {
      "customer": { "email": "ana@example.com" },
      "total": 129.9,
      "currency": "EUR",
    },
  },
  "check": {
    // what POST /rules/plan would say about this rule now
    "change": "changed", // added, changed or unchanged, against the active set
    "from": "shop@2.4.1", // absent when the app is missing
    "to": "invoicer@1.2.0",
    "fields": ["billTo"],
    "unchecked": [],
    "problems": [], // pointing into the rule: /map/billTo
  },
  "run": {
    // the map on against.payload, as intake runs it
    "input": { "billTo": "ana@example.com" }, // every field that gave a value, even when another failed
    "missing": [], // fields that gave nothing, so are left out
    "problems": [], // mapping_error at /map/<field>, then the action's input check at /input/<pointer>
  },
}
```

**Steps** (`core.Rules.Preview`):

1. **Authorise** the operator. **Parse** the body against `RulePreviewRequest`, at most 64 KiB. A body that breaks it is `422 rules_invalid`.
2. **Parse the rule** with `domain.ParseRule`. If it has problems, they become `check.problems`, and the answer has no `against` or `run`. An editor wants these as data, not as an error.
3. **Read, in one `View`,** what `Plan` reads for one rule: the active rule with that id, its pauses and pins, and each app's current manifest and pinned manifest. Read the event too when `event` is set.
   - An unknown event, or one past retention, is `404 event_not_found`, as in ADR-0015 §5.
   - An event that isn't the rule's `on` is `422 event_mismatch`. The dashboard aborts stale requests when `on` changes, so it rarely sees this.
4. **Check** the rule as `Plan` does, through the same function:
   - It is `unchanged` when its digest is the active rule's, and then checked against the contracts it is held to: the pinned version where pinned (ADR-0022 §8).
   - Otherwise it is `added` or `changed`, and checked against current versions with no pin, which is what an apply would do.
5. **Build the payload.** For a sample, use `CheckedManifest.Samples` on the `on` event's payload at the version it is checked against. A schema too large to sample is `422 sample_too_large`. A missing app or event gives no `against` and no `run`, and `check` names the problem.
6. **Run** `Mapping.Evaluate` on the payload. Then, when the action exists, check the input with the `call` app's `Contract.CheckInput`, at the pinned version when pinned, as `Calls` does (ADR-0022 §5).

**The same engine, by construction:**

- **`spec/mapping` gains `Evaluate`,** which returns every field's value, the fields that gave nothing, and each failing field's `mapping_error`. `Apply` becomes `Evaluate` plus "fail if any field failed", so the preview and intake run one function. Only the result differs: a preview keeps the fields that worked.

  ```go
  // Evaluate runs every expression on payload. Input holds each field that
  // gave a value, in field order; Missing the fields that gave nothing;
  // Problems a mapping_error at /map/<field> for each that failed.
  func (m *Mapping) Evaluate(ctx context.Context, payload []byte) (Result, error)

  type Result struct {
  	Input    []byte
  	Missing  []string
  	Problems []validate.Problem
  }
  ```

- **One binary.** The hub that previews is the hub that routes, so the gnata version can't differ. The limits are ADR-0010 §4's: 100 ms and 100,000 steps per expression. The request's context cancels the evaluation, so a preview the browser aborts stops.
- **A test proves it.** For every `mappings/valid` fixture and each of its samples, the preview's `run.input` equals the `params` that intake stores for the same payload.
- **There is no JSONata in the browser,** and no TypeScript port of `spec/mapping`. ADR-0010 §1's port is dropped.

**What it doesn't do: call the action.** Spec 0.1 has no dry-run call, and an app can't tell a test from a real call. The Test run tab ends at "Input matches create_invoice's schema" and says nothing was sent (§11).

**In the dashboard,** the preview is a query, not a mutation. It runs when a rule is selected, so the Mapping tab's SAMPLE and TYPE columns come from it, and 300 ms after each edit. A newer request aborts the one in flight.

- Its key is `["rules", "preview", definition, against, onVersion, callVersion]`. A `rules` invalidation, such as a pin, refetches it, and a publish changes the versions in the key.
- TYPE is the JSON type of the value in `run.input`. ✓ or ✕ comes from the problems at that field. A field in `check.unchecked` shows that it wasn't checked.

### 5. Picking the event: `on` in the Events feed

"A recent event" is one of the rule's `on` events. For a rule that hasn't run yet, such as a new draft or one whose `on` changed, `rule=` finds none. So **`GET /api/v1/events` gains `on`**: an event matches when its `<app>.<event>` equals `on` exactly.

- **Where the store reads candidates.** `on` reads `events_by_app` and checks the event name, so it needs no new index. It slots into ADR-0015 §4's source order after `rule` and before `app`. A rare event may take several pages, as for any filter.
- **The filter itself** joins `domain.EventFilter.Matches` and the dashboard's `matches(row, filter)`, with the same test cases.
- **The picker** lists the newest ten with `on=…&limit=10`, and the preview uses the newest valid one by default. With none in the last 7 days, the preview uses `sample: "one"`, and the person can switch to `two` or `least`. The Designer words both.

### 6. The read model

The page joins reads that exist, plus two new ones. There is no aggregate endpoint (Options).

| Query key                               | Endpoint                                       | Refreshed by          | Gives                                                                                                   |
| --------------------------------------- | ---------------------------------------------- | --------------------- | ------------------------------------------------------------------------------------------------------- |
| `["rules"]`                             | `GET /api/v1/rules`                            | `rules`               | Every active rule: id, `on`, `call`, `source`, `definition`; the set's `commit`. The list and its count |
| `["rules", "state"]`                    | `GET /api/v1/rules/state`                      | `rules`               | Pauses with their reason, pins and `held` (§7)                                                          |
| `["traffic"]`                           | `GET /api/v1/traffic`                          | `traffic`             | Each rule's runs per minute, its last call and `retrying`                                               |
| `["rule-drafts"]`                       | `GET /api/v1/rule-drafts` **(new)**            | `rule-drafts`         | Drafts, and which are stale (§2)                                                                        |
| `["rules", "revisions", rule]`          | `GET /api/v1/rules/revisions?rule=…` **(new)** | `rules`               | When and from which commit the rule was added, changed or removed                                       |
| the event feed for `{ rule }`           | `GET /api/v1/events?rule=…`, then `activity`   | `activity` (ADR-0015) | Run history                                                                                             |
| `["events", "page", { on, limit: 10 }]` | `GET /api/v1/events?on=…` (§5)                 | its own refetch       | The preview's event picker                                                                              |
| `["apps"]`, `["apps", id, "manifests"]` | existing                                       | `apps`                | App names for WHEN and THEN, events and actions for the form, versions for the pin picker               |
| `["rules", "preview", …]`               | `POST /api/v1/rules/preview` (§4)              | `rules`, and its key  | SAMPLE, TYPE and Test run                                                                               |

**The list is client-side.** The active set is at most about 1,000 rules in 1 MiB (ADR-0010 §9) and is already loaded. Filters, the sort and the counts run in the browser. The list shows every rule, busiest first by `callsPerMinute` and then by id, virtualised with `@tanstack/react-virtual` as the Events list is (§11). A draft for a new rule joins the list, marked as a draft.

**One status per rule,** from `features/rules/status.ts`, which is pure. `ruleStatus(state, lastCall)` (the rule's state and its last call) returns the first match:

| Status     | When                                                                              |
| ---------- | --------------------------------------------------------------------------------- |
| `paused`   | its `RuleState` has a pause, of any cause                                         |
| `failing`  | its `lastCall` didn't end `ok` and isn't `retrying`                               |
| `retrying` | its `lastCall` is `retrying`                                                      |
| `active`   | otherwise, including a rule that hasn't run yet. The Designer words "no runs yet" |

`pinned` and `draft` aren't statuses. They are marks shown beside the status: a pinned rule runs, and a draft doesn't change what runs. Overview's Rules panel and Apps › Rule lanes switch to `ruleStatus` in the same PR, so a rule paused by a contract reads paused everywhere. That closes the "Overview: the Rules panel colours a rule by its last call" known issue.

**"Deployed 2 h ago from main@4f2a91c"** is the rule's own newest change, not the set's: an unchanged rule may have been deployed weeks before the last apply. **`GET /api/v1/rules/revisions?rule=<id>&limit=<1–100, 20 by default>`** returns, newest first, the revisions where that rule was `added`, `changed` (its digest or `source`) or `removed`. Each has `revision`, `appliedAt`, `commit`, its `change`, and the rule's `source` and `digest` (both `null` when removed), so the History tab needn't compare entries itself.

- The first entry gives the header, and the list gives the History tab's deploys.
- `rule` is required, because nothing lists every revision yet. Leaving it out is additive later.
- The store reads it with one query over `rule_sets` and `rules`, comparing each revision's digest and source with the previous one (`LAG`). Revisions are one per apply, so the scan is small.

**History** holds two lists, laid out by the Designer: runs, from the event feed for the rule, and deploys, from `revisions`. Pauses, resumes and pins are in the Audit log, which the tab links to with `kind=rule&q=<id>`.

**Key order.** The hub stores rules in canonical form, with sorted keys (ADR-0005 §2). The Mapping table and the YAML tab would then list `amount, billTo, currency, lines`, where the author wrote `billTo, amount, currency, lines`.

- **`rules` gains `sent`,** the rule as the CLI sent it, compacted with its key order kept. `definition` in `RuleSet` returns it. The digest, the classification and everything that reads `document` are unchanged. JSON object order carries no meaning, so this is compatible.
- Rows from before the migration have no `sent`, and return the canonical document.
- Drafts keep the order the dashboard sent.
- The preview's `run.input` is the object intake builds, byte for byte, with fields in name order, so the test in §4 compares bytes. The dashboard orders the rows, and the input it shows, by `definition`, not by the answer.

### 7. Pause, resume and pin on the page

Everything comes from `["rules", "state"]`, ADR-0022's `RuleState`. Nothing new is stored.

| The page shows                                                             | From                                                                                 |
| -------------------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| Paused automatically, when, by which app's version, compared with which    | a `contract` pause: `at`, `app`, `broken`, `good`                                    |
| What broke                                                                 | its `findings`: each `path` and `reason`, only the ones this rule uses (ADR-0022 §2) |
| Paused by hand, when, by whom                                              | a `manual` pause: `at`, `by` ("the operator" until members exist)                    |
| How many events wait, and that each expires 72 hours after it was received | `held` (ADR-0022 §7)                                                                 |
| Pinned to a version of an app, since when                                  | each pin: `app`, `version`, `at`                                                     |

| Action      | Request                                  | On failure                                                                                       |
| ----------- | ---------------------------------------- | ------------------------------------------------------------------------------------------------ |
| Pause rule  | `POST /api/v1/rules/{rule}/pause`        | `404 rule_not_found`: the rule left the set; the list refreshes                                  |
| Resume rule | `POST /api/v1/rules/{rule}/resume`       | `422 rule_incompatible`: its problems point into the rule and show on the Mapping rows they name |
| Pin to …    | `PUT /api/v1/rules/{rule}/pins/{app}`    | `422 pin_current`, `pin_app_unused` or the check's problems against that version                 |
| Unpin       | `DELETE /api/v1/rules/{rule}/pins/{app}` | none expected; the rule may pause again (ADR-0022 §5)                                            |

**The pin picker** lists the app's stored versions from `GET /api/v1/apps/{app}/manifests`, newest first, without the current one. It selects a contract pause's `good` by default, which is the Contracts board's "Pin rules to v3.0.2".

Every one of these publishes `rules` (ADR-0022 §9), so every open tab updates.

### 8. The API and `spec/`

| Method and path                     | Body → answer                        | Fails with                                                                                              |
| ----------------------------------- | ------------------------------------ | ------------------------------------------------------------------------------------------------------- |
| `POST /api/v1/rules/preview`        | `RulePreviewRequest` → `RulePreview` | `422 rules_invalid` (the body), `404 event_not_found`, `422 event_mismatch`, `422 sample_too_large`     |
| `GET /api/v1/rules/revisions`       | `?rule&limit` → `RuleRevisions`      | `400 query_invalid`                                                                                     |
| `GET /api/v1/rule-drafts`           | → `RuleDrafts`, by rule id           | —                                                                                                       |
| `PUT /api/v1/rule-drafts/{rule}`    | `RuleDraftRequest` → `RuleDraft`     | `422 rules_invalid` (with `rule_mismatch`, `draft_unchanged`), `409 draft_stale`, `409 too_many_drafts` |
| `DELETE /api/v1/rule-drafts/{rule}` | → `204`                              | `404 draft_not_found`                                                                                   |
| `GET /api/v1/events`                | gains `on`                           | as before                                                                                               |

- **Every route is the operator's,** like every read and every rule write (ADR-0007 §9).
- **Paths.** Drafts are their own collection, as `pairing-codes` and `call-keys` are. A path such as `/api/v1/rules/{rule}/history` would collide with `/api/v1/rules/revisions/{revision}` in Go's `ServeMux`.
- **`hub-api.schema.json`** gains the bodies above, `on` in `EventQuery` (the `<app>.<event>` pattern of `rule.schema.json`'s `on`), `rule-drafts` in `Topic`, and `digest` in `Problem` for `draft_stale`. `RuleDraftRequest`'s `source` carries §2's rules as a pattern, so the CLI can check it with the same schema; the hub answers a `source` that breaks it with a plain message, not the pattern.
- **The README's §8 table** gains the routes. Spec §9 doesn't change: a preview and a draft add no rule semantics.
- **The TypeScript types are regenerated,** and the `httpapi` golden tests check every new body against the schema.
- **`spec/mapping`'s `Evaluate`** is Go, like the rest of the package. The `mappings/` fixtures already cover it through `Apply`, and its own tests cover partial results.

New codes, in `domain` unless stated:

| Code               | HTTP | Means                                                                       |
| ------------------ | ---- | --------------------------------------------------------------------------- |
| `rule_mismatch`    | 422  | A problem: the draft's `rule` isn't the id in the path                      |
| `draft_unchanged`  | 422  | A problem: the draft equals the active rule                                 |
| `draft_stale`      | 409  | `base` isn't the active rule's digest any more; carries the active `digest` |
| `too_many_drafts`  | 409  | The hub already holds 1,000 drafts                                          |
| `draft_not_found`  | 404  | No draft with that id                                                       |
| `event_mismatch`   | 422  | The preview's event isn't the rule's `on`                                   |
| `sample_too_large` | 422  | The `on` event's schema is too large to sample (ADR-0010 §5)                |

### 9. Storage

`migrations/NNNN_rule_drafts.sql`, the next free number when it merges:

```sql
ALTER TABLE rules ADD COLUMN sent TEXT;    -- the rule as the CLI sent it, compacted, key order kept; NULL before this migration

CREATE TABLE rule_drafts (
  rule     TEXT    PRIMARY KEY,            -- the rule id it edits or adds
  source   TEXT    NOT NULL,               -- the file it exports to
  base     TEXT,                           -- the digest of the active rule it was edited from; NULL for a new rule
  digest   TEXT    NOT NULL,               -- sha256:<hex> of the canonical document
  document TEXT    NOT NULL,               -- as the dashboard sent it, compacted, key order kept
  saved_at INTEGER NOT NULL,               -- Unix ms
  saved_by TEXT    NOT NULL                -- the token id
) STRICT;
```

- **No foreign key to `rules`.** A draft outlives the revision it was based on. `stale` is computed on read.
- **Size.** 1,000 drafts at 64 KiB at most is 64 MB, and in practice 1,000 at about 1 KiB. `sent` adds about 1 KiB per rule per revision, which doubles ADR-0010 §8's estimate to about 140 MB a year at 200 rules applied daily.

**The store port gains:**

```go
// ReadTx
RuleDrafts(ctx context.Context) ([]domain.RuleDraft, error) // by rule id
RuleRevisions(ctx context.Context, rule domain.RuleID, limit int) ([]domain.RuleRevision, error) // newest first

// Tx
PutRuleDraft(ctx context.Context, d domain.RuleDraft) error
DeleteRuleDraft(ctx context.Context, rule domain.RuleID) (bool, error)
DeleteLandedDrafts(ctx context.Context, rules map[domain.RuleID]string) (int, error) // rule → digest
```

`AddRuleSet` stores each rule's `sent`, and `ActiveRuleSet` and `RuleSet(revision)` read it. The Events feed's `on` source is a query in the adapter, with no new index.

### 10. The dashboard's code

```text
dashboard/src/
├── api/queries.ts        + ruleStates, ruleRevisions(rule), ruleDrafts, rulePreview(req), eventsPage({ on })
├── api/client.ts         postJSON takes an optional AbortSignal, for the preview
├── features/rules/       status.ts: ruleStatus (§6). Pure, with a test for every row
└── pages/rules/          RulesPage; the list; the detail and its tabs; the form; yaml.ts (stringify and download)
```

- **Writes** (save, discard, pause, resume, pin, unpin) call `api/client.ts`'s `putJSON`, `postJSON` and `deleteResource` through `useMutation` in the page, as Settings and the Audit webhook card do. The stream's invalidation refreshes what they change. The page doesn't patch the cache.
- **The URL** is `/rules?rule=&filter=&tab=&q=`, checked with `validateSearch`, so a rule, a tab and a filter can be linked to. A new draft is selected by its id.
- **Unsaved edits live in the page's state** until Save. Leaving with unsaved edits asks first. The Designer specs it.
- **Errors** are `ApiError` with `code` (ADR-0008 §6). A `409 draft_stale` on Save offers to keep the person's version or discard it. `422 rules_invalid` puts each problem on its form field by `at`.
- **`yaml`** is imported dynamically in `yaml.ts`, so the list and the Mapping tab don't load it.
- **Import rules:** `features/rules` imports `api` only. `pages/rules` may use `features/events`' feed for run history, as ADR-0008 §6 allows.

### 11. What the artboard shows that v0.1 can't

These go into "Known issues in the canvas" in `design/README.md` in this PR. The Designer's spec says what replaces each.

| The board                                                                    | Why it can't be built                                                                            | Instead                                                                                                      |
| ---------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------ |
| "Sync from git"                                                              | The hub has no access to the repository. Rules arrive through `koopla rules apply` (ADR-0010 §6) | The Designer's call: for example, how to deploy (`npx koopla rules apply`), and the drafts waiting to export |
| "Open in git →"                                                              | The hub knows `source` and `commit`, not the repository's web address                            | The source path, with copy. A repository URL sent with each apply is additive later                          |
| History: commit messages and authors                                         | Only git has them. The hub has each deploy's commit, time and token                              | Deploys from `revisions` (§6), and the person as "the operator" until members exist                          |
| Test run: "call the action in dry-run mode", "Dry run returned 200 in 38 ms" | Spec 0.1 has no dry-run call (§4)                                                                | Matched, mapped, input checked, and "nothing was sent to Invoicer"                                           |
| "Showing the busiest 8 of 212"                                               | A list that hides rules hides paused and failing ones                                            | Every rule, busiest first, virtualised (§6)                                                                  |
| `invoice-to-budget` "failing" with a breaking contract                       | ADR-0022 decided it is paused                                                                    | `paused`, with the contract reason (§7)                                                                      |
| `lines: $.items.{sku, qty, price}`                                           | Already listed: not JSONata (ADR-0010 Consequences)                                              | `$.items[].{"sku": sku, "qty": qty, "price": price}`                                                         |

Editing, drafts, export, the preview's event picker and the pin picker aren't on the board. The Designer's spec adds their states, and the canvas follows.

### 12. Tests

Tests come first, as in ADR-0005 §9.

| Package             | Tests                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `spec/mapping`      | `Evaluate` keeps the fields that worked beside one that failed, lists missing fields, and stops at the limits. `Apply` is unchanged on every `mappings/` fixture                                                                                                                                                                                                                                                                                                   |
| `domain`            | `ParseRuleDraft`: the source pattern (`..`, absolute, wrong extension), `rule_mismatch`. `EventFilter.Matches` with `on`. Revision changes from a run of digests and sources                                                                                                                                                                                                                                                                                       |
| `store/sqlite`      | Draft round trips, `DeleteLandedDrafts` by rule and digest. `RuleRevisions` for added, changed by digest, changed by source, removed and added again, unchanged. `sent` round trips, and is `NULL` after migrating. The `on` filter agrees with `EventFilter.Matches`                                                                                                                                                                                              |
| `core`              | Save: `draft_stale` after an apply, `draft_unchanged`, `too_many_drafts`. An apply lands a matching draft, leaves a different one stale, and publishes `rule-drafts`. A rollback lands too. Preview: added, changed and unchanged, with an unchanged pinned rule checked against V and a changed one against current. Partial results. `event_mismatch`, samples. **Preview's `run.input` equals intake's `params`** for every `mappings/valid` fixture and sample |
| `transport/httpapi` | Every route and error, with golden bodies checked against the schema. The routes register without a `ServeMux` conflict                                                                                                                                                                                                                                                                                                                                            |
| `dashboard`         | `ruleStatus` for every row. YAML round trips over every `rules/valid` fixture (§3). The page: list filters and counts, the detail's states, Save with `draft_stale`, Resume with `rule_incompatible` on the Mapping rows, the pin picker's default, and the preview aborting stale requests. Axe on every state                                                                                                                                                    |
| `dashboard` e2e     | **The "done when":** on a hub with the quickstart's rule and one recorded `shop.order.paid`, change `billTo` to `$.customer.emial`. The preview shows `source_not_found` on that row before anything is saved. Change it to `$lowercase($.customer.email)`, and the SAMPLE column shows the event's value. Save, export, and the YAML parses back to the draft                                                                                                     |

### 13. Delivery

One PR, which this ADR opens. Its commits, in order:

1. this ADR, with pointers in ADR-0010 §1, ADR-0012 §10, ADR-0015 §3 and §4, and ADR-0017 §4
2. the Designer's spec, `design/specs/dashboard-rules.md`
3. the spec: `hub-api.schema.json`, README §8, the generated types, and `spec/mapping`'s `Evaluate`
4. `domain`
5. the store
6. `core`
7. `httpapi`
8. the dashboard
9. the docs: `hub/AGENTS.md`, `dashboard/AGENTS.md`, and `design/README.md`'s known issues

The Designer reviews the page against the artboard and the spec before QA.

**`koopla rules pull`** is its own issue, blocked by this one. It needs a CLI output spec, and it is a second capability. Until it lands, the dashboard's export is the way back to git.

## Options considered

**Where an edit lives**

- **A direct write: Save applies a new revision from the dashboard.** The active set would have two writers. The next `rules apply` from CI would show a change nobody made in git, and undo it. "Deployed from main@4f2a91c" would be false. Rejected: git stays the source of truth (ADR-0010 §6).
- **A direct write that git catches up with,** marking the set as drifted until an apply matches it. Every apply would need a three-way merge between git, the hub and the drift, for a team with no users yet. Rejected.
- **The hub commits to git or opens a pull request.** It needs repository credentials and a git host integration, which is new external infrastructure. Deferred to Later, behind `rule-drafts`, which it would read.
- **Drafts in the browser only** (`localStorage`). They would be lost with the tab or the device, `koopla rules pull` would have nothing to read, and other tabs couldn't see them. Rejected.
- **Storing the draft as YAML text.** The hub never parses YAML (ADR-0010 §3). Rejected.
- **Saving only drafts that pass the contract check.** Work in progress would be lost, and a draft prepared for an app's next version couldn't be saved. Rejected: the preview and `rules apply` show the problems.

**Where the preview runs**

- **In the browser with jsonata-js.** A second engine with 36 documented differences from gnata (ADR-0010 §4), released on its own schedule. The check (samples, shapes, pins) is Go-only and needs the hub's manifests anyway. Rejected.
- **gnata compiled to WebAssembly.** Megabytes in the bundle, a second build pipeline, and the check still needs the hub. Rejected.
- **`POST /api/v1/rules/plan` with a one-rule set.** Plan answers `422` with problems and no values, and treats every other active rule as removed. Rejected for a preview route that reuses Plan's check.

**The editor**

- **An editable YAML tab.** It would add a second YAML reader, in the browser, that has to agree with the CLI's on `on`, duplicate keys and quoting. A form also offers the schemas' fields. Rejected. The dashboard writes YAML and never reads it.

**The read model**

- **One aggregate `GET /api/v1/rules/page`.** It would copy four reads that exist and are refreshed by their own topics. Rejected.
- **A detail endpoint per rule.** The whole set is already loaded. Rejected.
- **Sorted keys on the page.** It would reorder what the author wrote in the table and the YAML. Rejected for `sent`.
- **Deploy time from the set.** It would be wrong for every rule that the last apply didn't change. Rejected for `revisions`.

## Consequences

- **A rule changes only through git.** The dashboard edits, previews, saves and exports, and `koopla rules apply` lands the change. Nothing drifts except after a rollback, as before.
- **The preview is exactly what routing does.** It is one binary and one function, and a test pins it. There is no JSONata in the browser, and ADR-0010 §1's TypeScript port of `spec/mapping` is dropped.
- **The API grows by five routes,** one Events filter, one topic and seven codes, all additive. `RuleSet.definition` keeps the sent key order.
- **The hub stores drafts** in one table with no audit entries, and a second copy of each rule's document per revision.
- **The dashboard depends on `yaml`,** loaded lazily.
- **Overview and Rule lanes** take the Rules page's status, so a paused rule reads paused everywhere.
- **Follow-up:** `koopla rules pull`, a new issue blocked by BORG-412. Later: the hub writing to git, and a repository URL for "Open in git".
- **Accepted risks:**
  - Two people saving the same draft: the last save wins. v0.1 has one operator.
  - An exported file loses the comments of the file it replaces, until `rules pull`.
  - A preview with a large map runs up to 100 ms per expression, as a plan does. It is an operator request, and an aborted request stops it.

# ADR-0022: Auto-pause, the paused queue and pinning rules to a contract version

- **Status:** Accepted
- **Date:** 2026-12-07
- **Issue:** BORG-408

## Context

BORG-408 makes sure a breaking change never silently breaks a running flow. When the compatibility checker (BORG-407) finds a breaking change, the hub:

- pauses only the rules that use the changed fields
- queues those rules' events, so they run once the rule is fixed
- lets a rule pin to an earlier contract version while the app still serves it
- notifies through the dashboard and the configured channels, and records pause and resume in the audit log
- resumes a rule after it is updated, or after the app restores the field

It is done when an end-to-end test removes a field from `examples/invoicer`: the rule pauses, its events queue, and they run after the fix. The PM's notes narrow two words: "configured channels" means the audit webhook stream BORG-411 already ships, and the Rules page's paused state and pin picker are BORG-412. This issue builds what the hub, its API and the CLI need for them, and the dashboard notification.

**What is already fixed elsewhere:**

- **[README §6](../../spec/README.md#6-versioning-and-compatibility):** "A hub SHOULD pause rules that a breaking change affects until they are updated or pinned." "Which rules a change affects" says what a rule uses. §9 says a rule "is checked against each app's current manifest".
- **[ADR-0020 §2, §5 and §8](0020-compatibility-checker-findings-and-rule-use.md#8-what-later-issues-do-with-it):** `compat.Compare(before, after, rules)` is pure and bounded. `Report.Affected()` is "the rules a hub pauses". BORG-408 calls it in the shared publish step, inside the transaction, stores the report, takes over `Access.Pair`'s rules report, switches the hub's conformance subject, and decides how a paused rule resumes. "When the checker can't tell, the change is breaking", so some pauses are false positives that a person clears.
- **[ADR-0013](0013-delivery-retries-idempotency-and-the-offline-queue.md):** deliveries are rows, held deliveries are never scanned, an unsent delivery expires 72 hours after its event, and retention keeps events for 7 days. §3 left "a contract failure … P2 pauses the rule (BORG-408)" open.
- **[ADR-0010 §7](0010-events-and-rules.md#7-delivering-from-a-match-to-a-call):** the map runs at intake, and a delivery keeps the revision it was matched under.
- **[ADR-0005 §2](0005-hub-core-storage-and-registry-api.md#2-domain-model):** a version never changes, the hub keeps every version, and the last one published is current, even when it is older.
- **[ADR-0019 §2](0019-audit-log-hash-chain-verify-export-and-webhook.md#2-the-entry):** `rule.paused` "and others" are BORG-408's, and the checker's findings join `contract.published` as `breaking`.

**The artboards:**

- **Contracts** (`Contracts.dc.html`): an affected rule reads "paused automatically", and after pinning "pinned to v3.0.2 · running". "Pin rules to v3.0.2" pins every affected rule to the version the change was compared with, and becomes "✓ Pinned to v3.0.2 · undo".
- **Overview** (`Dashboard.dc.html`, `OverviewScale.dc.html`): "✕ Contract v3.1.0 has 4 breaking changes", "Compared with v3.0.2. 2 rules are paused until it is fixed.", and a Needs attention row "Budget contract v3.1.0 is breaking" · "Finance · 2 rules paused" · "Review →". `features/apps/health.ts` already reserves rank 0, "contract failing", for this.
- **Audit** (`Audit.dc.html`): the Hub "paused rules invoice-to-budget and expenses-to-budget automatically", with `reason` "Budget contract v3.1.0 breaks add_row" and `resume` "when the contract passes, or pin to v3.0.2".
- **Rules** (`Rules.dc.html`): "❚❚ Pause rule" and "▶ Resume rule", a "Paused" filter, and "paused by Mira K. yesterday" on Overview at 56 apps.
- **Settings** (`SettingsNotifications.dc.html`): "Pause rules automatically when a contract breaks. Calls queue up until the contract passes or someone pins the rule to an older version."
- **Events** (`Events.dc.html`): a paused rule's delivery reads "skipped · rule paused".

**The boards disagree in two places, and this ADR settles both.** The Rules, Overview, Apps and Events boards show `invoice-to-budget` as failing, while Contracts, Audit, Overview at 56 apps and `koopla dev` show it paused. It is paused. Events says a paused rule's event is skipped, while Settings and the issue say it queues. It queues. Both go into `design/README.md`'s "Known issues in the canvas".

This ADR decides the pause and pin model, which rules a change pauses, how a pause ends, what a pin changes, how the paused queue fits the offline queue, how long and how much each keeps, how `rules apply` treats paused and pinned rules, the API, audit entries and CLI output, the dashboard notification, and the storage.

**Not decided here:** the Rules page (BORG-412), the Contracts page and its sidebar badge (BORG-413), `koopla test` (BORG-409), replay (BORG-410, which can replay what a pause expires), email and per-person notifications (BORG-427), and the Settings toggle, which stays on in v0.1.

## Decision

### 1. What changes, by package

```text
spec/
├── README.md               §9: a rule is checked against each app's current manifest, or the version a hub pins it to (§5)
└── hub-api.schema.json     CompatReport, CompatFinding, RuleState, … (§9)

hub/internal/
├── domain/                 RulePause, RulePin, HoldChanges (§2, §3); the paused state and rule_removed (§6);
│                           StatusOf's paused (§6); CallRequest.Pinned (§5); four audit entry constructors (§9)
├── core/                   publish runs the check and HoldChanges (§3); Rules: Pause, Resume, Pin, Unpin, State, and apply (§4, §8);
│                           Events holds a paused rule's matches; the Dispatcher maps released deliveries and passes pins (§6);
│                           Calls checks a pinned input (§5); Registry.Check (§9)
├── store/sqlite/           + migrations/NNNN_rule_pauses_and_pins.sql, the next number (§11)
├── transport/httpapi/      six routes (§9)
└── conformance/            the compat subject moves to the hub's publish path (§12)

cli/                        koopla pair and koopla rules apply print pauses (§9)
dashboard/                  Overview's contract state, the Events page's paused status (§10)
e2e/                        the "done when" (§12)
```

No new package, port or dependency. `spec/compat` stays the only comparer. `core` can't import `spec/compat` (depguard), so `domain` aliases its report as `domain.CompatReport` and `domain.CompatFinding`, as ADR-0020 §6 names them.

`NewRegistry`, `NewAccess` and `NewRules` take a `core.Hooks{Wake, Changed}`: a publish, a pairing or an apply can release deliveries, so after its commit it wakes the dispatcher and hands the moved events to `core.Activity`, as `Events` and the `Dispatcher` already do.

### 2. Pauses and pins

**A rule is paused while it has at least one pause.** A pause has a cause:

| Cause      | Made by                                    | Says                                                                                                     |
| ---------- | ------------------------------------------ | -------------------------------------------------------------------------------------------------------- |
| `contract` | the hub, when a new version breaks it (§3) | which app, the version it last worked with (`good`), the version that breaks it (`broken`), the findings |
| `manual`   | a person (`POST …/pause`)                  | who and when                                                                                             |

**A pin** holds one rule to one stored version of one app it uses, in place of that app's current version (§5).

```go
package domain

type PauseCause string

const (
	PauseContract PauseCause = "contract"
	PauseManual   PauseCause = "manual"
)

// RulePause is one reason a rule is paused. A rule has at most one per app
// it uses, and one manual.
type RulePause struct {
	Rule  RuleID
	Cause PauseCause
	// App, Good, Broken and Findings are set for a contract pause. Good is
	// the version the rule last worked with, Broken the app's current one,
	// and Findings the breaking findings the rule uses, each with only this
	// rule's Use.
	App      AppID
	Good     Version
	Broken   Version
	Findings []compat.Finding
	At       time.Time
	By       TokenID // "" when the hub paused it
}

// RulePin holds a rule to an earlier version of one app it uses. A rule
// has at most one per app.
type RulePin struct {
	Rule    RuleID
	App     AppID
	Version Version
	At      time.Time
	By      TokenID
}
```

- **Both are keyed by rule id, across revisions,** like `rule_runs` (ADR-0017 §6). An apply that leaves a rule unchanged leaves its pauses and pins alone. §8 says what changing or removing it does.
- **Pauses and pins are hub state, not rule documents.** The rule in git says what should run. A pause says it can't run right now, and a pin says which contract the hub holds it to meanwhile. Both are temporary, set from the dashboard in one click, and recorded in the audit log (Options).
- **The Settings toggle is always on** in v0.1. Turning auto-pause off can come with Settings.

### 3. Which rules a change pauses

**When a publish changes an app's current version** from P to N, `publish` (shared by `Registry.Publish` and `Access.Pair`) runs the check inside its `Update`. That includes a new version, and a stored one made current again. A first version, or a republished current one, changes nothing and runs no check.

**"The rules that use the changed fields" are `compat.Report.Affected()`, exactly.** A rule is affected when it uses a breaking finding, as ADR-0020 §5 and README §6 define use:

- the event it names, or the action it names
- a payload field its map reads, a field containing it, or a field inside it; a map that may read anything, such as `$string($)`, reads the whole payload
- an input field its map sets, or a field inside it
- a newly required top-level input field, whether or not it is mapped

Safe findings never pause. Breaking findings that no rule uses pause nothing: they still need a major version.

**Each rule is compared from its own baseline,** the version of the app it last worked with:

| The rule, at this app | Its baseline            |
| --------------------- | ----------------------- |
| pinned to V           | V                       |
| paused by this app    | that pause's `good`     |
| otherwise             | P, the previous current |

`domain.HoldChanges` groups the active rules that use the app by baseline and calls `compat.Compare(baseline, N, rules)` once per group, usually once. Then for each rule:

| The rule was        | Affected                                            | Not affected                                     |
| ------------------- | --------------------------------------------------- | ------------------------------------------------ |
| running at this app | paused: `contract`, `good` P, `broken` N, findings  | nothing                                          |
| paused by this app  | stays paused: `broken` becomes N, findings replaced | that pause ends: the app restored the field (§4) |
| pinned at this app  | stays pinned                                        | the pin ends: it isn't needed (§5)               |

A pin also ends when N is the pinned version.

```go
// HoldChanges decides what an app's new current version, next, does to the
// pauses and pins of the active rules that use it. prev is the version
// that was current. It is pure: the caller reads every input in its
// transaction and writes the outcome there.
func HoldChanges(prev Version, next *Contract,
	rules []Rule, pauses []RulePause, pins []RulePin,
	version func(Version) (*Contract, error), now time.Time) (HoldOutcome, error)

type HoldOutcome struct {
	Pause   []RulePause // new contract pauses, and pauses whose Broken moved
	Restore []RulePause // contract pauses that end
	Unpin   []RulePin   // pins that end
}
```

- **It runs inside the `Update`,** as ADR-0020 §8 decided, so a pause commits with the version: an event received after the commit sees the pause. `Compare` doesn't run JSONata and reads at most 50,000 nodes. The compiled rules come from the `ruleSets` cache, read before the `Update`; if the active revision moved meanwhile, the step compiles the new one inside. Manifests are checked once per digest through a cache of `CheckedManifest`s.
- **The report** is `compat.Compare(P, N)` with every active rule that uses the app. It is the app's check (§9, §11): what Overview and Contracts show and `contract.published` summarises. BORG-409's `koopla test` (PR #42) computes the same report in `domain.CheckContract`, its dry run of a publish. Both call `domain.CompareContracts`, so a check and a publish never disagree on the report ([ADR-0021 §1](0021-koopla-test-the-check-endpoint-ci-tokens-and-output.md#1-the-hub-compares-post-apiv1manifestscheck)). The decisions use `HoldChanges`' per-baseline compares, so `koopla test` still lists a pinned rule that a change touches: it uses the changed field, and the pin is a bridge.
- **`Access.Pair`'s report comes from this step.** `AppRules` becomes `{ using, paused }`, where `paused` lists the rules this app has paused after the publish, each with its findings. `checkRules`, the `CheckRule` run outside the `Update` and `BrokenRule` go.
- **The caller publishes after the commit:** `TopicApps` and `TopicAudit` as now, `TopicRules` when a pause or pin changed, and `wake` when a rule resumed.

### 4. How a pause ends

| What happens                                                                                                | Who      | Which pauses end                                          |
| ----------------------------------------------------------------------------------------------------------- | -------- | --------------------------------------------------------- |
| The app publishes a version the rule works with again (§3)                                                  | the hub  | that app's pause                                          |
| The rule changes in an apply (a new digest). The apply already checked it against current (§8)              | operator | every contract pause, and every pin. A manual pause stays |
| `POST /api/v1/rules/{rule}/resume`, when README §9's check passes against the contracts the rule is held to | operator | every pause, manual and contract                          |
| The rule is pinned at the app that paused it (§5)                                                           | operator | that app's pause                                          |

**A rule whose last pause ends resumes:** its paused deliveries are released (§6) in the same transaction, and the dispatcher wakes after the commit.

- **Automatic resume uses `Compare`,** from the baseline, so it is exact about what the rule uses: an app that brings back `currency` as optional resumes a rule that maps it.
- **Explicit resume uses README §9's check, not `Compare`.** A pause that ADR-0020 §4's caution made for nothing, such as a changed `anyOf` that the rule's map doesn't care about, would only be flagged again. §9 says whether the rule works with the contract, the same gate every apply passes. It fails with the problems, pointing into the rule.
- **Re-applying an unchanged rule doesn't resume it.** ADR-0020 §8 suggested re-applying, but an unchanged apply stores nothing (ADR-0017 §4), and resuming every rule that an unrelated apply happens to pass would resume rules nobody looked at. Resume is its own request.
- **Removing the rule** from the set ends its pauses and pins, and fails its paused deliveries as `rule_removed`.

### 5. Pins

**A pin swaps the contract the hub holds a rule to,** for one app, where the hub can check it:

| Where                                    | Unpinned                          | Pinned to V                                                                     |
| ---------------------------------------- | --------------------------------- | ------------------------------------------------------------------------------- |
| README §9's check, in plans and `resume` | the app's current version         | V                                                                               |
| §3's comparison                          | from the previous current         | from V                                                                          |
| a call's input check (`Calls`)           | the app's current version         | V's input schema. `CallRequest.Pinned` carries V, and the call record stores it |
| everything else about a call             | the app's current version         | still the current version: transport, `idempotent` and the output check         |
| an event's payload check                 | the sending app's current version | unchanged: the app sends what it sends                                          |

- **The output stays on the current version** because the app produces it under its current contract, and no rule reads an action's output in spec 0.1 (ADR-0020 §5). When rules can read outputs, the pin covers them too.
- **A pin on the `on` app** changes only the check and the baseline. It helps where the payload still carries what the rule reads, which is when the checker's caution was wrong.

**Setting one:** `PUT /api/v1/rules/{rule}/pins/{app}` with `{ "version": "1.2.0" }`. The rule must be in the active set and name the app, and the version must be stored and not current. The rule must pass §9 against V, with its other app at its current or pinned version. A pin replaces an earlier one on the same app, and ends that app's pause (§4). The Contracts board's "Pin rules to v3.0.2" sends one request per affected rule, and "undo" deletes them.

**A pin ends when:**

- someone deletes it. The hub then compares the rule from V to the current version, as in §3: if it is affected, it pauses
- the rule changes or is removed (§8)
- the app's current version works for the rule again, or is V (§3)

**"While the app still serves it."** A spec 0.1 manifest declares one version, so the hub can't know which earlier versions an app still accepts. The person who pins says it does, and every call shows whether it does. An app that no longer accepts V's input answers -32601 or -32602, and the delivery fails as `not_retryable` (ADR-0013 §3). It is visible on Events and Overview, and BORG-410 can replay it. The hub ends a pin on its own only when it isn't needed any more. Re-pausing on a refusal, and a manifest field for the versions an app still serves, are in Options.

### 6. The paused queue, and how it fits the offline queue

**A delivery gains a stored state, `paused`:** its rule is paused. The dispatcher never reads it, it spends no attempts, and it keeps the `attempts` it had. The moves it adds to ADR-0013 §2's machine:

```mermaid
stateDiagram-v2
  [*] --> paused: matched a paused rule (map not run)
  [*] --> pending: matched, map ok
  pending --> paused: its rule paused
  sending --> paused: attempt ended with a retry while its rule is paused
  paused --> pending: released (§4): due now, mapped again
  paused --> failed: 72 h after its event (expired), or rule removed (rule_removed)
```

- **The store keeps one invariant:** no delivery is `pending` while its rule has a pause. A pause moves the rule's `pending` deliveries to `paused` in its own transaction, including retries waiting out their backoff and deliveries held for an offline app. Every later write that would make a delivery `pending` (`AddEvent`, `SetDelivery` and `UnclaimDelivery`) stores `paused` instead, in the same statement. So an event whose intake read raced a pause is still held, as `ClaimDelivery`'s re-check covers the offline hold (ADR-0013 §7). A `sending` attempt finishes, and its next state follows the same rule.
- **Intake doesn't run a paused rule's map.** `Events.Publish` reads the paused rule ids in its `View`, and records their matches as `paused` with no input. A map that would fail on the changed payload would otherwise dead-letter events that should wait. "Last ran" still moves: the rule matched.
- **A released delivery is mapped again,** with the rule as it is at release. That is the "done when": a rule fixed by an update has to run its new map on the events it held, or the queue would replay the break. A rule resumed for any other reason has the same document, so it builds the same input. Release sets `rule_set` to the active revision, clears `params`, and makes the delivery due at once.
- **The dispatcher maps before the claim,** outside any transaction. A due delivery with no `params` has its event's payload read and the map of its revision applied. `ClaimDelivery` stores the input it built in the same statement as the claim, only where the row has none. A map that fails moves it to `failed` with `mapping_error` (`FailUnmapped`). So JSONata never runs inside a write, and releasing 100,000 held events is one `UPDATE`.
- **The call id stays,** as ADR-0013 §6 requires. If an earlier attempt may have run under the old map, an app that de-duplicates on the id skips the new one: at most once, as ADR-0013 promises.
- **A call failure doesn't pause.** ADR-0013 §3 said P2 would pause on `output_invalid`. It won't: the action ran, no rule reads the output, and pausing would hold calls that work. The checker pauses on what a manifest declares; failed calls show on Events and Overview.

**The two queues side by side:**

|                         | Offline hold (ADR-0013 §5)                        | Pause hold                          |
| ----------------------- | ------------------------------------------------- | ----------------------------------- |
| Holds the calls of      | an unreachable app                                | a paused rule                       |
| Stored as               | `pending`, held while `apps.unreached_at` says so | `paused`                            |
| Holds                   | retries. First attempts go out one at a time      | everything, first attempts included |
| Released by             | any contact from the app                          | a resume (§4)                       |
| Spends attempts         | no                                                | no                                  |
| Expires                 | 72 hours after the event                          | the same clock                      |
| Read by `DueDeliveries` | never: the partial indexes skip it                | never: it isn't `pending`           |

**They compose in order.** A released delivery is `pending`, and if its app is unreachable the offline hold takes over. The dispatcher's loop, claim and backoff don't change.

**The Events feed** gains the status `paused`, after `failed` and before `retrying`: a delivery is waiting for a person. `DeliverySummary.state` gains `paused`, and `FailReason` gains `rule_removed`. `domain.StatusOf` and the store's status expression change together (ADR-0015 §2).

### 7. How long and how much

| What              | Kept                                                                                                                                         | Bound                                     |
| ----------------- | -------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------- |
| A pause           | until §4 ends it. No time limit                                                                                                              | one per app the rule uses, and one manual |
| A pin             | until §5 ends it. No time limit                                                                                                              | one per app the rule uses                 |
| A pinned version  | for good: the hub keeps every version (ADR-0005). `rule_pins`' foreign key stops any future pruning from deleting a pinned one               | none                                      |
| A paused delivery | until it is released, or 72 hours after its event: then it fails as `expired`, and BORG-410 can replay it for the rest of the event's 7 days | no count limit                            |
| Its event         | while it has a paused delivery, as for `pending` and `sending` (ADR-0013 §9)                                                                 | 72 hours, then retention as usual         |

- **The queue has no count limit** because pausing adds no rows. A paused delivery is the row the rule would have written while running, held instead of sent, and deleted with its event like any other. The 72-hour expiry bounds it as it bounds the offline queue. A limit would drop events while there is room, which is the silent loss a pause exists to prevent.
- **One expiry for every unsent delivery.** A breaking change on Friday evening and a fix on Monday is about 64 hours. A later fix replays the expired ones from Events within the 7 days.
- **A resume releases up to 72 hours of events at once.** The dispatcher's 8 workers send them oldest first, and an app that slows down meets the offline hold.
- **A pin has no time limit,** because one that expired would pause a working rule at a moment nobody chose. The Rules page shows how long a rule has been pinned (BORG-412).

### 8. Plans and applies with paused and pinned rules

- **Added and changed rules** are checked against the current versions, with no pin, and must pass, as today.
- **Unchanged rules** are checked against the contracts they are held to: V for a pinned app.
- **An unchanged paused rule that fails doesn't refuse the set.** Its row says it stays paused, with its problems. Otherwise a broken app would block every apply until someone changed that rule. An unchanged rule that isn't paused and fails still refuses the set.
- **In `Apply`'s `Update`:** a changed rule loses its pins and contract pauses, and resumes if no pause is left, with its paused deliveries released under the new revision (§6). A removed rule loses its pauses and pins, and its paused deliveries fail as `rule_removed`.
- **`PlannedRule` gains** `paused` (it stays paused), `pausedBy` (with `paused`: the pauses that keep it paused, each `{cause, app?, version?}` with the broken version, so the CLI can say `stays paused by shop@2.4.1` or `by hand`; a changed rule lists only its manual pause), `resumes` (this apply resumes it), `held` (its paused deliveries), `problems` (only on a paused rule) and `pinned` (the pinned apps; `from` and `to` already name the version checked, which is then V). `RuleActivity` gains `Held`.
- **A restore** (ADR-0017 §4) applies an older revision, so each rule it changes is a changed rule here.

### 9. The API, the audit entries and the CLI

Every route is the operator's. A write publishes `TopicRules` and `TopicAudit` after its commit, and `TopicApps` when an app's `contract` changed. A write that changes nothing, such as pausing a paused rule, stores and publishes nothing.

| Route                                    | Body → answer                                                                              | Fails with                                                                                        |
| ---------------------------------------- | ------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------- |
| `GET /api/v1/rules/state`                | → `RuleStates`: each active rule by id, `running` or `paused`, its pauses, pins and `held` | —                                                                                                 |
| `POST /api/v1/rules/{rule}/pause`        | → `RuleState`                                                                              | 404 for a rule not in the active set                                                              |
| `POST /api/v1/rules/{rule}/resume`       | → `RuleState`                                                                              | 404; 422 with §9's problems                                                                       |
| `PUT /api/v1/rules/{rule}/pins/{app}`    | `{ "version" }` → `RuleState`                                                              | 404 for the rule, app or version; 422 `pin_app_unused`, `pin_current`, or §9's problems against V |
| `DELETE /api/v1/rules/{rule}/pins/{app}` | → `RuleState`                                                                              | 404 for the rule                                                                                  |
| `GET /api/v1/apps/{app}/check`           | → `AppCheck`: `{ app, version, against, report }`, the current version's check (§3)        | 404 for the app                                                                                   |

The 404s are `rule_not_found` (the problem's `rule` names it), `app_not_found` and `manifest_not_found`, and §9's problems come as `rule_incompatible` with `problems` pointing into the rule, as `spec/README.md`'s "Paused and pinned rules" lists them.

**`hub-api.schema.json`** gains `CompatReport` and `CompatFinding` with ADR-0020 §6's names and shape, `RuleStates`, `RuleState`, `RulePause`, `RulePin`, `PinRequest`, `AppCheck` and `PausedRule`. It changes:

- `App` gains `contract`, present once the app has changed version: `{ "version": "2.0.0", "against": "1.2.0", "breaking": 1, "paused": ["invoice-on-order"] }`. `paused` lists the rules this app's contract has paused now, sorted. It is what the Overview notification reads (§10).
- `AppRules` becomes `{ using, paused: PausedRule[] }`, and `BrokenRule` goes (§3).
- `PlannedRule` gains §8's members. `EventStatus` and `DeliverySummary.state` gain `paused`, the failure reasons gain `rule_removed`, and `CallAttempt` gains `pinned`.

**Audit entries,** one per change and cause, in the transaction that makes it. One publish that pauses two rules writes one `rule.paused` naming both, as the Audit board shows.

| Action               | Actor                               | `detail`                                                                                                                                     | Written by                                     |
| -------------------- | ----------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------- |
| `contract.published` | as now                              | as now, plus `breaking` (the count) and `findings`: the first 20 breaking ones as `{ at, path, code, reason }`                               | as now                                         |
| `rule.paused`        | hub (contract), operator (manual)   | `{ "rules": […], "cause": "contract", "app": "invoicer", "version": "2.0.0", "against": "1.2.0" }`, or `{ "rules": […], "cause": "manual" }` | the publish step, `Rules.Pause`, `Rules.Unpin` |
| `rule.resumed`       | hub (restored), operator (the rest) | `{ "rules": […], "cause": "restored" \| "changed" \| "pinned" \| "manual", "released": 12 }`                                                 | the publish step, `Apply`, `Pin`, `Resume`     |
| `rule.pinned`        | operator                            | `{ "rule", "app", "version", "previous": null \| "1.1.0" }`                                                                                  | `Rules.Pin`                                    |
| `rule.unpinned`      | operator (deleted), hub (the rest)  | `{ "rule", "app", "version", "cause": "deleted" \| "compatible" \| "changed" \| "removed" }`                                                 | `Unpin`, the publish step, `Apply`             |

`apps` is every app of the rules named, as ADR-0019 §2 requires. The webhook stream sends these as it sends every entry: that is v0.1's "configured channels".

**The CLI** gets no new command. The dashboard gives pause, resume and pin (BORG-412, BORG-413), and the API serves scripts.

- `koopla pair` prints `AppRules.paused`. `design/specs/cli-pair.md` §3 says "the hub still runs the rule, so its calls may fail". It becomes: the hub paused it, its events are held for up to 72 hours, and it resumes when the rule is updated or the app restores the field. The engineer drafts the copy in the spec's voice, and the Designer reviews it on the PR.
- `koopla rules apply` shows a paused rule's row as staying paused, with its problems, a changed one as resuming with its held events, and a removed one as dropping them. `cli-rules.md`'s "queued calls go out as before" stays true for running rules only.

### 10. The dashboard notification

- **Overview.** An app whose `contract.paused` isn't empty is in health state `contract`, rank 0 (`features/apps/health.ts`). Needs attention counts it. The app card, the app panel and Needs attention show the boards' copy: "✕ Contract v{version} has {breaking} breaking changes", "Compared with v{against}. {n} rules are paused until it is fixed.", and the row "{App} contract v{version} is breaking" · "{n} rules paused" · "Review →". "Review" opened the Audit log filtered to the app until BORG-413 built Contracts; it now opens `/contracts/{app}`, where the page pins and unpins through §9's endpoints ([ADR-0023](0023-contracts-page-comparisons-diffs-and-rule-use.md)).
- **Events.** The `paused` status and its filter. A paused delivery reads "rule paused · held", not the board's "skipped" (Context).
- **Live.** The page updates on `apps`, `rules` and `audit`, which §9's writes publish.

### 11. Storage

`migrations/NNNN_rule_pauses_and_pins.sql`, the next number:

```sql
ALTER TABLE apps ADD COLUMN check_against TEXT;  -- the version the current one was compared with
ALTER TABLE apps ADD COLUMN check_report  TEXT;  -- that CompatReport, as JSON
ALTER TABLE calls ADD COLUMN pinned TEXT;        -- the version the input was checked against, when pinned

CREATE TABLE rule_pauses (
  rule      TEXT    NOT NULL,              -- a rule id, across revisions
  app       TEXT    NOT NULL DEFAULT '',   -- the app whose change broke it; '' for a manual pause
  cause     TEXT    NOT NULL CHECK (cause IN ('contract', 'manual')),
  good      TEXT,                          -- the app's version the rule last worked with
  broken    TEXT,                          -- the app's version that breaks it
  findings  TEXT,                          -- JSON: the CompatFindings it uses
  paused_at INTEGER NOT NULL,              -- Unix ms
  paused_by TEXT,                          -- the token id; NULL for the hub
  PRIMARY KEY (rule, app),
  CHECK ((cause = 'manual') = (app = '')),
  CHECK ((cause = 'contract') = (good IS NOT NULL AND broken IS NOT NULL AND findings IS NOT NULL)),
  FOREIGN KEY (app, good)   REFERENCES manifests (app, version),
  FOREIGN KEY (app, broken) REFERENCES manifests (app, version)
) STRICT;

CREATE TABLE rule_pins (
  rule      TEXT    NOT NULL,
  app       TEXT    NOT NULL,
  version   TEXT    NOT NULL,
  pinned_at INTEGER NOT NULL,
  pinned_by TEXT    NOT NULL,
  PRIMARY KEY (rule, app),
  FOREIGN KEY (app, version) REFERENCES manifests (app, version)
) STRICT;
```

- **The check lives on the app, not the version.** ADR-0020 §8 said "beside the version", but a version can become current again after a different one, so its check depends on what came before. Any two versions can be compared on demand, since `Compare` is pure.
- **`deliveries` is rebuilt,** as in ADR-0013 §9, because SQLite can't change a `CHECK`. `state` gains `paused` and `reason` gains `rule_removed`. `params` may be `NULL` with no `problems` while the delivery is `pending` or `paused`, which means it hasn't been mapped. `sending` and `delivered` need `params`. Every index of ADR-0013 §9 and ADR-0015 is recreated, with `changes`, and one is added: `deliveries_paused ON deliveries (rule) WHERE state = 'paused'`.
- **Expiry and retention** treat `paused` like `pending`: `ExpireDeliveries` fails it 72 hours after its event, and `DeleteEvents` keeps its event.

**The store port gains:**

```go
// ReadTx
RulePauses(ctx context.Context) ([]domain.RulePause, error) // every pause, by rule then app
RulePins(ctx context.Context) ([]domain.RulePin, error)     // every pin, by rule then app
AppCheck(ctx context.Context, app domain.AppID) (domain.AppCheck, error)

// Tx
PutAppCheck(ctx context.Context, check domain.AppCheck) error // only while check.Version is current
PutRulePause(ctx context.Context, p domain.RulePause) error
DeleteRulePause(ctx context.Context, rule domain.RuleID, app domain.AppID) error // app "" is the manual pause
PutRulePin(ctx context.Context, p domain.RulePin) error
DeleteRulePin(ctx context.Context, rule domain.RuleID, app domain.AppID) error
HoldDeliveries(ctx context.Context, rule domain.RuleID) ([]domain.EventID, error)                            // pending → paused
ReleaseDeliveries(ctx context.Context, rule domain.RuleID, revision int, due time.Time) ([]domain.EventID, error) // paused → pending, unmapped
DropDeliveries(ctx context.Context, rule domain.RuleID) ([]domain.EventID, error)                            // paused → failed, rule_removed
FailUnmapped(ctx context.Context, failed domain.Delivery) (bool, error) // its Call, Attempts and Problems
```

`ClaimDelivery` gains `params`, the publish step stores the app's check with `PutAppCheck`, and `AddEvent`, `SetDelivery` and `UnclaimDelivery` keep §6's invariant. The moves return the events they moved, not a count, so the caller sends their rows to the Events feed (ADR-0015 §8). The Events feed's `paused` filter reads its candidates through `deliveries_paused` (ADR-0015 §4).

### 12. Tests and the "done when"

Tests come first, as in ADR-0005 §9.

| Package             | Tests                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| ------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `domain`            | `HoldChanges` for each row of §3's two tables: a used and an unused breaking change, a safe one, a rule at both ends, a rule paused by both its apps, a pinned rule, a restore from `good` after a second breaking version, N equal to the pin, and a first version. `StatusOf` with `paused`. Each audit constructor                                                                                                                                                                                                                                                                                                               |
| `store/sqlite`      | Migrating a database with a delivery in each state. Every new `CHECK`. The invariant in `AddEvent`, `SetDelivery` and `UnclaimDelivery`. Hold, release (unmapped, new revision, due now), drop and `FailUnmapped`. Expiry and retention with `paused`. `DueDeliveries`' plan never reads a paused row. A pin's foreign key                                                                                                                                                                                                                                                                                                          |
| `core`              | On SQLite in `t.TempDir()`, with a fake clock. A publish pauses exactly `Affected()` and holds its pending deliveries, and the pairing report lists them. An event for a paused rule is held, unmapped. A restore resumes and releases. A changed rule resumes and its held events run the new map. `resume` passes and fails with problems. A pin checks the input against V and ends its pause, unpin pauses again, a compatible publish ends the pin. Removing a rule drops its held deliveries. A paused rule doesn't refuse an apply, and a failing running one does. Expiry at 72 hours. A restart while paused loses nothing |
| `transport/httpapi` | Each route, its errors and its golden body, checked against the schema                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `transport/jsonrpc` | End to end on `httptest` apps (ADR-0010): invoicer drops `currency` at 2.0.0, two events are held and nothing reaches invoicer, 2.1.0 brings it back, and each event is delivered once. The same with a pin to 1.2.0                                                                                                                                                                                                                                                                                                                                                                                                                |
| `conformance`       | The compat subject becomes the hub's own path, the report the publish step stores, and the `TODO(BORG-408)` marker goes (ADR-0020 §7)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `cli`, `dashboard`  | Each new line and state, as their specs list them, with axe on the dashboard                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `e2e`               | **The "done when"**, with the hub, the CLI and both examples as processes (ADR-0018): `invoice-on-order` is applied, invoicer publishes 2.0.0 without `currency`, `GET /rules/state` shows the rule paused, two orders are paid and their deliveries are `paused` with no call made. Then `koopla rules apply` with the rule's `currency` entry removed, and both invoices are created, once each                                                                                                                                                                                                                                   |

### 13. Delivery

One PR, which this ADR opens. Its commits, in order: this ADR; the spec (README §9's sentence, `hub-api.schema.json`); `domain`; the store; `core`; `httpapi`; conformance; the CLI; the dashboard; e2e; the docs. The docs are `hub/AGENTS.md`, `cli/AGENTS.md`, `dashboard/AGENTS.md`, `design/README.md`'s known issues, and the pointers in ADR-0013 §2 and §3, ADR-0016 §4, ADR-0017 §6, ADR-0019 §2 and ADR-0020 §7 and §8. The Designer reviews the CLI and dashboard copy on the PR before QA.

**Two open PRs touch the same ground,** and whichever merges second adapts:

- **BORG-409 (PR #42)** adds `CompatReport`, `CompatFinding`, `domain.CheckContract` and an API definition named `ContractCheck`, the check endpoint's answer. This ADR's app check is `AppCheck`, in the API and as `domain.AppCheck`, so the two don't clash.
- **BORG-410 (PR #43)** moves `failed` deliveries back to `pending` on a replay, and rebuilds `deliveries`' indexes with a `base` column. A replay keeps §6's invariant like every other write: a replayed delivery whose rule is paused is stored `paused`, and runs when the rule resumes. Deliveries a pause failed (`expired`, `rule_removed`) are replayable. BORG-410's migration, `0014_replays.sql`, runs after this one: it adds `base` and `replay` to the rebuilt `deliveries` and rebuilds `deliveries_first` and `deliveries_retrying` on `base`.
- **Migration and ADR numbers** are mechanical conflicts, resolved by renumbering when the second PR merges.

## Options considered

**Where pins live**

- **In the rule file, as `pin: { invoicer: "1.2.0" }`.** It would be reviewed in git, but a pin bridges the time until the rule is updated, and updating it ends the pin. In git it would outlive its purpose, need a `rule.schema.json` change, and couldn't be set from the Contracts board in one click. Rejected: pins are hub state, like pauses, and the audit log records them.
- **A range, such as `1.x`.** A version names one contract (ADR-0005), and the boards pin to one exact version. Rejected.

**The paused queue**

- **Derived, like the offline hold:** deliveries stay `pending`, and the dispatcher skips those whose rule is paused. `DueDeliveries` reaches deliveries by app and due time, so a paused rule's held rows on a reachable app would be read on every look. Rejected for a stored state that no partial index holds.
- **Skipping a paused rule's events,** as the Events board shows. That loses them. The issue and the Settings board say they queue. Rejected.
- **Sending the input mapped at intake on release.** A rule fixed by an update would replay its break. Rejected. **Mapping again inside the resuming transaction** would run JSONata for up to 72 hours of events while holding SQLite's only writer. Rejected for mapping in the dispatcher before the claim.
- **A count limit per paused rule.** Rejected (§7).
- **A longer expiry for paused deliveries, or none.** Two clocks for one kind of row, and with none, a rule nobody fixes keeps its events for good. Rejected for 72 hours and replay.

**Resuming**

- **Resume on any apply that passes an unchanged paused rule.** An unrelated apply would resume a rule nobody looked at, and README §9 ignores what constrains values, so a narrowed `enum` would pass. Rejected: a changed rule, or an explicit resume.
- **Refusing a set that holds a paused rule that fails.** One broken app would block every apply. Rejected (§8).
- **Explicit resume through `Compare`.** It would flag the same false positive again. Rejected for README §9's check.

**Pins and "still serves"**

- **Re-pause a pinned rule when its app answers -32601 or -32602,** and hold the delivery. It would make "still serves" a runtime check, but it puts pause writes into the dispatcher's next-state step. Deferred: the failures show and can be replayed, and it can be added without breaking anything if pins see refusals.
- **A manifest field listing the versions an app still serves,** with `meta.version` on calls. A spec change, and the SDK would have to serve two schemas per action. Deferred until an SDK can.
- **Checking the output against V too.** The app answers under its current contract, so a pin across an output change would fail every call after the action ran. Rejected while no rule reads outputs.

**Other**

- **Pausing on `output_invalid`** (ADR-0013 §3). Rejected (§6).
- **Storing the report with each version.** Rejected (§11).
- **New CLI commands** (`koopla rules pause`, `resume`, `pin`). No board shows them, and the dashboard covers them. Deferred until someone asks for them.

## Consequences

- **A breaking change pauses only the rules that use it,** in the transaction that publishes the version. No rule runs on a contract the checker says is broken, and its events wait up to 72 hours, then run with the rule as fixed.
- **A paused rule clears itself** when its app publishes a version it works with, or when the rule is updated. A person clears a false positive with one resume, or bridges a break with a pin.
- **Pausing costs no storage:** a held delivery is the row the rule would have written. A resume costs one `UPDATE`, and the dispatcher maps released deliveries one at a time.
- **The API grows** by six routes and their definitions, and `AppRules`' shape changes with the CLI in the same PR. Nothing outside this repo reads it yet.
- **The spec changes in one sentence** (§9). `rule.schema.json` doesn't change.
- **The older ADRs point here:** ADR-0013 §2 (`paused`) and §3 (no pause on `output_invalid`), ADR-0015 §2 (`paused` status), ADR-0016 §4 (the pairing report), ADR-0017 §6 (`held`), ADR-0019 §2 (the actions) and ADR-0020 §7 and §8.
- **Accepted risks:**
  - False positives, by ADR-0020's design, pause rules until a person resumes them.
  - A pin is the operator's word that the app still serves V. When it doesn't, calls fail visibly instead of pausing.
  - A resume after a long pause sends a burst, which the offline hold paces.
  - A rule paused for more than 72 hours loses its oldest events to `expired`, and they need a replay.

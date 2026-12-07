# ADR-0024: Replaying failed calls: the run, the selection, rule versions and the audit entry

- **Status:** Accepted
- **Date:** 2026-12-07
- **Issue:** BORG-410

## Context

BORG-410 lets a person fix the cause of a failed call and run it again without losing the event:

- keep failed calls with the original event, the mapped input and the error
- replay one call or a filtered batch, from the Events page or with `koopla replay`
- replay against the current rule version or the one that originally ran
- idempotency keys, so a replay never creates a duplicate in the target app
- record every replay in the audit log with who started it

It is done when a call that failed because `examples/invoicer` was stopped succeeds on replay after the invoicer restarts, and no duplicate invoice is made.

**Already fixed elsewhere, and not restated here:**

- **[ADR-0013](0013-delivery-retries-idempotency-and-the-offline-queue.md)**: a delivery's states, `FailReason`, `NextState`, the hold and the one probe for an unreachable app, the 72-hour expiry, and the call id as the idempotency key. §9 names the seam: "a replay could move a `failed` delivery back to `pending` with a fresh budget, keeping its call id and continuing its attempt numbers … BORG-410 decides."
- **[ADR-0015](0015-events-feed-read-model-activity-and-filters.md)**: event rows and their status, `EventFilter` and its store sources, `changes`, and `activity`. §8 says "Replays in BORG-410 will" add 1 to `changes`. §12 leaves "Replay now", "Replayed by you" and the Overview stream's Replay to this issue.
- **[ADR-0010 §6 and §7](0010-events-and-rules.md#7-delivering-from-a-match-to-a-call) and [ADR-0017](0017-koopla-rules-apply-rollback-audit-and-last-ran.md)**: rule revisions never change, a delivery names its revision, and the active set is the highest revision.
- **[ADR-0019](0019-audit-log-hash-chain-verify-export-and-webhook.md)**: `appendAudit` inside the change's `Update`, one constructor per action, and `replay.*` with "the called apps" as `apps`.
- **[ADR-0017 §2](0017-koopla-rules-apply-rollback-audit-and-last-ran.md#2-the-hub-and-the-operator-token) and §5**: how a CLI command finds the hub and the operator token, and the plan, confirm and apply session.

**"Keep failed calls" already holds.** A failed delivery keeps its event's payload, its mapped input (`params`) or its map's problems, and every attempt's record with outcome, response and problems, for 7 days. This ADR changes only when that window starts (§7).

**The designs:**

- **Events** (`Events.dc.html`): "↻ Replay now" in a failed event's detail. While it runs, the timeline adds "Replaying… · sent by you just now", then "Replayed by you · ✓ 200 OK in 44 ms", and the row reads "✓ replayed".
- **Overview** (`Dashboard.dc.html`): a Replay button on each failed line of the Event stream ("failed calls · replay from the stream").
- **Audit** (`Audit.dc.html`): "Alex N. replayed 3 failed calls to budget.add_row", tag `replay`, with the Details line "result: 3 failed again: contract still breaking".
- **`koopla dev`** (`CliDev.dc.html`, P4): `r` replays an app's failed calls: "↻ replayed 3 calls to budget.add_row · still failing: contract v3.1.0", or "✓ nothing to replay for …".
- **`koopla replay`** has no artboard. Neither has the choice of rule version. The Designer specs both (§11).

## Decision

### 1. What changes, by package

| Package                          | Gains                                                                                                                                                                                |
| -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `spec`                           | the replay bodies in `hub-api.schema.json` and `DeliverySummary.replay` (§9); README §7 "Retries" and §8; the description of `meta.attempt` in `call.schema.json`                    |
| `hub/internal/domain`            | `Delivery.Replay` and `Delivery.Base`, with `Run()`; `NextState`, `StatusOf` and the hold read the run (§2); `ReplaySelection`, `Against`, `ReplaySkip`, `Rerun` and the audit entry |
| `hub/internal/core`              | `Replays`: `Plan`, `Start` and `Read` (§5)                                                                                                                                           |
| `hub/internal/store/sqlite`      | migration `0014_replays.sql` (§8): the `replays` table, two columns, two rebuilt indexes; expiry and retention from the replay (§7)                                                  |
| `hub/internal/transport/httpapi` | three routes (§9)                                                                                                                                                                    |
| `cli`                            | `koopla replay` (§10)                                                                                                                                                                |
| `dashboard`                      | Replay on the Events page and the Overview stream, `replay.started` on the Audit page (§11)                                                                                          |
| `e2e`                            | the done-when step (§12)                                                                                                                                                             |

No new package, port or dependency. The dispatcher stays the only thing that sends a rule's calls: a replay only moves deliveries back to `pending`.

### 2. A replay starts a new run of the same delivery

```mermaid
stateDiagram-v2
  failed --> pending: replayed (a new run, due at once)
  pending --> sending: claimed, as in ADR-0013
```

A replay moves a `failed` delivery to `pending`, due at the replay's time. Everything else about the delivery carries on:

- **The call id stays.** It is the idempotency key (ADR-0013 §6), so an app that de-duplicates on it returns what it already did instead of running the action again. This is what keeps a replay from making a second invoice, and it holds for every reason a call failed, including the ones where the action may have run (`output_invalid`, a `timeout`, `outcome_unknown`).
- **Attempt numbers continue.** The replay's first attempt is `attempts + 1`, so `(id, meta.attempt)` stays unique and the SDK's check for repeated requests (ADR-0011 §5, step 7) never mistakes a replay for one.
- **The budget is fresh,** and the hold and the probe treat the replay as new: it starts a new run (below).
- **Only `failed` deliveries are replayed,** and the move is one conditional `UPDATE` that expects the `changes` it read. Two replays of one call can't both start it, and a `pending`, `sending` or `delivered` one is never sent again by a replay.
- **One row per delivery.** `deliveries` keeps `(event, rule)` as its key. The row names its latest replay. Earlier replays are in the audit log, and their attempts in the call log.

**The run.** `Delivery.Base` is set to the delivery's `attempts` when it is replayed, and `Delivery.Run()` is `Attempts − Base`: the attempts in this run. Before any replay, `Base` is 0. Everything ADR-0013 and ADR-0015 decide from `attempts` now reads the run:

| Where                                        | Before                | Now               |
| -------------------------------------------- | --------------------- | ----------------- |
| `NextState`: no attempts left                | `attempts ≥ max`      | `run ≥ max`       |
| `Backoff(n)` after a failed attempt          | `n = attempts`        | `n = run`         |
| The hold: retries wait while unreachable     | `attempts ≥ 1`        | `run ≥ 1`         |
| The probe: one first attempt at a time       | `attempts = 0`        | `attempts = base` |
| `StatusOf`: `retrying` rather than `pending` | `attempts ≥ 1` or `2` | `run ≥ 1` or `2`  |

- So a replay gets `retry.attempts` new attempts, and its first retry waits 30 seconds, not up to an hour.
- **Its first attempt goes out even while the app is unreachable,** as a probe, one at a time with the app's other first attempts. A person who replays is saying the cause is fixed, and an app that never heartbeats would otherwise hold the replay until it expired.
- **`deliveredFirstTry` doesn't change** (ADR-0015 §6): it still means `attempts = 1`, so a call delivered on replay never counts as first try.

### 3. Which rule version runs

Every replay request says `against`:

| `against`  | The delivery runs                                                                                                                                                                            |
| ---------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `original` | as it was made: the revision it names, its stored `params`, and that revision's `retry`                                                                                                      |
| `current`  | the rule with the same id in the active revision: its map runs again on the event's stored payload, and the delivery takes the new `params`, the active revision, its `call` and its `retry` |

- **`original` is the default in the CLI.** The same input goes out under the same id, which is exactly what an idempotent app expects. It fits the common fixes: the target app was down, or its code was fixed.
- **`current` is for a fix in the rule,** such as a wrong map. It may also call another action, if the rule's `call` changed. The id still stays: a replay never trades the guarantee against duplicates for a cleaner input. An app that already ran the call returns its first result, so correcting what an earlier attempt already created is the app's business, not the hub's.
- **The API has no default.** Both clients send it, so neither can replay against the wrong version by leaving it out.

**When a delivery can't be replayed,** it is skipped, with a `ReplaySkip` code. Skipping one never stops the others:

| Code                | Against    | When                                                                                                 |
| ------------------- | ---------- | ---------------------------------------------------------------------------------------------------- |
| `no_input`          | `original` | its map failed at intake (`mapping_error`), so there is nothing to send. Replay it against `current` |
| `rule_not_active`   | `current`  | the active set has no rule with its id                                                               |
| `rule_not_matching` | `current`  | the active rule's `on` is another event                                                              |
| `map_failed`        | `current`  | the active rule's map fails on the payload. The skip carries the map's `problems`                    |
| `changed`           | either     | it moved after it was read, as when another replay took it first (§5)                                |

Nothing else is checked before sending. An input that no longer matches the action's contract, an app that has gone, or an action it no longer has, fails the replay's attempt with the outcome ADR-0009 gives it, and the person sees why in the timeline. Checking first would copy what `Calls` already decides.

`domain.Rerun(ctx, d, e, against, active ReplayRule, replay DeliveryReplay)` is pure: it returns the delivery as the replay starts it, or a skip. `ReplayRule` is the active revision with the rule of the delivery's id, or none; `replay` carries the replay's id and time. For `current` it calls `domain.Match` with the active rule.

### 4. What a replay selects

A request's `select` is a `ReplaySelection`. Its parts combine with AND, and a replay only ever takes `failed` deliveries:

| Part    | A failed delivery is taken when                                                                                   |
| ------- | ----------------------------------------------------------------------------------------------------------------- |
| `ids`   | 1 to 100 event or call ids: its event's id or its own call id is one of them                                      |
| `app`   | its event came from the app, or it calls the app: ADR-0015 §4's "involves the app", per delivery                  |
| `rule`  | it is for the rule                                                                                                |
| `q`     | as ADR-0015 §4's `q`: an id-shaped `q` is its event's id or its call id; any other `q` is part of `<app>.<event>` |
| `since` | its event was received at or after this time                                                                      |
| `until` | its event was received before this time                                                                           |

- **The Events page's filter, per delivery.** With the Failed chip on, the page can send its `app`, `rule` and `q` and replay exactly the failed calls it lists. Per delivery, filtering by `budget` doesn't replay a failed call to `crm` that sits in the same row as one to `budget`.
- **An empty selection takes every failed call.** The CLI asks for `--all` to send one (§10).
- **`domain.ReplaySelection.Takes(EventSummary, DeliverySummary)` is the one rule.** `core` reads candidates with the store's existing `ListEvents`, with `status=failed` and the selection's `app`, `rule` and `q`, page after page, and keeps the deliveries `Takes` accepts. Each id in `ids` is one read by id. No new store query, and so no SQL twin of the rule.
- **At most 1,000.** A selection that takes more is refused, plan and start alike, with `422 replay_too_large`, and narrowed by `app`, `rule`, `since` or `until`. Reading stops at 1,001. A thousand moves keep the `Update` short and the dispatcher's burst bounded, and the plan can list every call for review. Replaying the first 1,000 and leaving the rest was rejected (Options).

### 5. `core.Replays`

```go
func NewReplays(store Store, now func() time.Time, random io.Reader, feed *Feed,
	wake func(), changed func(domain.EventID)) *Replays

func (r *Replays) Plan(ctx context.Context, who domain.Principal, req domain.ReplayRequest) (domain.ReplayPlan, error)
func (r *Replays) Start(ctx context.Context, who domain.Principal, req domain.ReplayRequest) (domain.ReplayStarted, error)
func (r *Replays) Read(ctx context.Context, who domain.Principal, id domain.ReplayID) (domain.Replay, error)
```

Only the operator may use them (ADR-0007 §9). An app token gets `403`.

**`Plan`** is one `View`: the candidates (§4), then, for `current`, the active revision and the payload of each candidate's event. It decodes each rule it needs once and runs `Rerun` on every candidate outside the transaction. It writes nothing, and answers every taken delivery with what would run or why it is skipped.

**`Start`** does the same, then:

1. **Draws** the replay id (`rpl_` and a ULID, as audit ids are), the audit entry's id and the time, before the `Update`, which may be retried.
2. **In one `Update`:**
   - **For `current`,** it checks that the active revision is still the one it mapped against. If an apply landed in between, `Start` reads and maps again, up to 3 times, then answers `409 rules_changed`.
   - **It re-reads the rows** with `EventsByID`. The write lock holds until commit, so what it reads now can't move. A delivery whose `state` or `changes` differ from the first read becomes a `changed` skip.
   - **With nothing left** it returns `domain.ErrNothingToReplay`, so the transaction rolls back and nothing is written: `409 nothing_to_replay`.
   - **Otherwise** it adds the `replays` row with its `count`, moves each delivery with `ReplayDelivery`, and calls `appendAudit` with the `replay.started` entry (§6).
3. **After the commit,** it calls `wake` (the dispatcher's `Notify`), `changed` once per event (ADR-0015 §7), and publishes `audit` on the `Feed`.

**`Read`** answers a replay with its progress: how many of its deliveries are in each state, and up to 10 of those that failed again, newest change first, each with its reason and last attempt. A delivery replayed again since, or deleted with its event, counts as `untracked`. A delivery replayed while its rule is paused is stored `paused`, as every write that would make it pending ([ADR-0022 §6](0022-auto-pause-paused-queue-and-pinning.md#6-the-paused-queue-and-how-it-fits-the-offline-queue)), and counts as `pending` here: it is waiting. A delivery a pause failed (`expired`, `rule_removed`) is replayed like any other. No new topic: rows move through `activity`, and the CLI asks again (§10).

### 6. The audit entry

`replay.started`, written in `Start`'s `Update`, kind `replay`. It is the only replay action. How a replay turned out is traffic, not a change, and ADR-0019 §2 records only changes. `GET /api/v1/replays/{id}` answers the Audit artboard's "result" line.

| Field    | Holds                                                                     |
| -------- | ------------------------------------------------------------------------- |
| `actor`  | the principal: the operator in v0.1, with its token id                    |
| `apps`   | the apps the replayed deliveries call, after re-mapping for `current`     |
| `detail` | `{ "replay", "against", "select", "count", "skipped", "actions" }`, below |

```json
{
  "replay": "rpl_01KC2D4F6H8J0K2M4N6P8Q0R2S",
  "against": "original",
  "select": { "app": "budget" },
  "count": 3,
  "skipped": 0,
  "actions": { "budget.add_row": 3 }
}
```

- **`select` is the request as sent,** so the entry records what the person asked for. When they named calls or events, their ids are in it. A filter's matches aren't listed: up to 1,000 call ids would make one entry 40 KB, and `count` with `actions` already gives the artboard's "3 failed calls to budget.add_row".
- `domain.NewReplayAuditEntry` builds it, as ADR-0019 §2's other constructors do.

### 7. Expiry and retention count from the latest replay

- **Expiry** (ADR-0013 §5): a delivery fails as `expired` when it is still `pending` 72 hours after its event was received **or after its latest replay**, whichever is later. Otherwise a replay of a four-day-old event would expire on the dispatcher's next look.
- **Retention** (ADR-0010 §8): an event is kept 7 days after it was received **or after the latest replay of one of its deliveries**. Otherwise a call replayed on day 6 that fails again would vanish before anyone could read why.
- Both still walk `events_by_received`. Each candidate gets one more check, by primary key, on its replay's `at`.
- A replay can therefore extend an event's life by up to 7 days at a time. Replays are made by people, a few at a time, so that cost is accepted.

Apps learn this in the spec (§9): a hub may send an id again as long as it keeps the call.

### 8. Storage

`migrations/0014_replays.sql`, after `0012_rule_pauses_and_pins.sql` (ADR-0022) and `0013_ci_tokens.sql` (ADR-0021, `koopla test`):

```sql
CREATE TABLE replays (
  id        TEXT    PRIMARY KEY,           -- rpl_<ULID>
  at        INTEGER NOT NULL,              -- Unix ms
  actor     TEXT    NOT NULL CHECK (actor IN ('operator', 'app', 'hub')),
  token     TEXT,                          -- the token id; NULL for the hub
  against   TEXT    NOT NULL CHECK (against IN ('original', 'current')),
  selection TEXT    NOT NULL,              -- the ReplaySelection, as JSON
  count     INTEGER NOT NULL CHECK (count >= 1),
  CHECK ((actor = 'hub') = (token IS NULL))
) STRICT;

ALTER TABLE deliveries ADD COLUMN replay TEXT REFERENCES replays (id);  -- the latest replay
ALTER TABLE deliveries ADD COLUMN base INTEGER NOT NULL DEFAULT 0 CHECK (base >= 0 AND base <= attempts);
CREATE INDEX deliveries_by_replay ON deliveries (replay) WHERE replay IS NOT NULL;

-- ADR-0013's probe and ADR-0015's retrying set now count the run (§2).
DROP INDEX deliveries_first;
CREATE INDEX deliveries_first ON deliveries (app, due_at) WHERE state = 'pending' AND attempts = base;
DROP INDEX deliveries_retrying;
CREATE INDEX deliveries_retrying ON deliveries (event)
  WHERE (state = 'pending' AND attempts > base) OR (state = 'sending' AND attempts > base + 1);
```

- **Replays are kept,** like `rule_runs`. A row is about 200 bytes, and people make them. Deliveries reference them, and the audit entry names them.
- **The SQL that follows the run:** `dueQuery`'s probe (`f.attempts = f.base`), `ClaimDelivery`'s probe (`attempts = base` before the claim, in place of `:attempt = 1`), and the status expression of ADR-0015 §4. The store tests that hold `StatusOf` and the hold to their SQL gain cases with a `base`.
- **The port.** `WriteTx` gains `AddReplay(ctx, domain.ReplayRecord) error` and `ReplayDelivery(ctx, call domain.CallID, changes int, next domain.Delivery) (bool, error)`, which moves a delivery from `failed` at `changes` to `next` and sets `base = attempts` and `changes = changes + 1`. `ReadTx` gains `Replay(ctx, id)` and `ReplayProgress(ctx, id)`. Delivery reads return `replay`, joined with its row, and `base`. `ExpireDeliveries` and `DeleteEvents` keep their signatures and change their SQL (§7).

### 9. The API and `spec/`

| Method and path             | Who      | Takes           | Answers                                                    |
| --------------------------- | -------- | --------------- | ---------------------------------------------------------- |
| `POST /api/v1/replays/plan` | operator | `ReplayRequest` | `200 ReplayPlan`                                           |
| `POST /api/v1/replays`      | operator | `ReplayRequest` | `201 ReplayStarted`, with `Location: /api/v1/replays/{id}` |
| `GET /api/v1/replays/{id}`  | operator |                 | `200 Replay`                                               |

A plan and a start, as rules have (ADR-0010 §6). Starting never needs the plan, so the Events page's single-call Replay is one request.

```jsonc
// ReplayRequest
{ "select": { "app": "budget" }, "against": "original" }

// ReplayPlan: every failed delivery the selection takes, as a ReplayItem
{
  "at": "2026-12-07T10:58:00.120Z",
  "against": "original",
  "calls": [
    {
      "call": "call_…", "event": "evt_…", "receivedAt": "…",
      "rule": "invoice-to-budget",
      "app": "budget", "action": "add_row",        // what the replay calls
      "ruleSet": { "from": 8, "to": 8 },           // to differs only for current
      "reason": "not_retryable", "attempts": 1,
      "last": { "attempt": 1, "outcome": "output_invalid", … },  // AttemptSummary, or null
      "skip": null                                 // or { "code": "map_failed", "problems": [ … ] }
    }
  ],
  "missing": []                                    // ids that took no failed call
}

// Replay: GET /api/v1/replays/{id}, and inside ReplayStarted
{
  "id": "rpl_…", "at": "…", "actor": "operator", "token": "tok_…",
  "against": "original", "select": { "app": "budget" }, "count": 3,
  "progress": { "pending": 0, "sending": 0, "delivered": 0, "failed": 3, "untracked": 0 },
  "failures": [ { "call": "call_…", "event": "evt_…", "app": "budget", "action": "add_row",
                  "reason": "not_retryable", "last": { /* CallAttempt, without response */ } } ]
}

// ReplayStarted
{ "replay": { /* Replay */ }, "calls": [ /* ReplayItem, as in the plan */ ] }
```

- **A plan's item carries `last`, the delivery's `AttemptSummary`,** as `DeliverySummary` does. `reason` alone says "not_retryable" or "attempts_exhausted"; the plan's why, which a person reads before saying yes, comes from `last.outcome` ("3 calls · rule invoice-to-budget · schema mismatch"). The read the selection already makes returns it.
- **A failure's `last` is a `CallAttempt` without its `response`,** not an `AttemptSummary`: the CLI and the Audit page word it as the Events page does ("app error -32001 in 38 ms", "output breaks contract v3.1.0", "refused: app not found"), which needs its `errorCode`, `version` and `reason`. Up to 10 are read, so the cost is 10 reads by call id.
- **`DeliverySummary` gains `replay`:** `null`, or `{ "id", "at", "actor", "against", "base" }`. The page needs nothing else for "Replayed by you", "✓ replayed" and "attempt 2 of 5" after a replay (`attempts − base`). Rows grow only when replayed.
- **Problems:** `422 replay_invalid` with `problems`, for a body the schema refuses, as `rules_invalid` is for rules. `422 replay_too_large`. `409 nothing_to_replay`. `404 replay_not_found`. `409 rules_changed` is reused.
- **`spec/README.md`:**
  - **§7 "Retries"** gains: a person can replay a failed call. A replay sends the same `id`, its `meta.attempt` continues from the last attempt, and its attempts count again toward `retry.attempts`. A hub may send an `id` again for as long as it keeps the call: 7 days after its event or its latest replay. An app that de-duplicates on `id` **SHOULD** remember it at least that long.
  - **§8** gains the three routes, the bodies and the four codes.
- **`call.schema.json`:** `meta.attempt`'s description says it keeps growing after a replay. No rule changes, no fixture changes, so neither checker changes.
- `httpapi`'s golden tests check each new body against the schema, and the TypeScript types are generated again. All of it is additive except `DeliverySummary.replay`, which only our own dashboard reads.

### 10. `koopla replay`

```text
koopla replay [id…] [--app <app>] [--rule <rule>] [--since <when>] [--until <when>] [--all]
              [--against original|current] [--yes] [--no-wait] [--hub <url>] [--json]
```

- **Ids** are event or call ids, up to 100. `--since` and `--until` take a time (RFC 3339) or a duration back from now (`30m`, `2h`, `3d`).
- **Something must be named.** No id and no filter is `E-BAD-ARGUMENT`, whose try offers `--all`. So is `--all` with anything else, or an id that is neither `evt_…` nor `call_…`.
- **`--against`** is `original` by default (§3).

**The session** is ADR-0017 §5's:

1. Find the hub and the operator token (`src/operator.ts`).
2. `POST /api/v1/replays/plan`, and show it: the calls by target action, and each skip with the way forward (for `no_input`, "replay against the current rule: `--against current`").
3. With nothing to replay, say so and exit 0, as `rules apply` does on "No changes".
4. `ui.confirm`, default No, answered by `--yes`. No TTY and no `--yes` is `E-NEEDS-ANSWER`.
5. `POST /api/v1/replays`. The hub selects again, so the result lists what it replayed, which can differ from the plan. A `409 nothing_to_replay` here means someone else got there first, and also exits 0.
6. **Wait**, unless `--no-wait`: `GET /api/v1/replays/{id}` every 500 ms until nothing is `pending` or `sending`, or for 30 seconds. Then the result: delivered, failed again (with each failure's reason and outcome), still running. Waiting on the client means a held app never ties up a request on the hub.
7. The audit line, as `rules apply` has.

```text
cli/src/
├── hub/                 + replayPlan(), startReplay(), replay(id), and their problems
└── commands/replay/
    ├── index.ts         defineCommand ["replay"]
    ├── select.ts        arguments and flags → ReplayRequest, with durations. Pure
    ├── wait.ts          asks for the replay until it settles or the wait ends
    ├── copy.ts          what it says (the Designer's spec)
    └── errors.ts
```

| Code                 | Exit | When                                                                                    |
| -------------------- | ---- | --------------------------------------------------------------------------------------- |
| `E-REPLAY-TOO-LARGE` | 1    | `replay_too_large`. The try names `--app`, `--rule`, `--since` and `--until`            |
| `E-REPLAY-FAILED`    | 1    | Through `failed()`: one or more replayed calls failed again, each listed                |
| `W-REPLAY-RUNNING`   | n/a  | The wait ended with calls still pending or sending, such as one held for an offline app |

Reused: `E-BAD-ARGUMENT`, `E-NEEDS-ANSWER`, `E-RULES-CHANGED`, `E-OPERATOR-TOKEN-MISSING`, `E-OPERATOR-TOKEN-INVALID`, `E-HUB-UNREACHABLE` (exit 3), `E-NOT-A-HUB`, `E-HUB-ERROR` and `W-PLAIN-HTTP`. `--json` gives `{ hub, against, select, replay, replayed, calls, progress, failures, warnings, next }` in snake_case, `replay` being `null` when nothing was replayed.

Timeouts are 30 s for the plan and the start, and 10 s for each read, as in ADR-0017 §2. A start that times out may have replayed. Running the command again is safe: the deliveries it replayed are no longer `failed`.

### 11. The dashboard

What the API gives the pages:

- **Events detail:** "Replay now" shows when any delivery is `failed`, and sends `{ "ids": [<event id>] }`. It replays all of the event's failed deliveries.
- **Overview's Event stream:** a line is a delivery, so its Replay sends `{ "ids": [<call id>] }`.
- **Batch:** with the Failed chip on, the page can plan and start a replay of its `app`, `rule` and `q`.
- **Rows** update through `activity`, and `changes` grows with every replay, so nothing else is needed for "Replaying…", "Replayed by you" and "✓ replayed".
- **Audit:** `pages/audit/describe.ts` gains `replay.started`. Its "result" line reads `["replays", id]`, fetched when Details opens.
- `api/queries.ts` gains `replayPlan`, `startReplay` and `replay(id)`. No new topic.

**Before the build, the Designer's specs settle** (`design/specs/dashboard-events.md`, `design/specs/dashboard-audit.md` and a new `design/specs/cli-replay.md`):

- how `against` is offered, and whether only when the rule changed since the call ran (`ruleSet` behind the active revision)
- the batch control on the Events page, its confirmation, and `replay_too_large`
- the timeline's replay steps, skips and `nothing_to_replay` on the page
- "by you" while the operator is the only person (ADR-0019 §11 shows "Operator")
- `koopla replay`'s plan, confirmation, wait, result and errors, and where it sits in `koopla --help`, whose artboard doesn't list it
- the `replay.started` sentence and its Details

### 12. Tests

Tests come first.

| Where               | Tests                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `domain`            | `Rerun` for each `FailReason` and each `against`, with every skip. `Takes` on every row of §4, including two deliveries in one row. `NextState`, `Backoff`, `StatusOf` and the hold with a `base`: a replayed delivery gets `retry.attempts` new attempts and waits 30 s after its first. The audit constructor's `apps` and `detail`                                                                                                                                          |
| `store/sqlite`      | Migrating a database made by `0011`. `ReplayDelivery` only from `failed` at the expected `changes`, and it sets `base`. The probe and the hold with a `base`, in `DueDeliveries` and `ClaimDelivery`, and their plans still use the indexes. The status expression agrees with `StatusOf` on the new cases. Expiry and retention from the replay's time. `ReplayProgress`, `untracked` included                                                                                |
| `core`              | On SQLite with a fake clock and `Caller`. `Plan` writes nothing. `Start` writes one replay and one audit entry, or nothing at all when every match is skipped. Two concurrent starts of one call: one replays, one gets `nothing_to_replay` (`-race`). An apply between the read and the `Update` re-maps. 1,001 matches are refused. An app token gets `403`. A replayed delivery to an unreachable app goes out as its probe                                                 |
| `transport/jsonrpc` | **End to end**, as ADR-0013 §10: an `httptest` app whose action isn't idempotent records an invoice per call id, then sleeps past the timeout, so the delivery fails `not_retryable`. A replay sends the same id with `meta.attempt` 2, the app answers its stored invoice, and it holds one invoice. A replay `against: "current"` after an apply that changed the map sends the new input under the same id. A second replay is `nothing_to_replay`                          |
| `transport/httpapi` | Goldens for the three routes and every problem, each body checked against the schema. `DeliverySummary.replay` in the events goldens                                                                                                                                                                                                                                                                                                                                           |
| `cli`               | `pretty`, `no-color` and `json` snapshots of the Designer's session: a plan with skips, nothing to replay, a "no", `--yes` without a TTY, the wait ending delivered, failed again and still running, `--no-wait`, each §10 code. `select.ts` on every flag and duration                                                                                                                                                                                                        |
| `dashboard`         | The states in the Designer's specs, and the requests each Replay sends                                                                                                                                                                                                                                                                                                                                                                                                         |
| `e2e`               | **The done-when**, as a quickstart step after step 7: apply `invoice-on-order` with `retry.attempts: 1`, stop the invoicer, place an order, and wait for the delivery to fail as `attempts_exhausted`. Start the invoicer again, then `koopla replay <event id> --yes --json`: the call is delivered with the same call id, and the invoicer lists exactly one invoice for the order. A second `koopla replay` says there is nothing to replay, and the invoicer still has one |

The e2e step needs `retry.attempts: 1` because, with the example's 5, a stopped app's call is held until the app comes back and never fails (ADR-0013 §5). The rule is written to the step's own folder, so `examples/rules/` doesn't change. The invoicer forgets its invoices when it stops, so the Go end-to-end test is the one that proves an action that already ran isn't run twice.

### 13. Delivery

One PR, with this ADR as its first commit. The rest on the same branch, in this order:

1. the Designer's specs (§11)
2. `spec/`: the bodies, README §7 and §8, `meta.attempt`
3. hub: `domain`, the migration and the store, `core.Replays`, the routes, `cmd` wiring
4. the CLI
5. the dashboard, with screenshots beside the artboards
6. the e2e step
7. docs: `hub/AGENTS.md`, `cli/AGENTS.md` and `dashboard/AGENTS.md`. This commit already adds the pointers in ADR-0013 §9, ADR-0015 §2 and ADR-0019 §2.

The Designer reviews the dashboard and the CLI output against the specs before QA merges.

## Options considered

**The run**

- **A new call id for each replay.** The delivery would start clean, but an app couldn't recognise it, so replaying a call whose action already ran (`output_invalid`, a `timeout`, `outcome_unknown`) would make a second invoice. Rejected: the issue's guarantee is no duplicates.
- **A new id only for `current`, whose input may differ.** Same problem whenever the earlier attempt ran. Rejected (§3).
- **Attempt numbers start again at 1.** `(id, 1)` would go out twice: the SDK answers `409 call_replayed`, and spec §7 forbids it. Rejected.
- **Keep the old budget.** A delivery that failed as `attempts_exhausted` would fail again at once. Rejected for a fresh run.
- **Keep counting the hold and the probe from `attempts`.** A replay to an app the hub last saw as unreachable would be held until the app made contact, and an app that never heartbeats would hold it until expiry. Rejected for the run (§2).
- **A row per replay.** It would keep each run's history in `deliveries`, but the key `(event, rule)` and every read assume one row per match. The audit log and the call log already keep the history. Rejected.

**The rule version**

- **`current` by default.** It changes what the app receives under an id it may already have seen. Rejected for `original` in the CLI and no default in the API.
- **Choosing per call within one request.** No design asks for it, and two requests do it. Rejected.
- **Checking each input against today's contract before replaying.** It copies `Calls`, and the failed attempt shows the same thing. Deferred; a plan can add a warning later without breaking anything.

**Selecting**

- **Clients send call ids only.** The CLI and the page would page through the feed, and "replay every failed call to budget" would race with new failures between pages. Rejected for a selection on the hub, with ids as one of its parts.
- **A new store query for failed deliveries.** It would make a SQL twin of `Takes`. Rejected for `ListEvents` with `status=failed`, which already reads through the failed-deliveries index.
- **Replay the first 1,000 and report the rest.** Running it again would take first the calls that had just failed again, so a person could loop over the same broken ones. Rejected for refusing above 1,000.
- **No limit.** One `Update` of 50,000 moves would hold the write lock, and the dispatcher would face them at once. Rejected.

**Recording**

- **The audit entry as the replay's record**, with deliveries pointing at it. It saves a table, but a domain read would decode audit details, and the log would become a foreign-key target. Rejected for a small `replays` table that the entry names.
- **A `replay.finished` entry from the hub.** Outcomes are traffic, which ADR-0019 keeps out of the log. Rejected for `GET /api/v1/replays/{id}`.
- **Every call id in the entry.** Up to 40 KB per entry. Rejected for the selection as sent, `count` and `actions`.

**Waiting**

- **`POST /api/v1/replays` waits for the outcome.** A call held for an offline app could keep the request open for hours. Rejected for the client asking again.
- **The CLI reads the live stream.** A second connection type in the CLI, for at most 30 seconds of waiting. Rejected for asking every 500 ms.
- **`dryRun` on the start instead of a plan route.** Rules already use plan and apply. Rejected for the same shape.

**Keeping**

- **Expiry and retention from the event alone.** A replayed old event would expire at once or vanish right after it failed again. Rejected (§7).

## Consequences

- **A failed call can run again,** with the same id, continuing attempt numbers and a fresh budget, against the revision that made it or the active one. An app that de-duplicates on the call id never runs an action twice because of a replay.
- **"Attempts" now means "in this run"** wherever ADR-0013 and ADR-0015 decide from it. Before any replay, `base` is 0 and nothing changes. ADR-0013 §9, ADR-0015 §2 and ADR-0019 §2 point here.
- **A delivery's `meta.attempt` can pass `retry.attempts`** after a replay, so ADR-0013 §6's "1 to `retry.attempts`" holds per run. The schema never bounded it.
- **The hub gains** `core.Replays`, three routes, the `replays` table, two `deliveries` columns and two rebuilt indexes. A replay costs one `Update` with up to 1,000 small writes and one audit entry.
- **Retention can run longer** for events whose calls are replayed: 7 days from the latest replay.
- **`replay.started`** joins ADR-0019 §2's actions. Its `detail` holds the selection as sent.
- **The CLI gains `koopla replay`.**
- **Accepted risks:**
  - `against: "current"` can send another input, or call another action, under an id the app has seen. An app that keys results by id alone returns the earlier result.
  - The plan and the start select separately, so a start can take calls that failed after the plan. The result lists them.
  - Replays are kept for good. They are small and made by people.

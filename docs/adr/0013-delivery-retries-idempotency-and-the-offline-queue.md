# ADR-0013: Delivery: the state machine, retries and backoff, idempotency keys and the offline queue

- **Status:** Accepted
- **Date:** 2026-12-06
- **Issue:** BORG-397

## Context

BORG-397 makes deliveries survive failures and restarts. The hub:

- retries failed calls with exponential backoff, with the number of attempts set per rule (5 by default)
- gives each delivery an idempotency key, so a retry never runs an action twice
- queues calls for offline apps, delivers them on reconnect, and dead-letters a delivery after its last attempt

It is done when:

- restarting the hub loses no queued calls
- a call to an offline app is delivered once the app comes back
- a hub-side failure (a store error, an undecodable rule) backs off too: the delivery stays pending, but the dispatcher no longer re-queues it at once in a tight loop. BORG-396's QA found that loop.

Earlier ADRs left these parts to this one:

- **[ADR-0009 §2](0009-hub-calls-to-apps.md#2-the-call-use-case)**: a retry is `Calls.Call` with the call's `ID` and the next `Attempt`, and `(ID, Attempt)` is unique in the log. Outcomes marked "maybe" may have run the action. BORG-397 decides what to retry.
- **[ADR-0010 §7 and §11](0010-events-and-rules.md#11-what-later-issues-add)**: BORG-397 replaces `domain.NextState`, adds the delivery's states and columns, makes `PendingDeliveries` return only what is due, holds deliveries for offline apps, and decides which attempt number a send gets after a crash. The rule's `retry` is already stored.
- **[ADR-0005 §2](0005-hub-core-storage-and-registry-api.md#2-domain-model)**: presence. An app is online for 90 seconds after any contact: a publish, a heartbeat, an event or an answered call. SDKs send a heartbeat every 30 seconds.
- **The spec.** §3 says an app SHOULD set `idempotent: true` "so the hub can retry safely". §7 says the `id` stays the same on every attempt, `meta.attempt` grows by one on each retry, the hub MUST NOT retry -32700, -32600, -32601 or -32602, and a status other than `200` means the app didn't take the call. §9 says `retry.attempts` is 1 to 10, 5 by default, and counts the first attempt.
- **The JS SDK** ([ADR-0011 in PR #20](https://github.com/koopla-dev/koopla/pull/20)) passes `call.id` to handlers as the idempotency key (`refunds.create(input, { idempotencyKey: call.id })`). It answers `409 call_replayed` to an `(id, attempt)` it has already run. On serverless hosts its heartbeat stops while the function sleeps.

The designs this has to serve:

- **Events** (`Events.dc.html`, BORG-405): the filters "Delivered", "Retrying" and "Failed", a row status of "↻ retrying 2/5" or "✕ failed", the header's "delivered first try", and a failed call that reads "output breaks contract v3.1.0 · attempt 1 of 5".
- **Rules** (`Rules.dc.html`, P2): "retry 5×, backoff", "target offline, retrying 2/5", and the Test run's "Old CRM is offline. A real run would be queued and retried."
- **Apps** (`AppsTable.dc.html`): "↻ queued" as the last call to an offline app.
- **Audit** (`Audit.dc.html`, P2): "lost contact with Old CRM and queued 14 calls for retry".
- **Settings** (`SettingsNotifications.dc.html`, Later): a hub-wide "Default retries" of 3, 5 or 10 with exponential backoff.

This ADR does not decide:

- the Events API, its `activity` messages or how each state is worded on the page (BORG-405). §9 says what it can read.
- replaying a failed delivery (BORG-410). §9 names the seam.
- pausing rules, or holding calls while a contract breaks (BORG-408)
- the hub-wide default for `retry.attempts` (Settings, Later)
- presence and delivery over WebSocket (P4). A connection makes both simpler, and §5 still holds.
- any order between deliveries. README §9 already promises none.

## Decision

### 1. What changes, by package

```text
spec/
├── README.md           §3 idempotent, §7 the id as idempotency key and a new "Retries", §9 retry (§8)
└── call.schema.json    the descriptions of id and meta.attempt; no rule changes (§6)

hub/internal/
├── domain/             + the delivery states, FailReason, RetryPolicy, Backoff, NextState (§2, §3, §4);
│                         App.UnreachedAt (§5); Action.Idempotent; 128-bit call ids (§6)
├── core/               Dispatcher: claim, due, held, probe, orphans, hub backoff, expiry, drain (§5, §7);
│                         Calls marks an app unreached (§5); Registry wakes the dispatcher (§5)
├── store/sqlite/       + migrations/0006_delivery_retries.sql (§9)
└── cmd/koopla-hub/     the drain on shutdown and the Registry's wake (§7)
```

No new package, endpoint or dependency. The dispatcher stays the only thing that sends a rule's calls, and it still sends every attempt through `Calls.Call` (ADR-0009 §5).

### 2. The delivery state machine

A delivery is in one of four stored states. [ADR-0022 §6](0022-auto-pause-paused-queue-and-pinning.md#6-the-paused-queue-and-how-it-fits-the-offline-queue) adds a fifth, `paused`, for a paused rule's deliveries, and the failure reason `rule_removed`.

| State       | Means                                                                                                                     |
| ----------- | ------------------------------------------------------------------------------------------------------------------------- |
| `pending`   | Waiting for its next attempt, due at `due_at`. `attempts` says how many have started: 0 before the first                  |
| `sending`   | An attempt is claimed and in flight. `attempts` is its number                                                             |
| `delivered` | An attempt ended `ok`. Final                                                                                              |
| `failed`    | The dead letter: the hub will send nothing more unless someone replays it (BORG-410). `reason` says why. Final until then |

```mermaid
stateDiagram-v2
  [*] --> pending: event matched, map ok
  [*] --> failed: map failed (mapping_error)
  pending --> sending: due, not held, claimed
  sending --> delivered: ok
  sending --> pending: retryable, attempts left (due after backoff)
  sending --> failed: not retryable, attempts used up, or outcome unknown
  pending --> failed: 72 h after the event (expired)
  delivered --> [*]
  failed --> [*]
```

**The names the issue used** map to these:

| Issue           | Here                                                                                  |
| --------------- | ------------------------------------------------------------------------------------- |
| pending         | `pending` with `attempts` 0                                                           |
| in flight       | `sending`                                                                             |
| retrying        | `pending` with `attempts` of 1 or more. Not stored: the dispatcher treats it the same |
| delivered       | `delivered`                                                                           |
| dead-lettered   | `failed`. The dead-letter queue is every `failed` delivery                            |
| queued, offline | `pending` while its app is unreachable (§5). Derived, never stored                    |

- **`failed`, not `dead`,** because the Events page filters by "Failed" and shows "✕ failed". The page needs no mapping.
- **`FailReason`** is a closed list:

  | Reason               | The delivery failed because                                                                        |
  | -------------------- | -------------------------------------------------------------------------------------------------- |
  | `mapping_error`      | the rule's map failed at intake, so no call was made (ADR-0010 §7)                                 |
  | `not_retryable`      | the last attempt's outcome is never retried (§3). Its call record says which                       |
  | `attempts_exhausted` | the last allowed attempt failed in a way that is retried                                           |
  | `outcome_unknown`    | the hub has no record of the last attempt, and the action isn't idempotent (§7, "Claim and crash") |
  | `expired`            | it was still pending 72 hours after its event arrived (§5, "Expiry")                               |

- **The state moves only forward,** except `sending → pending` for a retry, or to undo a claim when nothing was sent (§7). Every move is one `Update` that names the state and attempt it expects, so two writers can't both move it (§7).
- **`domain.Delivery`** gains `App` (the called app, from the rule), `Attempts`, `DueAt` and `Reason`.

### 3. What is retried

`domain.NextState` decides from the claimed attempt's call record. The rule's `retry.attempts` and the action's `idempotent` flag are its `RetryPolicy`:

| Outcome (ADR-0009 §2)                         | Did the action run?    | Retried                            | Marks the app unreached (§5) |
| --------------------------------------------- | ---------------------- | ---------------------------------- | ---------------------------- |
| `ok`                                          | yes                    | no: `delivered`                    | no                           |
| `app_error`, -32700, -32600, -32601 or -32602 | no                     | **never** (spec §7)                | no                           |
| `app_error`, any other code                   | the app says it failed | yes                                | no                           |
| `output_invalid`                              | yes                    | no: a contract failure             | no                           |
| `input_invalid`, `refused` (every reason)     | no, it was never sent  | no: the same input fails again     | no                           |
| `unreachable`, the connection failed          | no                     | yes                                | yes                          |
| `unreachable`, a status other than `200`      | no: spec §7 says so    | yes                                | yes                          |
| `timeout`                                     | maybe                  | only when the action is idempotent | yes                          |
| `bad_response`                                | maybe                  | only when the action is idempotent | no                           |
| `interrupted`                                 | maybe                  | only when the action is idempotent | no                           |
| no record of the attempt (§7)                 | maybe                  | only when the action is idempotent | no                           |

Then:

- **Not retried:** the delivery is `failed` with `not_retryable`, or `outcome_unknown` when there is no record.
- **Retried, attempts left** (`attempts < retry.attempts`): `pending`, due after the backoff (§4).
- **Retried, no attempts left:** `failed` with `attempts_exhausted`.

The reasons behind the table:

- **`idempotent` decides whether "maybe" is retried.** Spec §3 defines the flag as what makes retries safe. An app makes any action idempotent by de-duplicating on the call's `id` (§6). An action that isn't idempotent gets at most one attempt that might have run. A delivery that stops there is a dead letter that a person can replay, not a silent second invoice.
- **An answered error is retried, whatever the flag.** The app answered, so it knows the action failed, and the `id` tells it the retry is the same call. Only the four codes spec §7 forbids are final, so an app whose input is wrong answers -32602 and isn't called again. A "don't retry" signal for the app's own codes can be added to spec §7 later without breaking anything.
- **A status other than `200` is retried, whatever the flag,** because spec §7 says the app didn't take the call. That covers a PaaS edge's `502` or `503` while an app is down, and the SDK's `503 not_connected`. An app behind a proxy that can time out after forwarding the request should be idempotent.
- **A contract failure is never retried.** The action ran, and the same version gives the same shape again. P2 doesn't pause on it: the hub pauses on what a manifest declares, not on a failed call ([ADR-0022 §6](0022-auto-pause-paused-queue-and-pinning.md#6-the-paused-queue-and-how-it-fits-the-offline-queue)).
- **`idempotent` is read from the manifest the attempt runs against.** The dispatcher reads the app's current manifest in the same `View` that reads the rule. The store already decodes it, `Action.Idempotent` included (ADR-0009 §3 left it for this issue), so no contract is compiled. A publish between that read and the attempt can change the flag; the next attempt reads it again.

### 4. Backoff, and where attempts are set

**The delay** before the next attempt, after attempt `n` failed:

```text
delay(n) = min(30 s × 2^(n−1), 1 h) × (1 − 0.2 × r)      r uniform in [0, 1)
```

| After attempt | 1    | 2     | 3     | 4     | 5     | 6      | 7      | 8   | 9   |
| ------------- | ---- | ----- | ----- | ----- | ----- | ------ | ------ | --- | --- |
| Waits at most | 30 s | 1 min | 2 min | 4 min | 8 min | 16 min | 32 min | 1 h | 1 h |

- **With the default 5 attempts,** the last one starts at most about 7.5 minutes after the first failed. With 10, about 3 hours. Time spent held for an offline app (§5) comes on top, and has no limit but the expiry.
- **The delay counts from when the attempt ended,** so an action that takes its whole timeout isn't retried early.
- **Jitter only shortens,** by up to 20%. A full reconnect's worth of retries doesn't arrive in one burst, and the table above stays a true upper bound for the docs.
- **`domain.Backoff(n int, r float64) time.Duration`** is pure. `core` draws `r` from the `random` reader it already takes, so tests are exact.

**Where attempts are set:**

- **Per rule,** with `retry.attempts` (1 to 10, 5 by default), as `rule.schema.json` already says. It counts the first attempt, so `attempts: 1` means no retries: a call that can't reach its app fails at once, even if the app comes back.
- **The delivery's revision decides.** The dispatcher reads `retry` from the rule revision the delivery names (ADR-0010 §7). A revision never changes, so an apply never changes the budget of a delivery that already exists, just as it never changes its input.
- **`retry.backoff: exponential`** selects this formula. It is the only value. The 30 seconds and the hour are hub constants, not rule fields. A rule can gain them later without breaking anything, and so can the hub-wide default in Settings, which would only replace the 5.

### 5. Offline: detecting it, holding calls and the reconnect

**Unreachable, not "offline by presence".** The dispatcher treats an app as **unreachable** when the hub's last attempt to it didn't reach it, and the hub hasn't heard from the app since that attempt started.

- **"Didn't reach"** means an `unreachable` or `timeout` outcome (§3's last column).
- **"Heard from"** is any contact that already counts for presence (ADR-0005 §2): a heartbeat, a manifest publish, an event, or an answered call.
- **It is stored on the app.** `App` gains `UnreachedAt`, the start of the last attempt that didn't reach it. `(App).Unreachable()` is true when `UnreachedAt` is after `LastSeen`. `Calls` sets it in the same `Update` that records the attempt (ADR-0009 §2, step 7), next to marking the app seen. The `Update` reads the app again, so it only moves `UnreachedAt` forward.
- **Contact during the attempt counts.** `UnreachedAt` is the attempt's start, so a heartbeat that arrives while the hub waits for a timeout keeps the app reachable.

Presence (online for 90 seconds after contact) stays what the dashboard shows. It doesn't gate sending, for two reasons:

- **Some apps never heartbeat.** A serverless app's heartbeat stops while its function sleeps, and an app without the SDK may never send one. Gating on presence would hold every call to them for good, though they answer calls fine.
- **A dead app stays online for up to 90 seconds.** The dispatcher would spend attempts on it the whole time.

**What the dispatcher does with an unreachable app:**

1. **Retries wait.** A pending delivery with `attempts` of 1 or more is **held** while its app is unreachable. It isn't due, whatever its `due_at`. Holding spends no attempts, and has no limit but the expiry below. This is the offline queue.
2. **First attempts go one at a time.** A delivery with `attempts` 0 still goes out, but the dispatcher keeps at most one attempt in flight to an unreachable app. These are its probes:
   - an app that doesn't heartbeat comes back as soon as one of them is answered
   - a dead app ties up one worker at most, not all eight, even when each attempt waits for its whole timeout
   - each delivery spends at most its first attempt discovering an outage
3. **Reconnect releases them.** The first contact after `UnreachedAt` makes the app reachable. Its held deliveries are due at once, or when their backoff ends if that is later, and go out oldest due first.

**How a reconnect wakes the dispatcher:**

- `core.NewRegistry` takes a `wake func()`, as `NewEvents` already does. `Heartbeat` and `Publish` call it after their commit when the app was unreachable before it. `cmd` passes the dispatcher's `Notify`.
- An event wakes it when it has a pending delivery (ADR-0010 §2), and also when it makes its unreachable app reachable. An answered call ends a send, which wakes it too.
- The 5-second tick catches anything else, such as an app that pairs again.

**An app that never contacts the hub** except by answering calls, and gets no new deliveries, keeps its held retries until the expiry. Spec §7 gains a SHOULD for heartbeats (§8), and the SDK already sends them.

**Expiry.** A delivery still `pending` 72 hours after its event was received fails with `expired`.

- It bounds the queue for an app that never comes back. Without it, retention would keep that app's events for good (ADR-0010 §8).
- 72 hours covers a weekend, with four of the seven retention days left to see and replay the dead letter.
- The dispatcher expires up to 100 deliveries in one `Update`, at most once every 5 seconds of the hub's clock.
- `sending` deliveries never expire. They finish first.

> [ADR-0031](0031-websocket-transport-sessions-offline-hold-and-sdk.md) §4: a `websocket` app with no session open gets a session hold: no first attempt, no retry and no probe, until a session opens. Holding spends no attempts, and a held call goes out as attempt 1.

### 6. The idempotency key

**The key is the call's `id`.** Nothing new travels on the wire.

- **It is generated at intake.** `Events.Publish` draws one call id per matched rule, before its transaction, and stores it as the delivery's `call` (ADR-0010 §2). It never changes: every attempt of the delivery sends it.
- **It is on the wire twice,** as the JSON-RPC `id` and as the `webhook-id` header (ADR-0009 §8). Standard Webhooks already tells receivers to use `webhook-id` as the idempotency key, so libraries that de-duplicate on it work as they are.
- **Apps use it as the key for their own side effects.** The SDK hands it to handlers as `call.id`.
- **New call ids carry 128 random bits:** `call_` and 32 lowercase hex characters, with `domain.CallIDBytes = 16`. Today's 64 bits give about a 3% chance of one collision in a billion calls. An app that stores keys for a long time would then skip a real call as a duplicate. Ids already stored keep their 16 characters. `domain.IDBytes` stays 8 for the other ids.
- **Every attempt has its own number,** and the hub never sends the same `(id, attempt)` twice (§7). The SDK's replay check on `(id, attempt)` then only ever catches real replays, and a retry is never mistaken for one.

**Checked against `spec/`:**

| Spec                                      | Says                                                                  | This design                                                           |
| ----------------------------------------- | --------------------------------------------------------------------- | --------------------------------------------------------------------- |
| `call.schema.json` `$defs/id`             | a string of 1 to 128 characters                                       | 37 characters. The schema doesn't change                              |
| `call.schema.json` `meta.attempt`         | an integer of at least 1                                              | 1 to `retry.attempts`, at most 10                                     |
| README §7                                 | `id` stays the same on every attempt, so an app can recognise a retry | unchanged, and now named as the idempotency key                       |
| README §7, Authentication                 | `webhook-id` is the call's `id`                                       | unchanged                                                             |
| README §7, Authentication                 | an app SHOULD treat an `id` and `meta.attempt` it has run as a replay | holds, since no `(id, attempt)` is sent twice                         |
| README §3                                 | `idempotent: true` lets the hub retry safely                          | the flag decides whether an attempt that may have run is retried (§3) |
| `fixtures/calls/`, `fixtures/signatures/` | `call_8f2k1`                                                          | unchanged: an example, and any id up to 128 characters is valid       |

- **It is checked on every send,** too: the JSON-RPC adapter runs `validate.Call` on each request before it goes out (ADR-0009 §4).
- **Only descriptions change in `call.schema.json`.** `$defs/id` becomes "Identifies one call, and is its idempotency key. It stays the same on every attempt." `meta.attempt` gains "The hub never sends the same id and attempt twice." The TypeScript types are generated again.

### 7. The dispatcher

`core.Dispatcher` keeps ADR-0010 §7's shape: the queue is the table, 8 workers, `Notify`, and a 5-second tick. What changes:

```go
func NewDispatcher(store Store, calls *Calls, now func() time.Time, random io.Reader, log *slog.Logger, workers int) *Dispatcher

// Run sends due deliveries until ctx ends. Then it stops claiming, waits up
// to drain for the attempts in flight, and cancels the rest, which end as
// interrupted.
func (d *Dispatcher) Run(ctx context.Context, drain time.Duration)
```

**Each look (`fill`)** reads, in one `View`:

- **due deliveries:** `pending`, `due_at` reached, and not held (§5), earliest `due_at` first, then oldest event. For an unreachable app the store returns only its probe: its first attempt due earliest, and none while one of its deliveries is `sending` (§9). Second attempts to an unreachable app never reach the dispatcher.
- **orphans:** `sending` deliveries this process isn't sending (below)

It then fills the free workers, orphans first. It skips deliveries a worker already has and deliveries in hub backoff (below). **It reads past what it skips:** it asks for as many rows as it has workers plus deliveries in hub backoff, so a skipped delivery never hides a sendable one behind it.

**Claim and crash.** Each attempt is claimed before it is sent:

1. **Claim.** One `Update` moves the delivery from `pending` with `attempts = n − 1` to `sending` with `attempts = n`. The claim also checks the hold and the one probe of §5 again: while the app is unreachable it claims only a first attempt, and only when none of the app's deliveries is `sending`. `fill`'s read can be older than another worker's claim, and a newer event can become the earliest first attempt, so the read alone would let two probes out at once. If no row matches, something else moved it, such as the expiry, or the hold applies, and the worker stops. The next look reads the delivery again.
2. **Send** through `Calls.Call` with `Meta.Attempt = n`. Its own `Update` records the attempt and marks the app seen or unreached.
3. **Next state.** One `Update` moves the delivery from `sending` at `n` to what `NextState` says.

Claiming first gives these guarantees:

- **An attempt number is never sent twice.** If the hub stops between steps 1 and 3, the number is spent, and the next attempt is `n + 1`.
- **An orphan is a `sending` delivery that no worker in this process is sending.** One hub process owns its database, so every orphan comes from a crash, a stop that didn't drain, or a store failure after the claim. `fill` resolves orphans the same way at startup and later, with no recovery step of its own:
  - **When the log has a record for attempt `n`,** the hub stopped after step 2. `NextState` runs on that record, as it would have.
  - **When there is none,** the outcome is unknown: the app may have run the action. The delivery is retried if the action is idempotent, and otherwise fails with `outcome_unknown`. The log has no row for attempt `n`, and the Events page shows the gap.
- **Restarting the hub loses nothing.** `pending` deliveries are rows, and `sending` ones are resolved. This is the first "done when".

**Hub-side failures** (the third "done when"):

- A hub error before the claim leaves the delivery as it was and puts it in **hub backoff**. That includes a store read that fails, a rule that won't decode, or a claim `Update` that fails.
- **An error from `Calls.Call` says whether anything was sent.** `Call` wraps the errors it returns before the request goes out, including a failed `Update` for a `refused` or `input_invalid` record, in `domain.ErrNotSent`. The dispatcher then undoes the claim (`sending` at `n` back to `pending` at `n − 1`) and backs off: no attempt is spent, because the app saw nothing.
- Any other error after the claim leaves an orphan, and resolving it waits for the backoff. So does an undo that fails.
- **Hub backoff** is `min(1 s × 2^(k−1), 5 min)`, where `k` counts that delivery's hub failures in a row. It is kept in memory, keyed by call id, and cleared when a worker ends without a hub error, or when the delivery expires.
- It spends no attempts. The app did nothing wrong.
- It is in memory because the store may be what is failing, so a write to it could fail too. A restart forgets it, and the next look tries again.
- It is per delivery, not dispatcher-wide, so one undecodable rule doesn't stall every other delivery.
- Each hub failure logs one `Error` line with the event, rule, call and the backoff, never a body.
- A failed `View` in `fill` itself starts no sends, so it can't spin. The next look is on the tick or a `Notify`.

**Shutdown drains.**

- When `ctx` ends, `Run` stops claiming. Attempts in flight get up to `drain` to finish: `cmd` passes its `shutdownTimeout`, 10 seconds, the default action timeout.
- Then their context is cancelled, and they end as `interrupted`, recorded as ADR-0009 §2 says. Each delivery's next state is written with `context.WithoutCancel`, as today.
- BORG-396 cancelled at once, so a stop interrupted every call in flight. A non-idempotent one would now fail. Draining means only calls slower than 10 seconds are cut.

### 8. What goes into `spec/README.md`

Spec 0.1 is a draft, so it changes in place (ADR-0003 §2). The implementation PR's first commit holds these.

- **§3, `idempotent`:** "calling it twice with the same `id` and input has the same effect as calling it once". An action becomes idempotent by nature or by de-duplicating on the call's `id`. The hub retries a call that may have run only when its action is idempotent.
- **§7, the `id` bullet:** it is the call's idempotency key, opaque to apps, at most 128 characters, never reused for another call.
- **§7, a new "Retries" subsection,** in spec terms. It covers:
  - which answers are retried: no answer or a status other than `200`; any error but the four codes; never a result that breaks the output schema; a timeout or a response that isn't JSON-RPC only for idempotent actions
  - that `meta.attempt` grows by one on each attempt, and no `id` and `attempt` pair is sent twice
  - that after a call doesn't reach an app, the hub waits to retry until it hears from the app again: a heartbeat, a manifest, an event or an answer
  - "An app that takes calls SHOULD send `POST /api/v1/apps/{app}/heartbeat` every 30 seconds while it runs"
- **§9, `retry`:** what `attempts` covers (§4), and that `exponential` waits about 30 seconds after the first attempt, then twice as long each time, up to an hour.

No schema rule, fixture kind or problem code changes, so neither checker changes. Retrying is the hub's behaviour, not a document, so it is tested in the hub (§10).

### 9. Storage

`migrations/0006_delivery_retries.sql`:

```sql
ALTER TABLE apps ADD COLUMN unreached_at INTEGER;  -- Unix ms; the last attempt that didn't reach the app

-- deliveries is rebuilt, since SQLite can't change a CHECK in place.
CREATE TABLE deliveries_new (
  event    TEXT    NOT NULL REFERENCES events (id) ON DELETE CASCADE,
  rule     TEXT    NOT NULL,
  rule_set INTEGER NOT NULL,
  call     TEXT    NOT NULL UNIQUE,
  app      TEXT    NOT NULL,                -- the called app, from the rule
  params   TEXT,
  problems TEXT,
  state    TEXT    NOT NULL CHECK (state IN ('pending', 'sending', 'delivered', 'failed')),
  attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),  -- attempts claimed
  due_at   INTEGER,                         -- Unix ms; when the next attempt may start
  reason   TEXT    CHECK (reason IN ('mapping_error', 'not_retryable', 'attempts_exhausted',
                                     'outcome_unknown', 'expired')),
  CHECK ((params IS NULL) = (problems IS NOT NULL)),
  CHECK (problems IS NULL OR reason IS 'mapping_error'),  -- IS: a NULL reason must fail it
  CHECK ((state = 'pending') = (due_at IS NOT NULL)),
  CHECK ((state = 'failed') = (reason IS NOT NULL)),
  CHECK (state NOT IN ('sending', 'delivered') OR attempts >= 1),
  PRIMARY KEY (event, rule),
  FOREIGN KEY (rule_set, rule) REFERENCES rules (revision, id)
) STRICT;
```

**Copying the old rows:**

| Column     | From                                                                                                                                                                                                                                                                                                                                 |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `app`      | the rule's `call`, up to the dot: `json_extract(rules.document, '$.call')`                                                                                                                                                                                                                                                           |
| `attempts` | the highest `attempt` in `calls` for the delivery's call, or 0                                                                                                                                                                                                                                                                       |
| `state`    | `pending` with no record stays `pending`. `pending` with a record is a hub that stopped between recording the attempt and setting the state, so it becomes `sending` at that attempt: an orphan the dispatcher resolves from the record (§7). `done` becomes `delivered` when that attempt's outcome is `ok`, and `failed` otherwise |
| `reason`   | `mapping_error` when `problems` is set. Otherwise `attempts_exhausted`, because BORG-396 allowed one attempt                                                                                                                                                                                                                         |
| `due_at`   | the event's `received_at`, for `pending`                                                                                                                                                                                                                                                                                             |

**Indexes:**

- `deliveries_due ON deliveries (app, due_at) WHERE state = 'pending'` replaces `deliveries_pending`. It finds a reachable app's due deliveries.
- `deliveries_first ON deliveries (app, due_at) WHERE state = 'pending' AND attempts = 0` finds an unreachable app's probe.
- `deliveries_sending ON deliveries (app) WHERE state = 'sending'` finds orphans, and whether an app has an attempt in flight.
- Held deliveries are never scanned. `DueDeliveries` keeps `apps` as the outer loop (`CROSS JOIN`) and reaches each app's deliveries through the two partial indexes, so however many are queued for an unreachable app, the query reads only its probe. The store test checks the plan.

**Retention** (ADR-0010 §8) keeps every event with a `pending` or `sending` delivery. Expiry fails the rest after 72 hours, so retention can delete them four days later.

**The store port:**

```go
// ReadTx
DueDeliveries(ctx context.Context, now time.Time, limit int) ([]domain.Delivery, error) // replaces PendingDeliveries
SendingDeliveries(ctx context.Context, limit int) ([]domain.Delivery, error)            // orphan candidates

// Tx
ClaimDelivery(ctx context.Context, call domain.CallID, attempt int) (bool, error)                     // pending at attempt−1 → sending at attempt
UnclaimDelivery(ctx context.Context, call domain.CallID, attempt int, dueAt time.Time) (bool, error) // sending at attempt → pending at attempt−1, due at dueAt
SetDelivery(ctx context.Context, call domain.CallID, attempt int, next domain.Delivery) (bool, error) // from sending at attempt
ExpireDeliveries(ctx context.Context, receivedBefore time.Time, limit int) ([]domain.CallID, error)  // returns what it expired
```

- `DueDeliveries` returns plain deliveries: the store applies the hold and the one-probe rule itself (§7), so the dispatcher needs no `AppUnreachable` flag.
- `UnclaimDelivery` takes the `due_at` to restore, because `sending` stores none. `ExpireDeliveries` returns the calls it expired, so the dispatcher can drop their hub backoff.
- `SetDeliveryState` goes.
- `PutApp` and `App` carry `UnreachedAt`.
- `Event` returns the new fields, which is what BORG-405 reads.

**What BORG-405 can show from this:**

- "retrying 2/5": `attempts` and the rule's `retry.attempts`
- "queued": `pending` while the app is unreachable
- "delivered first try": `delivered` with `attempts` 1
- why it failed: `reason` and the last call record

**What BORG-410 can build on:** a replay could move a `failed` delivery back to `pending` with a fresh budget, keeping its call id and continuing its attempt numbers. The app's de-duplication would then still apply. BORG-410 decides.

> [ADR-0024](0024-replay-runs-selection-rule-versions-and-audit.md) builds replay on this seam. A replay starts a new run of the delivery: `base` holds the attempts before it, and the budget, the backoff, the hold and the probe count from it. ADR-0024 §7 also starts expiry from the latest replay.

### 10. Tests

Tests come first, as in ADR-0005 §9:

| Package          | Tests                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| ---------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `domain`         | `Backoff` at each attempt with `r` 0 and near 1, and the cap. `NextState` for every row of §3, with and without `idempotent`, at the last attempt and before it, and with no record. `Unreachable` before, at and after `LastSeen`. `NewCallID` is 37 characters and passes `validate.Call` in a request. `Action.Idempotent` decoded, `false` when absent                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `store/sqlite`   | Migrating a database created by `0005` with a pending delivery, a delivered one, a failed call and a failed map. Every new `CHECK`. A claim or set that expects the wrong state or attempt changes nothing. A claim keeps the hold and the one probe. `DueDeliveries` leaves out held deliveries, keeps first attempts to an unreachable app, and orders by `due_at`. Its plan reaches deliveries only through the indexes, so held ones are never scanned. Expiry keeps to its limit and skips `sending`. Retention skips `sending`                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `core`           | On SQLite in `t.TempDir()`, with a fake clock, a fixed `random` and a fake `Caller`. Each retryable outcome is sent again with the next `meta.attempt` after its backoff, and not before. Each final outcome fails with its reason. Attempts stop at `retry.attempts` from the delivery's revision, not the active one. A `timeout` on an idempotent action is retried, and on another one fails. An unreachable app: its retries are held and spend nothing, its first attempts go one at a time, and one heartbeat releases everything and wakes the dispatcher. 100 first attempts to an unreachable app don't hold up a reachable app's delivery. Expiry at 72 hours. Orphans with a record and without one. A store that fails, and a rule that won't decode, back off at 1 s, 2 s, 4 s, spend no attempts, and never loop (the fake store counts reads). A stop drains, then interrupts. `Calls` sets `UnreachedAt` only for `unreachable` and `timeout`, and never moves it back |
| end to end       | In `transport/jsonrpc` (package `jsonrpc_test`), as in ADR-0010: `core` on SQLite with the real adapter and `httptest` apps. **Offline:** the invoicer's server is closed, an event is published, the first attempt fails as `unreachable`, the clock moves past every backoff and nothing more is sent, then the server starts again, the app sends a heartbeat, and the call arrives with `meta.attempt` 2 and the same `id` and `webhook-id`. **Restart:** pending and `sending` deliveries in a database are all delivered by a new dispatcher on the same file, with no `(id, attempt)` sent twice                                                                                                                                                                                                                                                                                                                                                                                 |
| `cmd/koopla-hub` | The drain reaches `Run`: a call in flight when the hub stops is answered and recorded. The Registry's wake is tested in `core` and end to end, because with the real clock a retry is 30 seconds away                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |

The two end-to-end tests prove the first two "done when" items, and the hub-failure test in `core` proves the third.

## Options considered

**The state machine**

- **Storing `retrying` and `queued` as states.** The dispatcher treats both like `pending`, and `queued` changes with contact, not with a write. Storing them means more writes and states that can be stale. Rejected; they are derived (§2).
- **No `sending` state: count the attempt when it is recorded, as BORG-396 did.** After a crash, the same `(id, attempt)` would go out again. The SDK answers that with `409 call_replayed`, and the hub can't tell a replay from a failure. Rejected for claiming first (§7).
- **Calling the dead-letter state `dead`.** The designs say "Failed". Rejected.

**Backoff**

- **Full jitter (0 to the delay).** A retry could go out at once, and the schedule in the docs would only be an average. Rejected for shortening by up to 20%.
- **A long schedule, like Stripe's or Svix's (minutes to days),** as the offline mechanism. It spends attempts during an outage, and an outage longer than the schedule still dead-letters: a desktop app (P4) that sleeps overnight would lose its calls. Rejected; the schedule covers transient errors, and holding covers outages (§5).
- **Honouring `Retry-After`.** The `Caller` port doesn't carry response headers. Deferred until an app needs it.
- **Base and cap per rule.** No design asks for them, and `retry` can gain them without breaking anything. Deferred.

**Detecting offline**

- **Presence gates every send.** It would starve apps that never heartbeat, such as serverless apps and apps without the SDK, and spend attempts on a dead app for up to 90 seconds. Rejected (§5).
- **Presence gates only retries.** A serverless app's retry after an answered error would still wait for a heartbeat that never comes. Rejected.
- **Holding first attempts too, with no probe.** An app that doesn't heartbeat would never be released. Rejected for one first attempt at a time.
- **Releasing held retries on a timer.** Each release spends an attempt, so an app that is down for a night dead-letters. Rejected.
- **Not counting attempts made while an app is offline.** `meta.attempt` would pass `retry.attempts`, and "retrying 7/5" means nothing. Rejected.
- **A reachability probe that runs no action,** such as a `GET` to `transport.url`. It needs a new spec message and a new port method. Deferred until apps without heartbeats need faster release.
- **Keeping "unreachable" in the dispatcher's memory.** A restart would forget which apps are down and spend another attempt on each delivery. The dashboard and the Audit log ("lost contact with Old CRM") can also use the stored time. Rejected for `apps.unreached_at`.

**The idempotency key**

- **A separate `meta.idempotencyKey`.** It repeats the `id` and changes `call.schema.json`. Rejected.
- **An `Idempotency-Key` header** (the IETF httpapi draft). It works only over HTTPS and repeats `webhook-id`, which Standard Webhooks already names as the key. Rejected.
- **A key per attempt.** An app couldn't recognise a retry, so the key would be useless. Rejected.
- **A key derived from the event and the rule.** It would be just as stable, but the hub already stores a random id per delivery. Whether a replay keeps it is BORG-410's decision. Rejected as unnecessary.
- **Keeping 64-bit call ids.** A collision makes an app skip a real call. 16 more characters remove the risk. Rejected.
- **Retrying "maybe" outcomes for every action, and trusting apps to de-duplicate.** Spec §3 makes `idempotent` the signal, and an app that de-duplicates on the `id` can say so. Rejected.

**Hub-side failures**

- **Storing the hub backoff in the store.** The store may be what is failing. Rejected for memory.
- **One dispatcher-wide pause.** A single undecodable rule would stall every delivery. Rejected for per delivery.
- **Failing the delivery on a hub error.** A short store outage would dead-letter everything in flight. Rejected.

## Consequences

- **A delivery is retried** on the failures that can pass, with up to 10 attempts and a backoff from 30 seconds to an hour. Each one ends `delivered` or `failed` with a reason that says why.
- **An app that goes down keeps its calls.** Each delivery spends at most one attempt discovering the outage. The rest wait, for up to 72 hours, and go out when the app is heard from again. SDK apps are heard from within 30 seconds of coming back.
- **An action that isn't idempotent runs at most once** for each attempt whose outcome is uncertain. When the hub can't tell, the delivery is a dead letter, not a second run. Apps make actions idempotent by de-duplicating on the call `id`, which the SDK passes to handlers.
- **Every attempt costs one more write:** the claim. At 50 calls a second that is 50 small `UPDATE`s, well within SQLite in WAL mode.
- **A restart or a crash loses no delivery,** and never sends an `(id, attempt)` twice. A crash mid-attempt can leave a gap in the log, which the delivery's `attempts` explains.
- **Shutdown can take up to 10 seconds longer** while calls in flight finish.
- **`apps` gains `unreached_at`,** which BORG-404 and BORG-405 may show, for example as "unreachable since 16:53". `App` in `hub-api.schema.json` doesn't change in this issue.
- **New call ids are 37 characters,** and older ones stay valid.
- **The spec grows** by a "Retries" subsection in §7 and sharper wording in §3 and §9. No schema rule changes.
- **The older ADRs point here:** ADR-0005 §2 (presence and `UnreachedAt`), ADR-0009 §2 (BORG-397's part, `Calls` marking an app unreached, and `ErrNotSent`) and ADR-0010 §7, §8 and §11.

# ADR-0015: The Events feed: the read model, filters, `activity` messages and 50 events a second

- **Status:** Accepted
- **Date:** 2026-12-06
- **Issue:** BORG-405

## Context

BORG-405 builds the Events page: a live feed of every event and call that goes through the hub, for debugging. Its scope:

- a streaming list with app, event or action, rule, status and duration, where new rows animate in
- filters by app, rule and status, and a pause while reading
- a detail panel with the payload, the mapped input and the response, each as formatted JSON
- Overview's Event stream panel and the large-hub Overview's Live events panel, which BORG-404 left out ([ADR-0012 §10](0012-dashboard-read-model-traffic-groups-pairing.md#10-what-stays-out))

It is done when it stays smooth with 50 events per second and matches the Events artboard.

Earlier ADRs left these parts to this one:

- **[ADR-0008 §3](0008-dashboard-serving-live-updates-and-theming.md#3-live-updates-one-server-sent-events-stream)** reserves the `activity` stream message and says the Events feed streams records instead of invalidations. The stream keeps no backlog, and "BORG-405 can add ids and a cursor for the event feed if it needs to resume".
- **[ADR-0009 §6](0009-hub-calls-to-apps.md#6-the-call-log)** and **[ADR-0010 §11](0010-events-and-rules.md#11-what-later-issues-add)**: BORG-405 reads events, their deliveries and each delivery's call records. It adds the read endpoints, the `activity` messages and the indexes its filters need. Event ids sort by time, so the list can page by id.
- **[ADR-0012 §10](0012-dashboard-read-model-traffic-groups-pairing.md#10-what-stays-out)**: the Apps page's "See the failing calls" link goes to the Events page, filtered.
- **[ADR-0013 §9](0013-delivery-retries-idempotency-and-the-offline-queue.md#9-storage)** lists what the page can show: "retrying 2/5", "delivered first try" and why a delivery failed.

The designs:

- **Events** (`design/source/Events.dc.html`, `artboards/dashboard/events.png`). One row per event: time, event, the app it came from, how many rules it matched, and one status ("✓ 38 ms", "↻ retrying", "✕ failed"). It has status chips (All, Delivered, Retrying, Failed), a search box ("Filter by event, app or id") and a Live/Paused toggle. A header reads "512 events in the last hour · 98.9% delivered first try · 4 failed", above a chart of events per minute, split into delivered and failed, with ranges of 15m, 1h, 24h and 7d. The detail shows the event's id and name, a timeline ("Received from Invoicer · 19:03:11.214 · schema ✓", "Matched 1 rule", then each call with its outcome and "attempt 1 of 5") and the payload.
- **Overview** (`Dashboard.dc.html`). Its Event stream has one line per call ("shop.order.paid → invoicer.create_invoice", "✓ 38 ms", "↻ retrying 2/5", "✕ schema mismatch"), chips for All and Problems, and a Pause button.
- **Overview at 56 apps** (`OverviewScale.dc.html`). Its Live events panel has the same lines and an "All events →" link.

The questions:

1. What one row is, and how its status is derived.
2. The read endpoints: the list, the detail and the header's numbers.
3. Filters by app, rule, status and text: what they mean, and how the store answers them.
4. The `activity` messages: what they carry, who sends them and when.
5. How the feed resumes after a reconnect, and how it merges a page with the stream.
6. What keeps it smooth at 50 events a second, on the hub, the wire and the page.
7. The deep link from the Apps page.

Constraints:

- **Every call in P1 belongs to an event.** The dispatcher is the only caller of `core.Calls`, so every call is an attempt of a delivery. A feed of events with their deliveries shows every call.
- Events and calls are kept for 7 days. Payloads, inputs and responses are personal data that only the operator reads ([ADR-0009 §6](0009-hub-calls-to-apps.md#6-the-call-log)).
- The stream is the shell's only connection per tab. HTTP/1.1 allows 6 per host ([ADR-0008 §3](0008-dashboard-serving-live-updates-and-theming.md#3-live-updates-one-server-sent-events-stream)).
- An event row never changes after it is stored. Its deliveries change, up to `retry.attempts` times each, for up to 72 hours.

## Decision

### 1. What gets added where

```text
spec/
└── hub-api.schema.json     the query, page, detail, stats and activity bodies, and the event-stats topic (§10)
hub/internal/
├── domain/                 EventStatus and StatusOf (§2), EventFilter and Matches (§4), EventSummary,
│                           EventDetail, EventStats and ComputeEventStats (§3, §5, §6)
├── core/
│   ├── eventlog.go         EventLog: List, Read and Stats, operator reads (§3, §5, §6)
│   ├── activity.go         Activity: collects changed events and sends their rows every 250 ms (§7)
│   ├── feed.go             + activity rows and gaps for each subscription (§7)
│   ├── events.go           + reports each recorded event as changed
│   ├── dispatcher.go       + reports each delivery change
│   └── monitor.go          + publishes event-stats (§6)
├── store/sqlite/           + migrations/0009_events_feed.sql (§4, §8)
└── transport/httpapi/      + GET /api/v1/events, /events/{id}, /event-stats; activity on the stream
dashboard/src/
├── live/                   + activity messages and useActivity() (§11)
├── features/events/        the feed: merge, hold, pause, filters (§11)
├── pages/events/           the Events page
└── pages/overview/         + Event stream and Live events panels
```

```mermaid
flowchart LR
  events["core.Events (intake)"] -- "Changed(id)" --> activity["core.Activity"]
  dispatcher["core.Dispatcher"] -- "Changed(id)" --> activity
  activity -- "rows, every 250 ms" --> feed["core.Feed"]
  feed --> stream["GET /api/v1/stream: activity"]
  eventlog["core.EventLog"] --> api["GET /api/v1/events, /events/{id}, /event-stats"]
  activity --> store["store/sqlite"]
  eventlog --> store
```

`core.Events` stays the intake. The reads go into a new `core.EventLog`, as ADR-0012 put traffic into `core.Traffic`.

### 2. One row per event, and its status

> [ADR-0024 §2](0024-replay-runs-selection-rule-versions-and-audit.md#2-a-replay-starts-a-new-run-of-the-same-delivery) counts `retrying` and `pending` within a delivery's run, `attempts − base`, so a replayed delivery is `pending` again until its first attempt in the new run fails. `DeliverySummary` gains `replay`.

**A row is an event with its deliveries.** The Events artboard lists events with their rule count. The Overview panels show one line per call, which is a row's deliveries laid out one per line. The other way round, rows per delivery, would lose "Matched 2 rules" and couldn't show an event that matched no rule or broke its contract.

**Status.** `domain.StatusOf(valid bool, deliveries)` gives each row one status. The first line that matches wins:

| Status      | When                                                                                                                           |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------ |
| `failed`    | The event broke its app's contract, or any delivery is `failed`                                                                |
| `retrying`  | Any delivery waits for or is making a second or later attempt: `pending` with `attempts` ≥ 1, or `sending` with `attempts` ≥ 2 |
| `pending`   | Any delivery waits for or is making its first attempt: `pending` with `attempts` 0, or `sending` with `attempts` 1             |
| `unmatched` | The event matched no rule                                                                                                      |
| `delivered` | Every delivery is `delivered`                                                                                                  |

- The worst delivery decides, so a row with one failed and one retrying delivery is `failed`.
- An event that broke its contract counts as `failed`: the hub refused to route it, and the developer has to fix it. Its row says `"valid": false`, so the page can say "schema ✗" instead of naming a call.
- "Queued" (an unreachable app's held delivery, ADR-0013 §2) is `pending` or `retrying`. The page can say "target offline" from the app's presence in `["apps"]`.

### 3. The list: `GET /api/v1/events`

| Parameter | Value                                                                                                                                    |
| --------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| `app`     | an app id                                                                                                                                |
| `rule`    | a rule id                                                                                                                                |
| `on`      | an event, as `<app>.<event>` ([ADR-0026 §5](0026-rules-page-drafts-preview-and-read-model.md#5-picking-the-event-on-in-the-events-feed)) |
| `status`  | one or more statuses from §2, separated by commas: `failed,retrying`                                                                     |
| `q`       | text, 1 to 100 characters (§4)                                                                                                           |
| `before`  | an event id: only older events. Left out, the list starts at the newest                                                                  |
| `limit`   | 1 to 200, 50 by default                                                                                                                  |

The answer is an `EventPage`:

```jsonc
{
  "events": [
    {
      "id": "evt_01M95W1M3YKGZ538QGFD6HHSN1",
      "app": "invoicer",
      "event": "invoice.created",
      "receivedAt": "2026-12-06T19:03:11.214Z",
      "valid": true,
      "status": "failed",
      "changes": 3, // §8
      "deliveries": [
        {
          "rule": "invoice-to-budget",
          "call": "call_5f0c…",
          "app": "budget",
          "action": "add_row",
          "state": "failed",
          "attempts": 1,
          "maxAttempts": 5,
          "reason": "not_retryable",
          "last": {
            "attempt": 1,
            "outcome": "output_invalid",
            "startedAt": "2026-12-06T19:03:11.240Z",
            "durationMs": 38,
          },
        },
      ],
    },
  ],
  "next": "evt_01M95W0Z…",
}
```

- **Newest first**, by id. Ids sort by receive time (ADR-0010 §2), so paging by id is keyset paging and stays stable while 50 events a second arrive. Offsets would shift under them.
- **`next`** is the `before` for the next page, or `null` when nothing is older. **A page can be shorter than `limit` and still have a `next`:** each request reads at most 5,000 candidate events (§4), so a rare match costs several requests, never one long one. The client keeps asking while it needs rows and `next` isn't `null`.
- **Each delivery** has its rule, its call id, the called app and action, its stored `state` and `attempts` (ADR-0013 §2), `maxAttempts` (the `retry.attempts` of the rule revision it names, 5 when the rule leaves it out), `dueAt` while `pending`, `reason` while `failed`, and `last`: its newest recorded attempt without bodies, or `null` before the first one is recorded. Deliveries are sorted by rule.
- **No bodies.** A row is about 400 bytes. Payloads, inputs and responses come only from the detail (§5).
- **Who:** the operator, like every read ([ADR-0007 §9](0007-hub-authentication-pairing-tokens-and-scopes.md#9-the-api)). An app token gets `403`.
- **Bad parameters** are `400 query_invalid` with `problems`. The hub turns the query string into a JSON object, one member per parameter, and checks it against `EventQuery` in `hub-api.schema.json`, so the limits come from the spec. A parameter given twice is a problem.

### 4. Filters

Filters combine with AND:

| Parameter | An event matches when                                                                                                                        |
| --------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| `app`     | it came from the app, or one of its deliveries calls the app                                                                                 |
| `rule`    | one of its deliveries is for the rule                                                                                                        |
| `on`      | its `<app>.<event>` is exactly `on` (ADR-0026 §5)                                                                                            |
| `status`  | its status (§2) is one of those listed                                                                                                       |
| `q`       | `q` in lower case is part of `<app>.<event>` (`shop.order` finds `shop.order.paid`), or `q` is exactly the event's id or one of its call ids |

- **`app` means "involves the app".** The deep link from an app's failing calls needs the events that call it, and the app's own events belong with them. Each row shows its calls, so it is clear which side failed.
- **`q` is not a text search** of payloads. App ids, event names and ids are lower-case ASCII by the spec's patterns, so lowering `q` is enough. A call id from a log line finds its event.
- **`domain.EventFilter.Matches(EventSummary)`** is the reference for every row of this table.

**How the store answers.** It reads candidates from one source, newest first and below `before`, checks the other filters on each, and stops at `limit` matches or 5,000 candidates. The source, in this order:

1. `q` is an event or call id: that one event.
2. `status` lists only `failed` and `retrying`: the partial indexes of failed and retrying deliveries, with invalid events. These sets are small.
3. `rule`: the rule's deliveries.
4. `on`: the app's events (`events_by_app`), checking the event name (ADR-0026 §5).
5. `app`: the app's events, merged with the deliveries that call it.
6. Otherwise: every event.

Each of these is an index whose order is the event id, so it yields events newest first:

```sql
-- migrations/0009_events_feed.sql
CREATE INDEX events_by_app       ON events (app, id);
CREATE INDEX events_invalid      ON events (id) WHERE problems IS NOT NULL;
CREATE INDEX deliveries_by_app   ON deliveries (app, event);
CREATE INDEX deliveries_by_rule  ON deliveries (rule, event);
CREATE INDEX deliveries_failed   ON deliveries (event) WHERE state = 'failed';
CREATE INDEX deliveries_retrying ON deliveries (event)
  WHERE (state = 'pending' AND attempts >= 1) OR (state = 'sending' AND attempts >= 2);
```

**The status rule in SQL.** Filtering by status in the store needs §2 in SQL. It is one expression in the adapter, used by the list and the stats (§6). A store test runs every row of §2's table through it and through `domain.StatusOf`, and every case of the filter table through the query and `EventFilter.Matches`, and requires them to agree. [ADR-0013 §7](0013-delivery-retries-idempotency-and-the-offline-queue.md#7-the-dispatcher) did the same for the hold and the probe. A status column on `events` would avoid the twin, but every delivery change would rewrite the event's row, payload included.

### 5. The detail: `GET /api/v1/events/{id}`

`EventDetail` is the row (§3) plus everything the panel shows:

- `version`: the manifest version the event was checked against
- `payload`: the event's data as the app sent it, a JSON value
- `problems`: the contract problems, when `valid` is false
- `ruleSet`: the revision it was matched against, or `null`
- each delivery gains:
  - `input`, the mapped input it sends, or `problems`, the map's problems when the map failed
  - `calls`, every recorded attempt, oldest first: `attempt`, `startedAt`, `durationMs`, `outcome`, `reason`, `httpStatus`, `errorCode`, `version`, `response`, `problems` and `detail`, as stored by ADR-0009 §6

That is enough for the artboard's timeline: "schema ✓" is `valid`, "attempt 1 of 5" is `attempt` and `maxAttempts`, "output breaks contract v3.1.0" is `outcome` and the attempt's `version`, "200 OK in 38 ms" is `httpStatus` and `durationMs`, and "retry 2 of 5 in 42 s" is `attempts`, `maxAttempts` and `dueAt`.

- `core.EventLog.Read` makes one `View` with the store's existing `Event`, `CallRecords` and `Rule` reads. A body can reach a few MiB when every attempt has a 1 MiB response, which is fine for one request per selected event.
- An unknown id, or one past retention, is `404 event_not_found`.
- Call records past retention leave `calls` empty. That isn't an error.

### 6. The header and the chart: `GET /api/v1/event-stats`

`?range=` is one of `15m`, `1h` (the default), `24h` and `7d`:

```jsonc
{
  "at": "2026-12-06T19:03:20.004Z",
  "range": "1h",
  "bucketSeconds": 60,
  "buckets": [{ "events": 9, "delivered": 9, "failed": 0 }], // 60 buckets, oldest first
  "events": 512,
  "failed": 4,
  "deliveredFirstTry": 0.989,
}
```

| Range | Buckets      |
| ----- | ------------ |
| `15m` | 60 of 15 s   |
| `1h`  | 60 of 1 min  |
| `24h` | 60 of 24 min |
| `7d`  | 56 of 3 h    |

- Each bucket counts the events received in it, and of those, how many are `delivered` and `failed` now. The rest are pending, retrying or unmatched. The last bucket ends at `at`.
- `events` and `failed` are the range's totals.
- **`deliveredFirstTry`** is the share of the range's events that matched a rule and whose every delivery was delivered on its first attempt. It is `null` when no event in the range matched a rule.
- **Computed on read**, like traffic (ADR-0012 §1). The store groups by bucket with §4's status expression, and `domain.ComputeEventStats` fills empty buckets and the totals.
- **Freshness.** A new topic, `event-stats`, with the query key `["event-stats", range]`. The monitor publishes it in the same check as `traffic`, when the newest call or the newest event is under 61 minutes old, so its `View` also reads `LatestEventAt`. An idle hub sends nothing.
- **Cost.** A read touches every event in the range. At the artboard's rate of 512 an hour, the 7-day read touches about 86,000. At 50 a second sustained, the 1-hour read touches 180,000, a few hundred milliseconds, every 5 seconds per open tab. The 24-hour and 7-day reads are too slow at that rate. A hub that needs them can keep per-minute counters, updated when a delivery changes, with no change to the API. P1 doesn't build them.

### 7. `activity` messages

```text
data: {"type":"activity","events":[{"id":"evt_01M95W1M3YKGZ538QGFD6HHSN1","app":"shop","event":"order.paid",…}]}

data: {"type":"activity","gap":true,"events":[]}

```

- **An `activity` message carries rows**, the same `EventSummary` as the list (§3), for events that were recorded or whose deliveries changed. A client upserts them. Rows carry no bodies, so the stream never holds personal data.
- **`gap: true`** means the hub dropped rows for this connection. The client refetches its first page, as after a reconnect (§8).
- At most 200 rows per message.

**`core.Activity`**:

```go
func NewActivity(store Store, feed *Feed, log *slog.Logger) *Activity

// Changed marks an event as changed after a commit. It never blocks.
func (a *Activity) Changed(id domain.EventID)

// Run sends the rows of changed events every interval until ctx ends.
func (a *Activity) Run(ctx context.Context, interval time.Duration)
```

- **Who reports a change.**
  - `Events.Publish`, after its commit, for every event it records: valid or not, matched or not.
  - The dispatcher, after each commit that moves a delivery: a claim, an unclaim, a new state, an expiry. A claim counts, so a call that takes 30 seconds shows as in flight. `ExpireDeliveries` returns the expired deliveries instead of their call ids, so their events are known.
  - `NewEvents` and `NewDispatcher` take a `changed func(domain.EventID)`, as they take `wake`. `cmd` passes `activity.Changed`. `Calls` reports nothing: in P1 every call is a delivery's attempt, and the delivery's change reports it.
- **Every 250 ms.** `cmd` runs it as it runs the monitor. Each tick, `Run` takes up to 200 changed ids, the oldest change first, and reads their rows in one `View` with `EventsByID`. Ids that retention has deleted are dropped. It hands the rows to `Feed.PublishActivity`. One read serves every subscriber.
- **Coalescing.** An event that is received, sent and answered within one tick is read and sent once. At 50 events a second that is 13 to 40 rows a tick.
- **Bounds.** More than 200 changed ids wait for the next tick. Past 10,000 waiting ids, which is far beyond 50 events a second, `Activity` drops them all and calls `Feed.PublishGap()`.
- **Nobody watching.** While the feed has no subscribers, `Run` clears the changed ids and reads nothing.
- **The read comes after every commit it reports,** so a row is never older than the change that queued it.

**`core.Feed`** gains rows next to topics. Each subscription keeps its pending rows by event id, where a newer row replaces an older one, up to 1,000 rows. Past that, it drops them and sets `gap`. `PublishActivity` never blocks, like `Publish`. `Take` returns the topics as before and `TakeActivity` the rows and `gap`, and the stream handler sends `hub` and `invalidate` as before, then the rows in messages of at most 200.

### 8. Merging and resuming

**Every row has `changes`, so a client can tell which of two copies is newer.**

- `deliveries` gains a column: `ALTER TABLE deliveries ADD COLUMN changes INTEGER NOT NULL DEFAULT 0`.
- Every statement that moves a delivery adds 1 to it in the same `UPDATE`: `ClaimDelivery`, `UnclaimDelivery`, `SetDelivery` and `ExpireDeliveries`. Replays in BORG-410 will too.
- A row's `changes` is the sum over its deliveries. Every change to a row raises it, by 1 for each delivery the change moves, so of two copies of a row, the one with more `changes` is newer, and equal ones are the same.
- A client keeps the copy with more `changes`, whether it came from a page, the stream or the detail. A page that loads while rows stream in, or a stream row that arrives after a newer page, can then never show an older state.
- It costs nothing on the write path: the counter rides on writes that happen anyway. A column on `events` would rewrite the event's payload on every change.

**No replay.** As ADR-0008 §3 decided, messages carry no `id:` and the hub keeps no backlog. The database is the log, and the list endpoint reads it:

- On each connection's first `hub` message, the dashboard already refetches every query (ADR-0008 §6). The feed's first page is a query, so the feed refetches it and starts again from it. So does a `gap`.
- Older rows come back with `before` when the user scrolls.
- The subscription starts before the first `hub` message, and the refetch runs after it. A change before the page's read is in the page, and a change after it arrives as a row with more `changes`.

A reconnect after 10 seconds at 50 events a second missed 500 rows. The user sees the newest 50 at once and the rest as they scroll, and the hub keeps no backlog or cursor for any client.

### 9. 50 events a second

| Where                | What holds it                                                                                                                                                                                                    |
| -------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Writes               | No new statement. An event writes one more index entry (`events_by_app`), a delivery two (`deliveries_by_app`, `deliveries_by_rule`) plus a partial one while failed or retrying, and a move adds 1 to `changes` |
| `Activity`           | One `View` every 250 ms, of at most 200 rows by primary key. 13 to 40 rows a tick at 50 events a second                                                                                                          |
| The stream           | At most 4 `activity` messages a second per tab, about 20 KB/s at 50 events a second. A slow tab's rows stop at 1,000, then it gets a `gap`                                                                       |
| The page             | One state update per message, so at most 4 list renders a second. The list is virtualised, so only the visible rows, about 20, are elements. While live, the feed holds the newest 500 rows                      |
| The panels           | The same feed, holding 50                                                                                                                                                                                        |
| The header and chart | One read every 5 seconds while there is traffic (§6)                                                                                                                                                             |

- **Virtualisation:** `@tanstack/react-virtual` (MIT), from the family of the router and query libraries the dashboard already uses. Rows have one fixed height, which keeps it simple.
- **Animation** is the Designer's to specify within these limits: no timer per row, nothing on screen moves more often than a message arrives, and `prefers-reduced-motion` turns it off. With 40 rows a tick, animating each one is noise, so a batch can arrive as one.
- **"Smooth" is checked**, not assumed (§13). For 60 seconds at 50 events a second, the page has no long task over 50 ms, at most 40 row elements, and a heap that stops growing once the hold limit is reached.

### 10. Contracts in `spec/`

`hub-api.schema.json` gains:

- `EventQuery` and `EventStatsQuery`: the query parameters as JSON objects (§3), so the hub checks them with `validate.HubAPI` and the dashboard gets their types
- `EventPage`, `EventSummary`, `DeliverySummary` and `AttemptSummary` (`last`)
- `EventDetail`, `DeliveryDetail` and `CallAttempt`
- `EventStats` and `EventBucket`
- `ActivityMessage`, a third member of `StreamMessage`'s `oneOf`
- `event-stats` in `Topic`

README §8's table gains the three routes and `ActivityMessage`. Its paragraph on the stream gains one sentence: besides saying what changed, the stream sends the rows of changed events in `activity` messages. The problem codes `event_not_found` and `query_invalid` join the errors. `httpapi`'s golden tests check every new body, and each `data:` of the stream tests, against the schema (ADR-0008 §5). TypeScript types are generated.

### 11. The dashboard's code

```text
dashboard/src/
├── api/queries.ts        + eventsPage(filter, before), eventDetail(id, changes), eventStats(range)
├── live/                 + onActivity(rows, gap) in the connection; useActivity(listener) in live.tsx
├── features/events/      feed.ts, the EventFeed; useEventFeed(filter, hold); matches(row, filter); status wording
├── pages/events/         EventsPage, the filter bar, the virtualised list, the detail, the chart, search.ts
└── pages/overview/       + EventStream (up to 8 apps) and LiveEvents (9 or more), both on useEventFeed
```

- **`live/`** hands `activity` messages to listeners. Rows are not resources, so they never enter the query cache. Following ADR-0008 §6, `live` imports only `api`, and `features/events` imports `live`.
- **`EventFeed`** is plain TypeScript with no React, tested on its own:
  - It holds rows newest first and merges every copy by `changes` (§8).
  - It takes the first page from the `["events", "page", filter]` query, and resets to it whenever the query refetches.
  - It applies a stream row when the row matches the filter and is no older than the oldest row it holds. Older rows wait to be paged in.
  - It merges rows that arrive while the first page loads into it.
  - `loadOlder()` fetches the next page with `before`.
  - While live and scrolled to the top, it drops rows past its hold limit from the bottom.
  - Paused, it keeps its rows where they are and counts new ones (`newCount`). Rows it holds still take newer copies, so their status stays true. A refetch or a `gap` while paused waits for Resume ([Events spec §3](../../design/specs/dashboard-events.md#what-pause-freezes)). Pausing is the page's state (ADR-0008 Options); the hub doesn't know.
- **`matches(row, filter)`** is §4's table in TypeScript. Its tests use the same cases as the store's.
- **The detail query's key** is `["events", "detail", id, changes]`. When the selected row's `changes` grows, the panel fetches the detail again, with no extra message.
- **There is no `events` topic.** Activity keeps the feed current, and a reconnect refetches it.
- **The URL:** `/events?app=&rule=&status=&q=&range=&event=`, checked with `validateSearch` (ADR-0008 §6).
  - `status` is `problems`, or a comma list of `delivered`, `retrying` and `failed` in that order, because the status chips are toggles ([Events spec §4](../../design/specs/dashboard-events.md#4-filters)). `problems` is Retrying and Failed together and sends `failed,retrying` to the API.
  - `event` selects a row, so one event can be linked to.
- **The deep link** from an app's failing calls is `/events?app={id}&status=problems`. `failingCalls` (ADR-0012 §1) counts calls whose latest attempt failed, retrying ones included, and `problems` shows exactly those. ADR-0012 §10 wrote `outcome=failed`, but an outcome belongs to an attempt, not an event, and "failed" alone would hide the retrying calls. The Overview panels' Problems chip uses the same filter, and "All events →" goes to `/events`.
- **JSON in the detail** is formatted from the parsed value. JavaScript puts integer-like keys first, the one case where the order differs from what the app sent. That is accepted.

### 12. What stays out

| Left out                                                                     | Built by                                                                                |
| ---------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| "Replay now", "Replayed by you" and the Overview stream's Replay             | BORG-410 (P2)                                                                           |
| "View contract"                                                              | the Contracts page (P2)                                                                 |
| "skipped · rule paused"                                                      | BORG-408 (P2)                                                                           |
| Overview's "Events · 24 h" card, which shows calls per minute (ADR-0012 §10) | It can switch to `event-stats` later. This issue doesn't change it                      |
| Calls that no event made                                                     | None exist in P1. The issue that adds direct or MCP calls adds them to the feed as rows |
| The 24-hour and 7-day stats at sustained high rates                          | per-minute counters, when a hub needs them (§6)                                         |

### 13. Tests

Tests come first, as in ADR-0005 §9.

| Where               | Tests                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| ------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `domain`            | `StatusOf` on every row of §2, including precedence and an invalid event. `EventFilter.Matches` on every row of §4. `ComputeEventStats` with a fixed clock: bucket edges for each range, empty buckets, `deliveredFirstTry` with no matched events                                                                                                                                                                                                        |
| `store/sqlite`      | The status expression agrees with `StatusOf`, and the list with `Matches`, on the same cases. Paging by `before` returns every event once. The 5,000-candidate cap returns a short page with a `next`. Each source in §4 uses its index (`EXPLAIN QUERY PLAN` shows no scan of `events`). Every move adds 1 to `changes`. `ExpireDeliveries` returns events. Migrating a database made by `0008`                                                          |
| `core`              | `EventLog` refuses an app token. `Activity` with a fake clock: changes within a tick coalesce; more than 200 wait for the next tick; 10,000 give a gap; nothing is read without subscribers. `Feed`: a stuck subscriber gets a gap after 1,000 rows and never blocks a publish. On SQLite with a fake `Caller`, 3,000 events through `Events.Publish` and the dispatcher reach a subscriber, each in its final state. The monitor publishes `event-stats` |
| `transport/httpapi` | Golden files for the three routes, `query_invalid` (an unknown status, `limit` 0, a repeated parameter) and `event_not_found`. The stream's `activity` and `gap` messages. Every body and `data:` passes `validate.HubAPI`                                                                                                                                                                                                                                |
| `dashboard`         | `EventFeed`: merge by `changes` in both orders, a reset on refetch and on a gap, the hold limit, pause and `newCount`, rows that arrive before the first page. `matches` on §4's cases. The URL's `problems`. axe in both themes                                                                                                                                                                                                                          |

**Smoothness** uses ADR-0008 §10's Playwright script (`pnpm --filter @koopla/dashboard e2e`), which doesn't run in CI. It gains a fake hub: a `node:http` server that serves the build and fixture bodies, and a stream that sends 50 events a second as real `activity` messages. For 60 seconds, a `PerformanceObserver` records long tasks, and the script counts row elements and samples the heap (§9). The PR reports the numbers. A unit test checks every fixture body against the schema, as in ADR-0012 §11.

### 14. Delivery

One PR, with this ADR as its first commit. The Engineer builds on the same branch, in this order of commits:

1. **spec:** the bodies, the queries, the topic and the README
2. **hub:** the migration, the store's reads and the status expression, `EventLog`, `Activity`, the feed's rows, the reports from `Events` and the dispatcher, the monitor's topic, and the routes
3. **dashboard:** `live`'s activity, `features/events`, the Events page, and the Overview panels

Before the build, the Designer's Events spec settles what this ADR leaves to the page:

- the words for each status and state
- what Pause freezes: new rows only, or the visible rows' status too
- the new-row animation, within §9's limits
- how the app and rule filters are set, since the artboard shows only the search box and status chips, and how `problems` shows
- the Overview line for an event that matched two rules
- the empty, loading, error and "deleted after 7 days" states, and keyboard use of the list and the detail

The Designer reviews the dashboard against the spec and the artboards before QA merges it.

## Options considered

- **One row per delivery.** It matches the Overview lines, but loses "Matched 2 rules" and has nowhere to put an event that matched no rule or broke its contract. Rejected: rows are events, and a panel can lay a row's deliveries out as lines.
- **An `events` invalidation topic, with the client refetching its first page.** At 50 events a second, that is a refetch per change, or a throttle in `Feed` plus a 50-row read per tab per tick. ADR-0008 §3 already chose records for this feed. Rejected.
- **Ids in `activity` messages, which the client then fetches.** Two round trips per update, and a request per tab per tick. A row is 400 bytes. Rejected.
- **Writers send rows they read back inside their own transaction.** That adds reads under the write lock on the hot path, and rows from two workers that change one event race. Rejected for one reader every 250 ms.
- **Replay with `Last-Event-ID`, or a cursor into a change log.** Either needs a backlog in memory or a change table with a write per change, and the REST list still has to exist for history. Rejected; see §8.
- **A global change sequence** for ordering and resuming. It needs a counter row written by every change. The per-delivery `changes` orders copies of a row for free, and the list resumes. Rejected.
- **A status column on `events`.** Filters would need no SQL twin, but every delivery change would rewrite the event's row, payload included. Rejected for the twin and its test.
- **Filtering the stream on the hub, per subscriber.** A filter change would mean reconnecting the shell's only stream, and filtering 50 rows a second in the browser costs nothing. Rejected.
- **A second stream just for events.** Two connections per tab against HTTP/1.1's 6 per host, and a second re-authentication loop. Rejected.
- **Activity only on request (`?activity=1`).** Overview and Events both need it, and switching would mean reconnecting. An idle hub sends none anyway. Rejected.
- **Offset paging.** Offsets shift under new events. Rejected for keyset paging by id.
- **Stats counted on write.** Exact and cheap to read at any rate, but every delivery change in the dispatcher would also update a counter and track the event's status. Deferred until a hub needs it (§6).
- **Leaving the header and chart to another issue.** The page then wouldn't match its artboard. Rejected.
- **Windowing by hand.** With a fixed row height it is about 60 lines, but scroll anchoring and keyboard focus inside a virtual list are where such code breaks. Rejected, narrowly, for `@tanstack/react-virtual`.
- **`outcome=failed` for the deep link (ADR-0012 §10).** See §11. Replaced by `status=problems`.

## Consequences

- The Events page and the Overview panels read three endpoints and the stream's `activity` messages. Nothing polls.
- While events flow, every open dashboard tab receives about 20 KB/s at 50 events a second. An idle hub sends nothing.
- `deliveries` gains `changes`. `events` and `deliveries` gain six indexes, so each event and each delivery writes a few more index entries.
- The status rule exists twice, in `domain` and in the store's SQL, and one test holds them together.
- The 24-hour and 7-day stats are slow on a hub that sustains high rates, until per-minute counters exist.
- The dashboard depends on `@tanstack/react-virtual`.
- [ADR-0008 §3](0008-dashboard-serving-live-updates-and-theming.md#3-live-updates-one-server-sent-events-stream), [ADR-0009 §6](0009-hub-calls-to-apps.md#6-the-call-log), [ADR-0010 §11](0010-events-and-rules.md#11-what-later-issues-add) and [ADR-0012 §10](0012-dashboard-read-model-traffic-groups-pairing.md#10-what-stays-out) now point here.

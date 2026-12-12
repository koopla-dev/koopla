# ADR-0012: The dashboard's read model: app traffic, groups, scopes and pairing

- **Status:** Accepted
- **Date:** 2026-12-06
- **Issue:** BORG-404

## Context

BORG-404 builds the Overview and Apps pages. The Designer's spec on BORG-404 gives every app exactly one health state, from "contract failing" down to "healthy", and its §9 lists what the pages have to read. Most of that already exists:

| The pages need                                        | Where it comes from today                                                                                                                        |
| ----------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| Each app's id, transport, URL, presence, `lastSeenAt` | `GET /api/v1/apps` ([ADR-0005 §7](0005-hub-core-storage-and-registry-api.md#7-the-http-api))                                                     |
| Each app's action and event names                     | `GET /api/v1/apps/{app}/manifests/{version}`: the current version's document                                                                     |
| Live updates                                          | the stream and its `apps` topic ([ADR-0008 §3](0008-dashboard-serving-live-updates-and-theming.md#3-live-updates-one-server-sent-events-stream)) |
| Creating a pairing code and reading its status        | `POST /api/v1/pairing-codes`, `GET /api/v1/pairing-codes/{id}` ([ADR-0007 §4](0007-hub-authentication-pairing-tokens-and-scopes.md#4-pairing))   |
| Each app's tokens and their scopes                    | `GET /api/v1/tokens` ([ADR-0007 §9](0007-hub-authentication-pairing-tokens-and-scopes.md#9-the-api))                                             |
| Every call, with its app, action, rule and outcome    | the call log ([ADR-0009 §6](0009-hub-calls-to-apps.md#6-the-call-log)), which has no read endpoint                                               |
| Rules, and the apps each one joins                    | `GET /api/v1/rules` (ADR-0010 §9, BORG-396). Not built: its PR holds only the ADR                                                                |

That leaves six questions:

1. **Traffic.** Each app's calls per minute, last hour, failing calls and whether it has been called, plus the hub's totals. Nothing reads the call log yet.
2. **First seen.** When an app first appeared, for "paired 3 min ago".
3. **Groups.** The 9+ app Overview clusters apps by group, and nothing in the hub has one.
4. **Freshness of pairing and scopes.** How the pairing panel learns that its code was used, and how the SCOPES column stays current.
5. **Shared dashboard code.** Overview, Apps and Settings (BORG-438) share `appHealth` and the pairing panel. ADR-0008 §6 lets a page import neither another page nor data-fetching code from `ui/`.
6. **What waits.** Which parts wait for an API that doesn't exist yet.

Constraints:

- ADR-0008 §3: the stream says what changed and the client refetches it. Nothing polls.
- The designs stop at 60 apps, and ADR-0005 §7 says P1 doesn't page.
- Spec 0.1 is a draft that changes in place until P3 ([ADR-0003 §2](0003-spec-layout-versioning-and-consumption.md#2-versioning)).
- The Designer needs fresh numbers at most every 5 seconds.

## Decision

### 1. Traffic: `GET /api/v1/traffic`

One operator read returns every number the two pages show. The hub computes it from the call log at read time.

```jsonc
{
  "at": "2026-12-06T15:20:15.091Z",
  "hub": {
    "callsPerMinute": 41.6,
    "lastHour": { "bucketSeconds": 60, "counts": [38, 41, 40] }, // 60 counts
  },
  "apps": [
    {
      "app": "budget",
      "callsPerMinute": 12.4,
      "lastHour": { "bucketSeconds": 300, "counts": [55, 61, 58] }, // 12 counts
      "failingCalls": 3,
      "lastFailure": {
        "action": "add_row",
        "outcome": "output_invalid",
        "at": "2026-12-06T15:18:02.410Z",
      },
      "lastCallAt": "2026-12-06T15:20:11.002Z",
    },
  ],
}
```

- **`at`** is the hub's clock when it computed the body. Every window ends at `at`.
- **What is counted.** `callsPerMinute` and `lastHour` count attempts, meaning records in the log, whatever their outcome. Until BORG-397 every call has exactly one attempt. After that, retries count as traffic, because the app receives them.
- **`callsPerMinute`** is the number of attempts that started in the last 5 minutes, divided by 5. The hub doesn't round it. The client formats it: an integer, or "<1".
- **`lastHour`** counts attempts per bucket over the last 60 minutes, oldest first. The last bucket ends at `at`.
  - The hub's series has 60 one-minute buckets, for the Overview sparkline.
  - Each app's series has 12 five-minute buckets, for the table's LAST HOUR.
  - `bucketSeconds` says which, so the client never has to assume.
- **`failingCalls`** counts calls whose latest attempt started in the last 15 minutes and didn't end `ok`. A call counts once, however many attempts it took. Once a retry succeeds (BORG-397), the call stops counting.
- **`lastFailure`** is the newest of those attempts: its action, its outcome from ADR-0009 §2's closed list, and when it started. It is `null` when `failingCalls` is 0.
- **`lastCallAt`** is when the app's newest attempt in the log started, or `null` if the log has none. The log keeps 7 days, so `null` means no calls in 7 days. The client tells "no calls yet" from "no calls in 7 days" with `firstSeenAt` (§3).
- **`apps`** holds every registered app, ordered by id. An app without calls gets zeros and `null`s.
- **`hub`** counts every attempt in the log. That includes calls refused with `app_not_found`, whose app isn't in `apps`.

**Layering.** This follows ADR-0005 §1:

```go
package core

func NewTraffic(store Store, now func() time.Time) *Traffic

// Read requires the operator, makes four reads in one View, and builds the body with domain.ComputeTraffic.
func (t *Traffic) Read(ctx context.Context, who domain.Principal) (domain.Traffic, error)
```

`domain.ComputeTraffic(now, apps, activity, failing, lastCalls, rules)` is pure (BORG-446 added `rules`, §9), so every window boundary can be tested without a store. `ReadTx` gains:

```go
// CallActivity counts attempts per app and minute that started at or after since.
// Minute k covers [since + k min, since + (k+1) min).
CallActivity(ctx context.Context, since time.Time) ([]domain.CallMinute, error)
// FailingCalls returns, for each call whose latest attempt started at or after
// since and did not end ok, that attempt without its bodies.
FailingCalls(ctx context.Context, since time.Time) ([]domain.CallSummary, error)
// LastCallTimes returns when each app's newest attempt started, for apps that have one.
LastCallTimes(ctx context.Context) (map[domain.AppID]time.Time, error)
// LatestCallAt returns when the newest attempt in the log started, and false when the log is empty.
LatestCallAt(ctx context.Context) (time.Time, bool, error)
```

- `domain.CallSummary` is a `CallRecord` without `Params`, `Response`, `Problems` and `Detail`. Each body can be 1 MiB, and the counts never need them.
- `CallActivity` is one `GROUP BY app, minute` over `calls_by_start`. The 5-minute rate and the app buckets are sums of its minutes, so all windows line up.
- `FailingCalls` checks "latest attempt" against the primary key `(id, attempt)`.
- `LastCallTimes` must seek once per app, not scan 7 days of log, so it gets an index. `SELECT app, MAX(started_at) … GROUP BY app` would scan it; a correlated `MAX` for each row of `apps` seeks.

```sql
-- migrations/0007_calls_by_app.sql
CREATE INDEX calls_by_app ON calls (app, started_at);
```

**Cost.** At the artboards' rate, about 512 calls an hour, a read touches a few hundred rows. A hub sustaining 50 calls a second scans about 180,000 rows per read. That takes tens of milliseconds, once per open tab, at most every 5 seconds. If it ever matters, `core.Traffic` can keep per-minute counters in memory, filled by `Calls` after each commit and seeded from the log at start, with no change to the API.

### 2. The `traffic` topic: the monitor publishes it every 5 seconds while there is traffic

- The topic is `traffic`, and the query key is `["traffic"]`.
- **The monitor publishes it, not `Calls`.** `Monitor.Check` (ADR-0008 §4) already runs every 5 seconds and makes one store read. Its `View` also reads `LatestCallAt`. When the newest attempt started less than 61 minutes ago, it publishes `traffic`.
  - **The throttle is free.** There is at most one `traffic` every 5 seconds, however many calls arrive, and `Feed` doesn't change.
  - **Windows that empty are seen too.** After the last call, calls per minute reaches 0 within 5 minutes and the failing count within 15, with no new call to publish anything. A publish after each call would leave "42/min" on screen for an app that went quiet. The 61st minute lets the hour's last bucket roll out.
  - **An idle hub sends nothing.** With no calls in the last hour, nothing is published.
- The read shares the monitor's 2-second timeout. If it fails, the `store` check fails, as it would for the app list.
- **Not covered:** `lastCallAt` turning `null` when its record passes 7 days. The client shows that at its next refetch, which comes with any other change or a reconnect. "No calls in 7 days" is a nudge, not a problem.
- Only queries that are on screen refetch: TanStack Query marks inactive queries stale without fetching them. A tab on Settings never reads traffic.

### 3. `App` gains `firstSeenAt` and `group`

```json
{
  "app": "budget",
  "group": "Finance",
  "firstSeenAt": "2026-12-01T09:12:44.218Z",
  "transport": { "kind": "http", "url": "https://budget.acme.internal/koopla" },
  "presence": { "status": "online", "lastSeenAt": "2026-12-06T15:20:15.091Z" },
  "current": { "app": "budget", "version": "3.0.2", "…": "…" }
}
```

- **`firstSeenAt`** is when the app's first manifest was published, the smallest `publishedAt` among its versions. Pairing publishes in the same transaction, so for a paired app this is when it was paired. The store computes it when it reads apps, as a `MIN` over the `manifests` primary key, so there's no new column. `domain.App` gains `FirstSeen`.
- **`group`** is the current manifest's `group` (§4). Like `transport.url`, it is left out when the manifest has none.
- Both members are additive (ADR-0005 §7).

> [ADR-0031](0031-websocket-transport-sessions-offline-hold-and-sdk.md) §5: a `websocket` app's `presence` is online while it has a session open, whatever its `lastSeenAt`.

### 4. Groups: an optional `group` in the manifest

```json
{
  "koopla": "0.1",
  "app": "budget",
  "version": "3.0.2",
  "group": "Finance",
  "transport": { "kind": "http", "url": "…" }
}
```

- **The field.** `group` is an optional string of 1 to 40 characters, with no control characters and no white space at either end.
  - It is a label for people and shows as written: "Finance".
  - Two apps share a group when their strings are equal, byte for byte.
  - The URL carries it as written: `/apps?group=Finance`.
- **In `spec/`.**
  - README §2's table gains a row for `group`.
  - `manifest.schema.json` gains the property.
  - Fixtures cover a valid manifest with a group, and invalid ones: an empty string, 41 characters, a number, a leading space and a newline.
  - Spec 0.1 changes in place until P3, and the field is optional, so every manifest that was valid stays valid.
- **In the hub.** `domain.Manifest` decodes `Group`. `ParseManifest` already checks the field through `validate.Manifest`.
- **Changing a group means a new version.** A version never changes (ADR-0005 §2), so moving an app to another group means bumping its version, like any other edit to `koopla.json`. The publish changes the current version, so it publishes `apps`, and the dashboard regroups.
- **When no app has a group,** the dashboard clusters by transport kind, as the Designer's spec §2b says. When some apps have a group, the others go into "No group".

Why the manifest:

- It needs no operator UI and no new endpoint, and the canvas designs neither.
- Whoever writes the app sets it once, next to the app's id. On a self-hosted hub, that person is usually the operator too.
- It travels with the app, so re-pairing or moving to a new hub keeps it.

The cost is that the developer chooses the label, not the operator. If operators ever need to regroup apps they don't own, the hub can add an override that wins over the manifest. That change is additive.

### 5. Scopes come from `GET /api/v1/tokens`

- The SCOPES column shows the sorted union of the scopes of an app's active tokens. The dashboard derives it from `GET /api/v1/tokens` (ADR-0007 §9), which already lists every active token with its app and scopes.
  - No new endpoint, and no scopes on `App`. Tokens are access data, and their own resource keeps them out of the registry body.
  - An app with no active token shows "— not paired".
- **The `tokens` topic** keeps the column current: `Access.Pair` and `Access.RevokeToken` publish it after their commit, and the query key is `["tokens"]`. BORG-438 (Settings › Pairing and tokens) delivered the topic and the endpoint before this ADR's build.

### 6. Pairing from the dashboard

- **Creating a code** is `POST /api/v1/pairing-codes` with `{}`, which grants the default scopes (ADR-0007 §4). The panel offers no choice of scopes, as on the artboard.
- **"Used" reaches the panel through the `pairing-codes` topic**, which BORG-438 delivered.
  - `Access.CreatePairingCode` and `Access.Pair` publish it after their commit.
  - The panel's status query has the key `["pairing-codes", id]` and reads `GET /api/v1/pairing-codes/{id}`. A successful pairing therefore refetches it after one stream message, with no polling.
  - `apps` alone isn't enough. `Pair` publishes it only when the manifest created a record or changed the current version (ADR-0008 §3). An app re-paired with the same version, which ADR-0007 §4 allows, would never show as used.
  - A failed exchange changes no code, so it publishes nothing.
- **Expiry is the client's job.** The countdown runs for `expiresAt − createdAt` from when the response arrives (the Designer's spec §4). At zero it shows Expired without asking the hub; a code used in its last second shows as used as soon as the stream's `pairing-codes` message refetches its status.
- **Creating a code never answers 429.** ADR-0007's attempt limit applies to exchanges (`POST /api/v1/pairings`), not to creating codes, which only the operator can do. The spec's 429 row is left out, and its general error row covers every other problem.
- **The created code stays in memory.** Its `id`, `code` and local expiry live in a store per query client in `features/pairing/` (§8), not in the query cache. It isn't a resource the client can refetch, because the hub returns `code` only once.
- **One card everywhere.** Overview, Apps and Settings show the same `PairCard`, the one BORG-438 built for Settings, so a code created on one page shows on the others. Overview and Apps wrap it in `PairingPanel`, which adds its own live region; Apps also passes a Close button and focuses the heading when it opens.

### 7. The bodies move into `spec/`

`hub-api.schema.json` gains:

- `Traffic`, `AppTraffic`, `Series` and `CallFailure` (§1)
- `App.firstSeenAt`, required, and `App.group`, optional (§3)
- `traffic` in `Topic`.

`Token`, `TokenList`, `PairingCode` (whose `code` appears only in the answer that created it) and the `tokens` and `pairing-codes` topics came with BORG-438, and `rules` with BORG-396.

`httpapi`'s golden tests check every new body against the schema, as ADR-0008 §5 requires.

### 8. The dashboard's code: a `features/` folder

Two parts of BORG-404 fit nowhere in ADR-0008 §6's layout:

- `appHealth`, the ranking, the kind labels and the scope union, which Overview and Apps both use. A page can't import another page.
- The pairing card, which fetches data and appears on Overview, Apps and Settings. `ui/` holds only pieces without data.

They go in a new folder:

```text
dashboard/src/features/
├── apps/      appHealth, ranking, kind labels, the scope union, and useAppsView(), which joins the apps, traffic and tokens queries
└── pairing/   PairCard, PairingPanel (the card with its own live region), the shown-code store and the card's text
```

| Folder     | May import                                                     |
| ---------- | -------------------------------------------------------------- |
| `features` | `api`, `live`, `ui`. Never `shell`, `pages` or another feature |
| `pages`    | `api`, `live`, `ui`, `features`                                |

- **What a feature is:** code that reads data and that more than one page needs. A component that only one page uses stays in that page's folder.
- **`features/apps/health.ts` is pure.** An `App`, its `AppTraffic` (or none while traffic loads) and the time go in, and one health state comes out. Its tests cover every row of the Designer's §1 table and each tie-break.
- **The import rules.** ESLint's `dashboardFolders()` gains the `features` row, and ADR-0008 §6's table points here.
- **Query keys:**
  - `["apps"]`
  - `["apps", id, "manifests", version]`: versions never change, so the `apps` topic refreshes it
  - `["traffic"]`
  - `["tokens"]`
  - `["pairing-codes", id]`
- **Relative times** are computed in the browser from the API's timestamps and re-rendered every 15 seconds. That covers "offline 12 min", "paired 3 min ago" and the 24-hour "newly paired" limit. A negative time shows as "just now". A self-hosted hub and its browser usually share a clock, and the pairing countdown already avoids skew where it matters.

### 9. Rules wait for BORG-396, in BORG-446

BORG-396's PR holds only ADR-0010, so `GET /api/v1/rules` doesn't exist yet. BORG-404 neither builds UI against it nor waits for it. BORG-446, blocked by BORG-396 and BORG-404, builds:

- the Active rules card, the app panel's Rules row and Overview's Rules panel
- Focus's connections graph and table
- the Rule lanes view (`AppsRules.dc.html`)

Its read model is settled here, so it needs no ADR of its own:

- **Membership and connections** come from `GET /api/v1/rules`. A rule joins the app in its `on` and the app in its `call`.
  - For app X, the rules whose `call` names X come from apps that send to X.
  - The rules whose `on` names X are calls X makes.
- **The numbers per rule** come from `Traffic`, which gains `rules`: each active rule's `callsPerMinute` and `lastCall` (`outcome`, `at`, `durationMs`), read from the log's `rule` column. It adds the index `calls_by_rule ON calls (rule, started_at) WHERE rule IS NOT NULL`.
- **"↻ retrying"** needs to know whether a delivery is waiting for another attempt. BORG-397 landed first, so `lastCall` carries `retrying` from the start.

As built in BORG-446:

```jsonc
"rules": [ // every rule of the active set, ordered by id; [] when none was applied
  {
    "rule": "invoice-on-order",
    "callsPerMinute": 12.4, // as for an app, over the rule's attempts only
    "lastCall": {           // null when the log has none
      "outcome": "ok",      // any outcome of spec README §7, ok included
      "at": "2026-12-06T15:20:11.002Z",
      "durationMs": 59,     // null when nothing was sent: input_invalid, refused
      "retrying": false,    // its delivery is pending, or sending another attempt
    },
  },
]
```

- `CallActivity` groups by app, rule and minute, so `domain.CallMinute` gains `Rule` ("" for a call made for no rule) and every rule's rate is a sum of the same minutes as its app's. One read, no new window.
- `ReadTx` gains `ActiveRuleCalls`: every rule of the highest revision, by id, with its newest attempt (one seek of `calls_by_rule` per rule; ties go to the higher id and attempt, as `domain` orders them) and whether that attempt's delivery is `pending` or `sending`.
- `domain.ComputeTraffic` takes those rules as its last argument, and `core.Traffic.Read` makes its five reads in one `View`. Migration `0008_calls_by_rule.sql` adds the index.
- `hub-api.schema.json` gains `RuleTraffic` and `RuleCall`, and `Traffic` requires `rules`.
- The `rules` topic is BORG-396's. After an apply, the dashboard joins the new set with the traffic it has; a rule traffic doesn't list yet reads as no calls until the next `traffic`.

So the "matches AppsRules" part of BORG-404's "Done when" moves to BORG-446.

### 10. What stays out

The Designer's §7.3 list holds. "Hidden" means not built: no flags, and no code that can't run yet. The issue that adds each API builds its UI.

| Left out                                                                                | Built by                                                                                                                                                                                 |
| --------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| "+ New rule"                                                                            | the Rules page (P2), as a draft ([ADR-0026 §2](0026-rules-page-drafts-preview-and-read-model.md#2-a-dashboard-edit-is-a-draft-on-the-hub-never-a-live-rule)). In P1, rules come from git |
| Active rules, the Rules panel, the app panel's Rules row, Focus connections, Rule lanes | BORG-446 (§9), built                                                                                                                                                                     |
| Overview's Event stream and the large hub's Live events                                 | BORG-405 ([ADR-0015 §11](0015-events-feed-read-model-activity-and-filters.md#11-the-dashboards-code))                                                                                    |
| "See the failing calls" going to `/events?app=…&status=problems`                        | BORG-405 ([ADR-0015 §11](0015-events-feed-read-model-activity-and-filters.md#11-the-dashboards-code)). Until then it goes to `/apps/{id}`                                                |
| CONTRACT, "contract failing", Run contract test, Contract details                       | the contract checks (P2)                                                                                                                                                                 |

"Calls per minute" replaces the canvas's events, as the Designer proposed. Once BORG-405 has an events read model, the stat can switch back to events.

### 11. Tests

Tests come first, as in ADR-0005 §9.

| Where               | Tests                                                                                                                                                                                                                                                                                                                                                            |
| ------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `domain`            | `ComputeTraffic` with a fixed clock: an attempt exactly at `at − 5 min` is in and one a millisecond earlier is out, for each window; the buckets sum to the window's total; a retried call counts once and stops counting when its latest attempt is `ok`; `lastFailure` is the newest; an app with no records gets zeros and `null`. `Manifest` decodes `group` |
| `store/sqlite`      | Each new read on a seeded log and on an empty one. `LastCallTimes` uses `calls_by_app` (`EXPLAIN QUERY PLAN` shows a search, not a scan). `firstSeenAt` is the smallest `published_at`. Migrating a database made by the previous migration                                                                                                                      |
| `core`              | `Traffic.Read` refuses an app token. The monitor, with a fake clock, publishes `traffic` while the newest attempt is under 61 minutes old, and not after that or on an empty log. The `tokens` and `pairing-codes` publishes are BORG-438's tests                                                                                                                |
| `transport/httpapi` | Golden `GET /api/v1/traffic`, `GET /api/v1/apps` with `group` and `firstSeenAt`, both checked with `validate.HubAPI`                                                                                                                                                                                                                                             |
| `conformance`       | The new `group` fixtures, in both checkers and through the hub's publish                                                                                                                                                                                                                                                                                         |
| `dashboard`         | `appHealth` and the ranking. Number and duration formatting. `useAppsView`'s join. The pairing card on Apps and Overview: its live region, a `pairing-codes` message moving it to Used, and the code kept across pages (its states are BORG-438's tests). axe in both themes                                                                                     |

The Designer's screenshots, keyboard walkthrough and box measurements (spec §8) use ADR-0008 §10's Playwright script.

- **Fixture hubs.** The 8-app and 60-app hubs are fixture bodies that the script serves with `page.route`. P1 can't make a real hub produce traffic before rules exist.
- **The fixtures can't drift.** A unit test checks every fixture body against `hub-api.schema.json`.

### 12. Delivery

One PR, following the squad's rules, with this ADR as its first commit. The Engineer builds on the same branch, in this order of commits:

1. **spec:** `group`, the new bodies and topics, and the fixtures
2. **hub:** `firstSeenAt` and `group` on `App`, the traffic read and its index, and the monitor's `traffic`
3. **dashboard:** `features/`, Overview, Apps, and Settings' pairing card moved to `features/pairing/`

The Designer reviews the dashboard against the spec and the artboards before QA merges it.

## Options considered

- **Traffic on `GET /api/v1/apps`.** One request fewer. But the app list would then change every 5 seconds while there's traffic, and everything that reads it would refetch and re-render with it: the nav count, the palette and every page. Registry data changes rarely and traffic changes all the time. Rejected.
- **Traffic per app (`/apps/{app}/traffic`).** Overview needs every app at once, which would be 60 requests per refresh. Rejected; the client takes one app out of the whole body.
- **`Calls` publishes `traffic` after each commit, with a throttle in `Feed`.** That needs a timer per topic in `Feed`, and the numbers still go stale when traffic stops, because nothing publishes when a window empties. Rejected in favour of the monitor.
- **Traffic in `activity` messages.** ADR-0008 rejected streaming bodies for collections. Traffic is a computed view that is cheap to refetch. Rejected.
- **Counters in memory in `core`.** Faster at high rates, but they are state that has to be seeded at start and kept in line with retention. Deferred until a hub needs them (§1).
- **Groups set by the operator,** through an endpoint or a file in the rules repo that the CLI applies. Either needs storage, an endpoint and a UI or CLI command that nothing designs. Rejected for P1. It can come later as an override.
- **Groups from an id prefix** (`finance-budget` → Finance). It's implicit, and it's wrong for ids whose hyphens don't mark a group. Rejected.
- **Groups by kind only.** P1 apps are almost all `http`, so 60 apps would make one cluster, which doesn't meet "readable at 60 apps". Kept only as the fallback.
- **Scopes on `App`.** That mixes access data into the registry body, and every token change would have to publish `apps`. Rejected; the client joins two lists of at most 60.
- **Polling the code's status every 3 seconds** (the Designer's fallback). One publish does the same job. Rejected.
- **The pairing panel in `ui/`, with each page passing its data in.** Three pages would repeat the create mutation, the status query and the countdown. Rejected for `features/pairing/`.
- **Rules UI now, behind a flag.** That's code that can't run until another issue lands, against an API that can still change in review. Rejected for BORG-446.

## Consequences

- Overview and Apps read five resources: apps, an app's manifest, traffic, tokens and a pairing code. A topic keeps each fresh, and nothing polls.
- While any call happened in the last hour, every open tab that shows traffic refetches it every 5 seconds. An idle hub sends nothing.
- The call log gets a second index, so each recorded attempt writes one more index entry.
- Spec 0.1 gains `group`, and changing an app's group means publishing a new version.
- The dashboard gains `features/` for data-reading code that pages share. ADR-0008 §6 points here.
- BORG-404 no longer covers the AppsRules artboard or the rules parts of Overview and Focus. BORG-446 does.

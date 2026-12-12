# ADR-0031: The WebSocket transport: sessions, the offline hold, keep-alive, the SDK and the Electron example

- **Status:** Accepted
- **Date:** 2026-12-12
- **Issue:** BORG-420

## Context

Desktop apps (Electron, Tauri) usually can't take HTTP calls, so they keep one outbound connection to the hub instead. BORG-420 adds:

- JSON-RPC 2.0 over a WebSocket the app opens to the hub, with the same messages as over HTTPS
- reconnecting with backoff; while the app is offline the hub queues its calls and shows it as offline, not failed
- heartbeats, and a clear online state in the dashboard
- the transport in `@koopla/sdk`, and a small Electron example

It is done when the conformance suite passes over WebSocket, and when an Electron example app that is closed and opened again receives the calls queued meanwhile.

**The PM's decision on the issue:** "offline" is a separate app state from "failed". Calls queued for an offline WebSocket app don't count toward auto-pause.

**What is already fixed elsewhere:**

- **Spec 0.1** already has the `websocket` transport kind, with no fields: "The app opens a WebSocket to the hub and receives calls on that connection" (README §2). README §7 says "A later draft adds how the messages travel over WebSocket." The fixtures `manifests/valid/minimal.json` (a `websocket` app) and `manifests/invalid/transport-websocket-with-url.json` pin the kind. Spec 0.1 was frozen by the v0.1.0 release ([ADR-0003 §2](0003-spec-layout-versioning-and-consumption.md#2-versioning)).
- **[ADR-0005](0005-hub-core-storage-and-registry-api.md):** `domain.TransportWebSocket` exists. Presence is worked out when it is read: online for 90 seconds after contact. The hub's own API stays resource-oriented HTTP, because "desktop apps can make HTTP requests to the hub they already open a WebSocket to".
- **[ADR-0007](0007-hub-authentication-pairing-tokens-and-scopes.md):** `actions:serve` is checked at "WebSocket connect (P4)". The transport authenticates and `core` authorises (§6). Long-lived connections authenticate again at least every 5 seconds, and close when that fails (§7).
- **[ADR-0009](0009-hub-calls-to-apps.md):** callers are kept by transport kind, so `websocket` is additive (§4). `Answer.HTTPStatus` is "0 for a transport without statuses". The adapter checks the protocol and `core` checks the contract. Over HTTPS every request is signed (§8).
- **[ADR-0013](0013-delivery-retries-idempotency-and-the-offline-queue.md):** the offline hold. An app is unreachable while `UnreachedAt` is after `LastSeen`. Its retries wait and spend no attempts, and its first attempts go out one at a time as probes. Any contact releases the hold. It left "presence and delivery over WebSocket (P4)" to this ADR: "A connection makes both simpler, and §5 still holds." Its options reject a long retry schedule because "a desktop app that sleeps overnight would lose its calls".
- **[ADR-0011](0011-js-sdk-public-api.md):** `connect()` makes one attempt and rejects with a typed error. `koopla.json` must have an `http` transport. The SDK sends `POST /heartbeat` every 30 seconds.
- **[ADR-0012](0012-dashboard-read-model-traffic-groups-pairing.md):** `presence.status` decides the health state "offline" (rank 1, drawn as offline). Failing calls in the log decide "failing" (rank 2, drawn as danger). The Events spec shows a pending delivery as "◌ queued" when its app is offline in `["apps"]`.
- **[ADR-0022 §6](0022-auto-pause-paused-queue-and-pinning.md#6-the-paused-queue-and-how-it-fits-the-offline-queue):** "A call failure doesn't pause." Rules pause only on what a manifest declares.

**The problem with ADR-0013 as it stands.** If a WebSocket app went through the offline hold unchanged, every disconnect would cost each app one probe: a first attempt that finds no connection, is recorded as `unreachable`, and makes the app "failing" on Overview. That is the "failed" the issue rules out. The hub doesn't need probes for these apps: it knows exactly when the app connects again.

**Not decided here:** the local daemon (BORG-421), the Python SDK (BORG-422) and `koopla dev` (BORG-423), which all build on this binding. `koopla init` detecting a desktop app. Queueing events in the SDK while the hub is down.

## Decision

### 1. What changes, by package

```text
spec/
├── README.md               §7 "Over WebSocket"; Retries: a websocket app is held while it has no session; §8 the socket route
├── problem-codes.json      + not_websocket (409)
└── hub-api.schema.json     App.presence's description only

hub/internal/
├── domain/                 App.Kind, App.ConnectedAt, Disconnected(), Online() for websocket apps (§4, §5); ErrSessionClosed (§4)
├── core/                   + Sessions (§3, §6); Calls maps ErrSessionClosed to interrupted (§4)
├── store/sqlite/           + migrations/0016_app_sessions.sql; the hold in the due query and the claim (§4)
└── transport/
    ├── callmsg/            new: the call messages, moved out of jsonrpc so both transports share them (§6)
    ├── jsonrpc/            uses callmsg; nothing else changes
    ├── websocket/          new: core.Caller for websocket apps, and the sessions (§2, §3, §6)
    └── httpapi/            GET /api/v1/apps/{app}/socket: authenticates, admits, hands over (§6)

sdk-js/                     websocket apps, the connection state (§7)
cli/                        koopla pair: KOOPLA_APP_URL only for http manifests (§7)
examples/notifier/          new: the Electron example (§9)
e2e/                        test/desktop.test.ts: the second "done when" (§10)
site/                       docs/desktop-apps.md, and the pages that said "in 0.2" (§11)
```

No new queue. Deliveries stay the queue (ADR-0013), and the dispatcher, the claim, the backoff, expiry, pauses and replay don't change. One new Go dependency, `github.com/coder/websocket` (ISC), imported only by `transport/websocket` (depguard).

### 2. The wire: README §7, "Over WebSocket"

**Opening a session.** The app opens a WebSocket to `GET /api/v1/apps/{app}/socket` on its hub: `ws://` for an `http://` hub, `wss://` for an `https://` one.

- It sends its own token as `Authorization: Bearer <token>`, and offers the subprotocol `koopla.v1`.
- Only an app token for `{app}` with `actions:serve` opens a session. The app's current manifest must have the `websocket` transport.
- The hub refuses an upgrade with a problem, before upgrading:

  | Status | `code`            | When                                                                                       |
  | ------ | ----------------- | ------------------------------------------------------------------------------------------ |
  | `401`  | `unauthenticated` | no token, or one the hub doesn't accept                                                    |
  | `403`  | `forbidden`       | the operator, a CI token, another app's token, or a token without `actions:serve`          |
  | `404`  | `app_not_found`   | the hub has no such app                                                                    |
  | `409`  | `not_websocket`   | **new.** The app's current manifest has another transport, so the hub doesn't call it here |

- A client that doesn't offer `koopla.v1` is accepted and then closed with `1002`. A browser `Origin` that isn't the hub's own host is refused, which is the library's default.

**Messages.** Each message is one text frame holding one JSON-RPC message, at most 1 MiB, in either direction.

- **Calls.** The hub sends each call request with exactly the bytes it would `POST` over HTTPS. The app answers on the same connection with the request's `id`. Answers may come in any order, and several calls can be in flight on one connection.
- **No signatures.** Requests over WebSocket aren't signed: a frame has no headers, and only the hub can send on a connection that the app opened to its hub's URL with its token. It uses TLS whenever the hub's URL is `https://`. An app whose hub URL is `http://` off loopback trusts its network for calls, as it already does for its token, its heartbeat and its events. The SDK fetches no call keys for a `websocket` app.
- **Keep-alive.** The app sends `{"jsonrpc":"2.0","id":"<string>","method":"ping"}` every 30 seconds. The hub answers `{"jsonrpc":"2.0","id":"<same>","result":{}}` at once. Each direction has one kind of request: what the app sends is a keep-alive, and what the hub sends is always a call, even to an action named `ping`. Any other request from the app is answered with `-32601`.
- **Which call a frame answers.**
  - A response whose `id` is a string is the answer to the call in flight with that id on this connection. With no such call, for example after the call timed out, it is logged and dropped.
  - A frame with no readable string `id` (`null`, a number, missing, or not JSON) answers the connection's only call in flight, when exactly one is in flight. That is where spec §7's `"id": null` error lands. With none or several, it is logged and dropped.
  - Once a frame is attributed, it is checked exactly as an HTTPS body is (ADR-0009 §4): a result, an error, or a `bad_response` with the checker's problems.

**Liveness.** Contact flows in both directions, so each side notices a dead connection without relying on the other:

| Timer                           | Value                                          | Who                                                                                              |
| ------------------------------- | ---------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| App sends `ping`                | every 30 s                                     | the app (MUST send a frame at least every 30 s)                                                  |
| Hub closes a silent connection  | 60 s with no frame from the app                | the hub: close code `4008`                                                                       |
| App gives up on a ping          | 10 s without its answer                        | the app: closes and reconnects (SHOULD)                                                          |
| App reconnects                  | 1 s, doubling to 60 s, times a random 0.5 to 1 | the app (SHOULD)                                                                                 |
| Hub checks the credential again | every 5 s                                      | the hub (ADR-0007 §7)                                                                            |
| Hub writes contact (`LastSeen`) | at most once every 25 s per app                | the hub, on any frame                                                                            |
| Hub sees the app gone           | at once on a close; at most 60 s otherwise     | a quit or a crash closes the TCP connection; a laptop that sleeps or loses its network is silent |

The ping is the app's, and JSON-RPC's, rather than the protocol's ping frame. The standard `WebSocket` API in browsers, Node and Electron answers protocol pings itself, but doesn't let the app send one or see one. So without an app-level ping, an app that woke from sleep would think it was still connected while the hub had already dropped it, and nothing would ever reconnect it. The ping is MCP's `ping`, so it is plain JSON-RPC 2.0.

**Close codes.**

| Code   | From | Means                                                                                          | The SDK                       |
| ------ | ---- | ---------------------------------------------------------------------------------------------- | ----------------------------- |
| `1000` | app  | the app closed it (`close()`)                                                                  | n/a                           |
| `1001` | hub  | the hub is stopping                                                                            | reconnects                    |
| `1002` | hub  | no `koopla.v1` subprotocol                                                                     | reconnects, logs an error     |
| `1003` | hub  | a binary frame                                                                                 | reconnects, logs an error     |
| `1009` | hub  | a frame over 1 MiB                                                                             | reconnects, logs an error     |
| `1011` | hub  | the hub failed to record the session (a store error)                                           | reconnects                    |
| `4001` | hub  | the token no longer authenticates: revoked, or the hub was reset                               | stops: `UnauthenticatedError` |
| `4003` | hub  | the session is no longer allowed: the scope is gone, or the current manifest isn't `websocket` | stops: `ForbiddenError`       |
| `4008` | hub  | no frame for 60 s                                                                              | reconnects                    |
| `4009` | hub  | replaced: the app opened a ninth session, and this was the oldest                              | reconnects                    |

**What a closed connection means for a call.** A call already sent on a connection that closes before its answer may have run. It ends as `interrupted` (§4), which ADR-0013 retries only for idempotent actions. A call that was never written goes out later, once the app is connected again.

### 3. Sessions in the hub

A **session** is one open, admitted WebSocket. The hub keeps its sessions in memory, in `transport/websocket`. The store keeps only what the dispatcher and the API read: whether the app has a session (§4).

```mermaid
stateDiagram-v2
  [*] --> admitted: GET …/socket, authenticated and admitted (httpapi, core.Sessions.Admit)
  admitted --> open: upgraded, koopla.v1, Sessions.Opened committed
  admitted --> [*]: upgrade or Opened failed (1002, 1011)
  open --> open: frames, a check every 5 s, contact at most every 25 s
  open --> closed: app closes, connection lost, 60 s silent (4008), check fails (4001, 4003), replaced (4009), hub stops (1001)
  closed --> [*]: its calls in flight end as interrupted, and the app's last session runs Sessions.Closed
```

- **Admission** is `core.Sessions.Admit(ctx, who, app)`, one `View`. It requires an app principal acting for `app` with `actions:serve`, an existing app, and a current manifest of kind `websocket`.
  - **The operator is refused,** although it passes every other check (ADR-0007 §5). A session receives an app's calls, which only that app should get. And the operator's dashboard session is a cookie, which a browser sends with any WebSocket upgrade, even from another site's page: refusing the operator rules out cross-site WebSocket hijacking whatever the `Origin` check does.
  - Whether the app may receive calls at all is still `Calls`' check on every attempt: an active token with `actions:serve` (ADR-0009 §5).
- **Opened** (`Sessions.Opened(ctx, who, app)`, one `Update`) runs after the upgrade. It runs Admit's checks again, sets `ConnectedAt` if it is zero, and moves `LastSeen` to `max(now, UnreachedAt)`. After the commit it publishes `apps` if the app came online, and wakes the dispatcher if the app had been held. If its checks fail, the hub closes with `4001` or `4003`. If the store fails, it closes with `1011`.
- **Checking again.** `httpapi` hands the session a closure that authenticates the same secret again and admits again. The session runs it every 5 seconds (ADR-0007 §7), and closes with `4001` when authentication fails or `4003` when admission does. The adapter never sees the secret.
- **Contact.** Any frame from the app is contact. `Sessions.Seen(ctx, who, app)` is the heartbeat's step: it moves `LastSeen`, and releases an `UnreachedAt` hold (§4). The adapter calls it at most once every 25 seconds per app.
- **Several sessions per app,** up to 8. The newest open session takes each new call. Opening a ninth closes the oldest with `4009`. Two copies of an app (two machines, or a dev reload that hasn't closed the old one) then both stay connected, rather than evicting each other in a loop.
- **Closed** (`Sessions.Closed(ctx, who, app, lastFrame)`, one `Update`) runs when an app's last session ends. It clears `ConnectedAt` and moves `LastSeen` to `max(LastSeen, lastFrame)`, so "offline 12 min" counts from the last thing the app sent. After the commit it publishes `apps`.
- **Order.** The adapter keeps a lock per app around adding or removing a session and its `Opened` or `Closed`, so an app's writes commit in the order its sessions opened and closed.
- **Restart.** No session survives the process. `cmd` runs `Sessions.Reset(ctx)` before it serves: one `Update` that clears every `ConnectedAt`. A hub that crashed then shows its desktop apps offline, and holds their calls, until each one connects again.
- **Shutdown.** Sessions stay open while the dispatcher drains (ADR-0013 §7), so calls in flight are answered. Then the adapter closes every session with `1001`, and each app's `Closed` commits before the store closes. `http.Server.Shutdown` doesn't track hijacked connections, so `cmd` calls the adapter's `Close` itself, after the dispatcher has stopped.
- **No audit entries.** A desktop app connects and disconnects every time its laptop sleeps. Presence shows it, and the log would fill with noise.
- **Logs.** Each open and close is one `Info` line with the app, a session id and the close code. A dropped frame is one `Warn` line with the app and the reason, never the frame and never the token (ADR-0007 §10).

> [ADR-0035 §5](0035-team-hub-link-linked-apps-link-credential-and-dropped-links.md#5-events-go-up-calls-come-down): `Admit` also admits a link principal for an app it acts for (`<link>--<app>`). A linked daemon holds one session per shared app, open while the local app is online.

### 4. Reachability: the offline hold for websocket apps

**A websocket app is reachable exactly while it has a session.** That is a second hold beside ADR-0013's:

|                         | `UnreachedAt` hold (ADR-0013 §5)           | Session hold (here)                                         |
| ----------------------- | ------------------------------------------ | ----------------------------------------------------------- |
| Applies to              | any app whose last attempt didn't reach it | a `websocket` app with no session                           |
| Holds                   | retries; first attempts go one at a time   | **everything, first attempts included: no probes**          |
| Released by             | any contact                                | a session opening (`Opened`), and nothing else              |
| Spends attempts         | no                                         | no                                                          |
| Expires                 | 72 h after the event                       | the same clock                                              |
| Read by `DueDeliveries` | never: the partial indexes skip it         | never: the same partial indexes, behind the same app filter |

They compose. A connected app whose write fails gets an `unreachable` record and the `UnreachedAt` hold, and its next ping releases it. A paused rule's deliveries stay `paused` whatever the app does (ADR-0022 §6).

**Why the session decides, and contact doesn't.** The SDK publishes its manifest over HTTPS before it opens the socket, on every connect. A desktop app may also publish events while its socket is down. Each of those is contact. If contact released the hold, the dispatcher would send into the gap before the socket opened, and get an `unreachable` record: the "failed" the PM ruled out. So for a websocket app, contact still moves `LastSeen`, for presence's `lastSeenAt`, but only `Opened` releases the session hold.

**Domain.**

```go
type App struct {
	// …
	// Kind is the current manifest's transport kind. The store keeps it
	// with the app so the hold can read it.
	Kind TransportKind
	// ConnectedAt is when the app's open sessions began. It is zero while
	// it has none.
	ConnectedAt time.Time
}

// Disconnected reports whether the app is a websocket app with no session.
// The store holds all of its deliveries while it is (ADR-0031 §4).
func (a App) Disconnected() bool {
	return a.Kind == TransportWebSocket && a.ConnectedAt.IsZero()
}
```

- The shared publish step (`core.publishHolds`) sets `Kind` from the manifest it makes current. `Registry.Publish`, `Access.Pair` and MCP syncs all go through it.
- `ErrSessionClosed` is a new sentinel. The websocket caller returns it, wrapped, when a call's session closed after the call was written. `Calls` records `interrupted`, with the detail "the app's session closed after the call was sent". It doesn't mark the app unreached (ADR-0013 §3's last column), because the session's close already holds it. ADR-0009 §4's error table gains the row.

**Storage.** `migrations/0016_app_sessions.sql`:

```sql
ALTER TABLE apps ADD COLUMN kind TEXT NOT NULL DEFAULT 'http'
  CHECK (kind IN ('http', 'websocket', 'mcp'));
ALTER TABLE apps ADD COLUMN connected_at INTEGER;  -- Unix ms; NULL while the app has no session

UPDATE apps SET kind = (
  SELECT json_extract(m.document, '$.transport.kind') FROM manifests m
  WHERE m.app = apps.app AND m.version = apps.current_version);
```

- `dueQuery` and `ClaimDelivery`'s re-check gain one condition on the app, in both branches: `AND (a.kind <> 'websocket' OR a.connected_at IS NOT NULL)`. A disconnected websocket app gets neither its due deliveries nor a probe. `apps` stays the outer loop, so its held deliveries are never scanned, and the store test checks the plan as it does today.
- `Tx` gains `ClearSessions(ctx) error` for `Reset`. `PutApp` and `App` carry `kind` and `connected_at`.

**The race that's left.** A session can close between a claim and the write. The caller then finds no session, or its write fails, and returns `*domain.UnreachableError`: nothing was sent, so the delivery is retried and the app gets an `UnreachedAt` hold. This is rare, and it is the only way a websocket app gets an `unreachable` record.

### 5. Presence, the dashboard and auto-pause

**Presence.** `(App).Online(now)` for a websocket app is "has a session, and was seen in the last 90 seconds". For every other kind it is unchanged.

```go
func (a App) Online(now time.Time) bool {
	seen := now.Sub(a.LastSeen) < PresenceTimeout
	if a.Kind == TransportWebSocket {
		return !a.ConnectedAt.IsZero() && seen
	}
	return seen
}
```

- **Online and offline flip at once.** `Opened` and `Closed` publish `apps` after their commit, so the dashboard refetches within a second. The `Monitor`'s 5-second check stays as the net (ADR-0008 §4).
- **The 90 seconds are a second net.** Pings write contact every 25 to 30 seconds. If a `Closed` write ever failed, presence still turns offline within 90 seconds, and the next restart's `Reset` clears the stored flag.
- **`lastSeenAt`** is the last frame, the last ping or the open, so "offline 12 min" is accurate to 25 seconds.
- `hub-api.schema.json` changes only the description of `App.presence`: an `http` or `mcp` app is online until 90 seconds after `lastSeenAt`, and a `websocket` app while it has a session. `status` keeps its two values.

**Offline is not failed.** This is the PM's decision, and it holds by construction:

- While a websocket app is disconnected, the hub makes **no attempt** to it. Its deliveries stay `pending` with their attempts unchanged, and there is no call record.
- So `Traffic.failingCalls` doesn't count them (ADR-0012 §1). The app's health is "offline", never "failing". The Events page shows each held delivery as "◌ queued" with "target offline · queued", because its app is offline in `["apps"]`.
- **Auto-pause doesn't count them,** because it counts no calls at all: rules pause only on a manifest's breaking change (ADR-0022 §6). This ADR keeps that as an invariant. Anything that later pauses or alerts on failures counts call records, never held deliveries. A `core` test holds 100 deliveries for a disconnected app and checks that there is no call record, no failing call and no pause.
- When the app connects, each held delivery goes out as **attempt 1**, oldest due first.
- A held delivery still expires 72 hours after its event (ADR-0013 §5). It is then `failed` with `expired`, and can be replayed for the rest of the event's 7 days. A desktop app that stays closed for a long weekend loses nothing that a replay can't bring back.

**The dashboard needs no code change.** Every page reads presence from `["apps"]` and failing calls from `["traffic"]`, and both are now right for desktop apps. `KIND_LABEL` ("desktop app") and `connectedVia` ("WebSocket, dials out") already exist. The Designer reviews the PR from screenshots beside the artboards:

- a desktop app online on Overview and Apps
- the same app offline, with two calls held: health "offline 1 min", not "failing", and the Events rows "◌ queued"
- the app back online, with both calls delivered on the first try

**Needs attention.** An offline desktop app keeps rank 1 and stays in Overview's Needs attention, as every offline app does. With calls held, someone does need to open it. If daily use shows that routinely closed desktop apps are noise there, an "expected offline" setting can come later. That is a Designer and PM call, not a hub change.

### 6. The hub's packages

```mermaid
flowchart LR
  app["desktop app"] -- "GET …/socket, Bearer" --> httpapi["transport/httpapi"]
  httpapi -- "Admit" --> sessions["core.Sessions"]
  httpapi -- "ServeSocket(w, r, who, app, recheck)" --> ws["transport/websocket"]
  ws -- "Opened, Seen, Closed" --> sessions
  calls["core.Calls"] -- "Caller port (websocket)" --> ws
  ws -- "frames" --> app
  ws --> callmsg["transport/callmsg"]
  jsonrpc["transport/jsonrpc"] --> callmsg
```

- **`transport/httpapi` owns the route,** because authentication (ADR-0007 §6) and every problem (`newProblem`, checked by `TestProblemCodesAreInTheCatalogue`) live there.
  - `GET /api/v1/apps/{app}/socket` authenticates as every route does, calls `Sessions.Admit`, and maps its errors to the problems in §2.
  - Then it calls `Config.Sockets.ServeSocket(w, r, who, app, recheck)`. `Sockets` is an interface `httpapi` declares, using only standard-library, `domain` and `core` types. `cmd` passes the websocket adapter, which satisfies it without importing `httpapi`. When `Sockets` is nil, the route answers `404 not_found`.
  - `recheck` authenticates the request's secret again with `Access.Authenticate`, then calls `Admit`.
  - The route isn't public: ADR-0007 §6's list doesn't change.
- **`transport/websocket` owns the sessions.** It is `core.Caller` for `websocket` apps (`Send`), and `ServeSocket` (accept, read loop, timers, close). Its `Close` closes every session with `1001`. It is the only package that imports `github.com/coder/websocket`. `Options` takes the `Sessions` methods it calls, the clock, the logger, and the limits, so tests can shorten them.
  - **`Send`** takes the app's newest session. It encodes the request with `callmsg`, registers the call id on the session, writes the frame with `ctx`, and waits for whichever comes first:
    - the answer, read with `callmsg`, with `HTTPStatus` 0
    - `ctx` ending: `Calls` tells `timeout` from `interrupted` as it does today
    - the session closing: `ErrSessionClosed`
  - No session, or a failed write, is `*domain.UnreachableError`.
- **`transport/callmsg` is new:** `jsonrpc`'s `requestBody`, `answer` and `errorCode` moved as they are, with their tests. It imports only `domain` and `spec/validate`. Both transports send and read exactly the same messages, so the protocol check has one copy. The depguard rule that keeps transports apart gains this one shared package.
- **`core.Sessions`** is the use case: `Admit`, `Opened`, `Seen`, `Closed` and `Reset`. It takes `who` and checks it first, like every use case. It takes `core.Hooks` to wake the dispatcher, and the `Feed` to publish `apps`. `Reset` takes no principal, like `EnsureOperator`, because only `cmd` calls it at start.
- **`cmd`** builds the adapter, adds it to the callers as `domain.TransportWebSocket`, passes it to `httpapi` as `Sockets`, runs `Reset` before serving, and closes the adapter after the dispatcher has drained and before the store closes (§3).
- **The library** is `github.com/coder/websocket`: ISC, small, context-aware, and maintained. It sets read limits, accepts subprotocols, and checks `Origin` by default.

### 7. The JS SDK

**The API addition** (`src/index.ts`, beside ADR-0011 §1):

```ts
export type ConnectionState =
  "idle" | "connecting" | "online" | "offline" | "closed";

export interface App {
  // …ADR-0011
  /** Where the app's connection to its hub stands. */
  readonly connection: ConnectionState;
  /**
   * Calls listener on every change of `connection`, with the error behind
   * "offline" or "closed". Returns a function that removes the listener.
   */
  onConnection(
    listener: (state: ConnectionState, error?: KooplaError) => void,
  ): () => void;
}
```

| State        | An `http` app                                             | A `websocket` app                                                          |
| ------------ | --------------------------------------------------------- | -------------------------------------------------------------------------- |
| `idle`       | before the first `connect()`, call or publish             | before `connect()`                                                         |
| `connecting` | an attempt is running (ADR-0011 §4)                       | an attempt is running: publish, then open the socket                       |
| `online`     | the last attempt succeeded                                | the socket is open                                                         |
| `offline`    | the last attempt failed; the next call or publish retries | the socket closed or the attempt failed; the SDK retries after its backoff |
| `closed`     | `close()`                                                 | `close()`, or a fatal error (below), which stops the retries               |

- **The rest of the API doesn't change.** The transport comes from `koopla.json`, as the contract does (ADR-0011 §2). `koopla({ name })`, `action`, `event`, `publish`, `connect` and `close` work for both kinds. A desktop app never mounts `app.fetch`.
- **No new error class.** Each state's error is one of ADR-0011 §7's.

**`connect()` for a websocket app:**

1. Lock the declarations, load and check `koopla.json`, and match the names, as ADR-0011 §4 steps 1 to 3. The transport may now be `http` or `websocket`.
2. Publish the manifest over HTTPS. This step gives every typed error: a revoked token is `401` here, a missing scope `403`, and a changed document `409 version_conflict`. A failed WebSocket handshake exposes no status to the standard API, so the SDK can't learn these from the socket.
3. Open `{hub}/api/v1/apps/{app}/socket` with `Authorization` and `koopla.v1`.

Steps 2 and 3 run again on every reconnect. The publish is idempotent, and it repairs a hub whose database was reset.

- **The first attempt settles the promise,** as in ADR-0011: `connect()` resolves when the socket opens, and rejects with the typed error otherwise.
- **From then on the SDK keeps the app connected until `close()`.** After a retryable failure, including the first, it tries again after a backoff of 1 s doubling to 60 s, times a random 0.5 to 1. The count resets once a session has answered a ping. An app that must start while its hub is down writes `app.connect().catch(log)`, as ADR-0011 already advises, and comes online when the hub does.
- **Fatal errors stop the retries,** with `connection` `closed`: `ConfigError`, `ManifestInvalidError`, `ManifestMismatchError`, `VersionConflictError`, `UnauthenticatedError` and `ForbiddenError`, whether from the publish or as close codes `4001` and `4003`. Everything else retries: `HubUnreachableError`, `HubError`, a failed handshake and every other close code.
- **The keep-alive** follows §2. A `websocket` app sends no `POST /heartbeat`: the session replaces it.
- **Serving.** A call frame goes through the same steps as `app.fetch`'s steps 5 to 11 (ADR-0011 §5): parse, `checkCall`, the replay cache, the action, the contract and code schemas, the handler, the output check. The HTTP-only steps 1 to 4 (method, connection, body size, signature) don't apply. The answer goes on the socket the request came on. If that socket has closed, the answer is dropped with a warning, and the hub has already recorded `interrupted`. A replayed `(id, attempt)` is dropped with a warning: there is no `409` to send.
- **`publish`** stays one HTTPS attempt (ADR-0011 §6). It doesn't wait for the socket, which carries only calls.
- **`url` and `KOOPLA_APP_URL`** apply to `http` manifests only. A `websocket` manifest has no URL, and adding one would make it invalid. If either is set, the SDK logs one warning and ignores it.
- **`close()`** stops the timers and closes the socket with `1000` at once. Handlers still running finish, and their answers are dropped.
- **Runtimes.** The SDK uses `globalThis.WebSocket` and passes `headers`. That works on Node 22.4 and later (checked on 22.4, 22.12, 22.14, 22.16, 22.17, 22.22 and 24.18), and so in Electron's main process. Another runtime needs a global `WebSocket` whose constructor takes `headers`. When there is no global `WebSocket`, `connect()` fails with a `ConfigError` whose `setting` is `transport`. **The token stays in the main process:** a renderer is a web page, and browsers can't send the header anyway. There is no new runtime dependency. Dev dependencies gain `ws`, for the fake hub's socket.
- **Files.** `src/call.ts` takes steps 5 to 11 out of `serve.ts`, and both paths call it. `src/socket.ts` holds one session: opening, frames, pings and close codes. `src/app.ts` keeps the state machine and the backoff. `src/manifest.ts` accepts `websocket`.

**The CLI.** `koopla pair` applies `KOOPLA_APP_URL` to `http` manifests only, as the SDK does, so both publish the same document. `koopla init` still writes `http` on a first run. A desktop app sets `"transport": { "kind": "websocket" }` once, and re-runs keep it (`manifest/merge.ts`). Detecting Electron or Tauri is a later issue.

### 8. The spec, and spec versions after 0.1

- **README §7** gains "Over WebSocket": §2's handshake, messages, keep-alive, attribution and close codes, in the spec's own words. It replaces "A later draft adds how the messages travel over WebSocket".
- **README §7, "Retries"** gains one bullet: a `websocket` app is reachable while it has a connection open, and the hub sends it nothing, not even a first attempt, while it has none.
- **README §8** lists the socket route and its `409 not_websocket`.
- **`problem-codes.json`** gains `not_websocket` (hub, 409): "The app's current manifest has another transport, so it can't open a WebSocket session." The site makes its error page from the catalogue (ADR-0028 §6).
- **`hub-api.schema.json`** changes `App.presence`'s description only. No body, schema rule or fixture changes, so neither checker changes.

**This goes into 0.1 in place, and ADR-0003 §2 says when that is allowed.** A spec version is the version of the documents that a manifest's `koopla` field names: the manifest, call, event and rule schemas, and the verdict of every fixture. It doesn't version the hub's API or how messages travel.

- A change that keeps every document schema rule and every fixture's verdict is made to the current spec in place, and its PR's changelog names it. Examples are a hub API route, a problem code, a binding the spec left to a later draft, or a description.
- Anything else is still a new spec version.
- ADR-0003 §2 and ADR-0028's consequence on problem codes are amended in this ADR's commit.

The other way was spec 0.2. Every desktop app would then publish `koopla: "0.2"` for a transport that 0.1 already declares. And the hub, both checkers, the SDK and the CLI would need to read two versions, for a change to no document at all. That machinery belongs to the first change that alters a document.

### 9. The Electron example: `examples/notifier`

A small desktop app that shows a notification for each paid order in the shop: web to desktop through the hub.

```text
examples/notifier/
├── AGENTS.md, CLAUDE.md, package.json   @koopla-examples/notifier; electron as a dev dependency, pinned
├── koopla.json                          notifier@1.0.0, transport websocket, show_notification
├── rules/notify-on-order.yaml           on shop.order.paid → notifier.show_notification
├── src/koopla.ts                        the SDK wiring, with no Electron import: the action, connect, the state
├── src/main.ts                          Electron's main process: the window, the OS notification, quitting
├── src/preload.ts, index.html           the window: the connection state and the notifications received
└── test/                                the handler, without Electron (vitest)
```

- **`show_notification`** takes `{ title, body }` and returns `{ shown }`. It is `idempotent: true`: the handler de-duplicates on `call.id`.
- **`src/koopla.ts`** passes `manifest` (imported `koopla.json`), because a packaged app's working directory isn't its folder. It forwards `onConnection` to the window. When `NOTIFIER_OUTBOX` is set, it appends each call as one JSON line (`id`, `attempt`, input), for the end-to-end test, as the mailer's outbox does.
- **`src/main.ts`** loads `.env.local` with `process.loadEnvFile` when the file exists. It quits when its window closes, on every platform, so "closed" means closed. It calls `close()` on `before-quit`.
- **The window** uses `contextIsolation` and no `nodeIntegration`. The renderer never sees the token. It uses plain CSS, because examples can't import `@koopla/design` (examples/AGENTS.md), and the Designer reviews it from a screenshot, as for the shop's page.
- **The rule lives in the example's folder,** not `examples/rules/`. The quickstart applies that folder, and would refuse a rule that calls an app it never pairs.
- The Electron release it pins must bundle Node 22.4 or later. Its binary is allowed to install in `pnpm-workspace.yaml`'s build-script allowlist.

### 10. Conformance over WebSocket, and the tests

**"The conformance suite passes over WebSocket"** means the `calls` fixtures run through each side's WebSocket path, beside the HTTPS run that stays. The other kinds don't depend on the transport, and `signatures` are HTTPS-only.

- **Hub:** `hub/internal/conformance` gains `TestHubOverWebSocket`, which calls `conformance.Run(t, conformance.Subject{Call: receiveCallOverSocket(checker.Call)})`. Each response fixture is the answer a test app sends on a real session to one call from the adapter's real `Send`. A valid fixture must come back as an `Answer`, `error-null-id.json` included, through the one-call-in-flight rule. An invalid one must come back as a `*BadResponseError` that unwraps to its problems. Request fixtures stay on the checker, as they do over HTTPS (ADR-0009 §9): the hub never reads a call request. A `ping` isn't a call.
- **SDK:** `sdk-js/test/conformance/conformance.test.ts` gains a second run with a `call` subject that sends each request fixture from the fake hub's socket. It returns the `-32600`'s `data.problems`, or none.
- Both live in the existing conformance targets, so `make conformance` and CI's `conformance` job run them with no new job.

**Tests come first,** as in ADR-0005 §9:

| Where                 | Tests                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `domain`              | `Online` for a websocket app: connected, not connected, connected but seen 90 s ago; unchanged for `http` and `mcp`. `Disconnected` for each kind                                                                                                                                                                                                                                                                                                                                                                                     |
| `store/sqlite`        | Migrating from `0015`: `kind` filled from each app's current manifest, for all three kinds. A disconnected websocket app's first attempts and retries are never due, with no probe. A connected one is held only as ADR-0013 says. The plan still reaches deliveries only through the indexes. The claim keeps the session hold. `ClearSessions`                                                                                                                                                                                      |
| `core`                | `Admit` for each refusal in §2 (the operator, CI, another app, no `actions:serve`, unknown, `http`). `Opened` wakes the dispatcher and publishes `apps` only on a change. `Closed` and `Reset`. **The PM's decision:** 100 deliveries for a disconnected app produce no claim, no call record, no failing call and no pause, and `Opened` sends each as attempt 1. Expiry at 72 h still applies. `Calls` records `ErrSessionClosed` as `interrupted`, with its detail, and doesn't mark the app unreached                             |
| `transport/callmsg`   | `jsonrpc`'s request and response tests, moved                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `transport/websocket` | With a Go client: the subprotocol (`1002` without it); attribution by id, and with `null` with one and with two calls in flight; a late answer dropped; `ping` answered; another method gets `-32601`; binary gets `1003`; over 1 MiB gets `1009`; 60 s of silence gets `4008`; the recheck's two failures get `4001` and `4003`; a ninth session closes the oldest with `4009`; the newest takes calls; a close mid-call gives `ErrSessionClosed`; no session gives `UnreachableError`; `Close` sends `1001` and each app's `Closed` |
| `transport/httpapi`   | The socket route: each problem in §2, before any upgrade; a good request reaches `ServeSocket` with its principal; `recheck` fails after the token is revoked. The catalogue test sees `not_websocket`                                                                                                                                                                                                                                                                                                                                |
| end to end (Go)       | In `transport/websocket` (package `websocket_test`): `core` on SQLite with the real adapter and a Go app. **Offline:** the app is disconnected, an event is published, nothing is sent, there is no call record, and the app is offline. It connects, and the call arrives as attempt 1 and is delivered. **Restart:** the hub stops with a session open, and a new hub on the same file shows the app offline until it reconnects, then delivers                                                                                     |
| `cmd/koopla-hub`      | `Reset` runs before serving. On shutdown, a call in flight on a session is answered before the sessions close with `1001`                                                                                                                                                                                                                                                                                                                                                                                                             |
| `sdk-js`              | The handshake's header and subprotocol. Call frames served through `call.ts`, answered on their own socket. A ping every 30 s, and a reconnect after 10 s without its answer. The backoff, under fake timers. Each close code to its state and error. Fatal errors stop. The publish runs on every attempt. The states and the listener, for both kinds. No `POST /heartbeat` for websocket. `ConfigError` with no global `WebSocket`                                                                                                 |
| `cli`                 | `koopla pair` leaves a websocket manifest's transport alone when `KOOPLA_APP_URL` is set                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `examples/notifier`   | The handler: de-duplication by `call.id`, and the outbox lines                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `e2e`                 | `test/desktop.test.ts`, below                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |

**The second "done when": `e2e/test/desktop.test.ts`,** on real processes, with `src/hub.ts` as it is:

1. Start the hub. Publish the shop's manifest as the operator, pair the notifier with `koopla pair` on a copy of its `koopla.json`, and apply `examples/notifier/rules`.
2. Start the notifier's Electron build with `KOOPLA_HUB`, `KOOPLA_TOKEN` and `NOTIFIER_OUTBOX`. Wait until `GET /api/v1/apps/notifier` is online.
3. Publish `order.paid`. The outbox gets one line, with attempt 1.
4. Quit the notifier, and wait until the app is offline.
5. Publish two more `order.paid` events. Their deliveries are `pending` with no attempts, the call log has nothing for them, `GET /api/v1/traffic` shows no failing call for the notifier, and the rule is running (`GET /api/v1/rules/state`).
6. Start the notifier again. Both calls reach the outbox, each with attempt 1, and both deliveries are `delivered`.

- On Linux, `e2e/src/notifier.ts` runs Electron under `xvfb-run -a` with `--no-sandbox`, as CI's `ubuntu-latest` needs. On macOS it runs Electron as it is. `make e2e` builds the notifier first.
- The test reaches the notifier only as a process and through its outbox, and the hub only over HTTP (e2e/AGENTS.md).

### 11. Delivery

One PR, following the squad's rules, with this ADR as its first commit, and the amendments to ADR-0003 §2 and ADR-0028 in the same commit. The Engineer builds on the same branch, in this order of commits:

1. **spec:** README §7 and §8, `not_websocket`, and the presence description
2. **hub:** `callmsg`; the migration, the domain and the store; `core.Sessions` and `Calls`; `transport/websocket`; the route; `cmd`; conformance over WebSocket
3. **sdk-js and cli:** §7
4. **examples and e2e:** §9 and §10's end-to-end test, and the CI changes they need
5. **docs:**
   - a new `site/src/content/docs/desktop-apps.md`, beside `web-apps.md`, which the Docs artboard's "Desktop apps: Connect apps that dial out" links to
   - `manifest.md`'s `websocket` row and `index.md`'s line, which say "in 0.2"
   - `hub-api.md`'s socket route
   - the `AGENTS.md` files of the root, `hub/`, `sdk-js/`, `examples/` and `e2e/`
   - pointer lines in the older ADRs: ADR-0005 §2, ADR-0007 §5 and §7, ADR-0009 §1 and §4, ADR-0011 §1 and §4, ADR-0012 §3 and ADR-0013 §5

The Designer reviews §5's screenshots, the docs page and the example's window before QA merges. The PR's `## Changelog` names the binding, the new problem code and the SDK's `connection`.

## Options considered

**The connection**

- **Server-sent events for calls, with answers sent by `POST`.** Two channels, and every answer is a new request that must find the call again. The spec already names WebSocket. Rejected.
- **The app long-polls for calls.** Every idle app holds a request open, and each answer is a second request. Rejected for the same reasons.
- **One session per app, the newest replacing the older.** Two running copies would evict each other, or the older one would go silent. Rejected for up to 8, with the newest taking calls.

**Authentication**

- **The token in the query string.** URLs end up in proxy and access logs, and ADR-0007 keeps secrets out of URLs. Rejected.
- **The token in `Sec-WebSocket-Protocol`,** which browsers can send. It works around a limit that only applies to browsers, where the token must not be anyway. Rejected for the `Authorization` header, which every runtime the SDK supports sends (checked on Node 22.4 to 24.18).
- **Authenticating with the first message.** An unauthenticated socket holds resources until it speaks, and the problems of §2 couldn't be HTTP problems. Rejected.
- **A short-lived ticket from a new endpoint.** That is a second request and a new secret, for no gain over the header. Rejected.
- **Letting the operator open sessions.** Its dashboard cookie travels with any cross-site WebSocket upgrade. Rejected (§3).
- **Signing each call over WebSocket.** A frame has no headers, so the signature would have to go into `call.schema.json`. The connection is already authenticated in both directions. Rejected.

**Keep-alive**

- **Protocol ping frames from the hub only.** The app can neither see nor send them through the standard `WebSocket` API, so after a sleep it would wait forever on a dead socket while the hub showed it offline. Rejected for the app's JSON-RPC `ping`.
- **Protocol pings from the hub as well as the app's ping.** Two mechanisms for one job. The app's ping keeps proxies awake and tells both sides. Rejected.
- **Keeping `POST /heartbeat` for websocket apps.** It doesn't test the socket, and if it released the hold it would send calls into the gap. Rejected.

**Reachability**

- **ADR-0013 unchanged:** probes, and any contact releases. Every disconnect would cost an `unreachable` attempt and show the app as failing, and the publish before each reconnect would release the hold before the socket opened. Rejected (§4).
- **Overloading `UnreachedAt`:** `Closed` sets it and `Opened` clears it. Any HTTPS contact would still release the hold early, and the probe would still go out. Rejected for `connected_at` and the session hold.
- **Keeping sessions only in memory.** The dispatcher reads what is due from the store, so it would have to filter in memory, which ADR-0013 §7's read-past rules make fragile. Rejected for one stored column, cleared at start.
- **A stored delivery state `queued`.** The hold is a fact about the app, not about each delivery, and ADR-0013 already rejected storing derived states. Rejected.
- **Gating websocket apps on presence's 90 seconds.** The app would stay "online" and be called for up to 90 seconds after it closed. Rejected; presence and the hold both follow the session.

**A call when its session closes**

- **Waiting until the deadline for an answer on a new session.** A worker waits up to an action's timeout, and the SDK would have to keep answers across reconnects, for blips shorter than the timeout. Rejected for ending the call at once.
- **Recording `unreachable`.** It means "not sent", so a non-idempotent action that ran would be sent again. Rejected for `interrupted`.
- **A new outcome, such as `disconnected`.** The outcome list is closed across the call log, the hub API schema and the Events page's wording, and `interrupted` already means "maybe ran; the hub stopped waiting". Rejected.

**Where the code lives**

- **The websocket adapter owns its route,** including authentication and problems. That would make two places that authenticate and make problems, and the catalogue test reads only `httpapi`. Rejected.
- **WebSockets inside `httpapi`.** `httpapi` would gain a session runtime and the library. Rejected for `transport/websocket` behind a function `httpapi` calls.
- **Copying `jsonrpc`'s message code into the new adapter.** Two copies of the protocol check would drift. Rejected for `transport/callmsg`.
- **`gorilla/websocket`,** with no `context` API, **`golang.org/x/net/websocket`,** whose own docs point elsewhere and which has no control over pings and closes, or **framing by hand** (ADR-0008 named that cost). Rejected for `coder/websocket`.

**Spec versions**

- **Spec 0.2.** Rejected (§8).

**The SDK**

- **Depending on `ws`.** That is a runtime dependency, which ADR-0011 §8 avoids, and Node 22.4 and later and Electron already have `WebSocket`. Rejected; `ws` is a dev dependency for the fake hub only.
- **`connect()` waiting until the first session opens.** A desktop app started offline would hang on `await app.connect()`, which ADR-0011 rejected for the same reason. Rejected for "the first attempt settles it, and the SDK keeps trying".
- **Leaving reconnection to the app.** Every desktop app would write the same loop, and get its backoff wrong. Rejected.
- **No `connection` state.** A desktop app couldn't show whether it is connected, and a revoked token would show only as a log line. Rejected for one property and one listener.

**The example**

- **Tauri.** Its main process is Rust, so it couldn't show the JS SDK, and CI would need a Rust toolchain. Rejected. Tauri apps can use the binding directly, or the daemon (BORG-421).
- **The SDK in Electron's renderer.** That puts the token in a web page, and browsers can't send the header. Rejected.

## Consequences

- **Desktop apps are first-class.** They open one connection, take calls on it, and keep their calls while they are closed or asleep, for up to 72 hours. They get each held call as attempt 1 when they connect again.
- **"Offline" never turns into "failing".** A disconnected websocket app gets no attempts, so no failed calls, no failing health and nothing that could pause a rule. The one exception is a call already in flight when its session closes: it is `interrupted`, and retried if its action is idempotent.
- **The dashboard shows a desktop app online or offline within a second** of the connection changing, with no dashboard code change.
- **The hub keeps per-session state in memory,** with up to 8 sessions per app, one goroutine each, and a check every 5 s. One store write per app every 25 seconds while connected is the same cost as an HTTP heartbeat.
- **The hub writes once at start** to clear `connected_at`.
- **`apps` gains `kind` and `connected_at`,** and every publish keeps `kind` current.
- **A hub behind a reverse proxy** must pass WebSocket upgrades on `/api/v1/apps/*/socket`. The self-hosting docs say so.
- **Calls over WebSocket aren't signed.** An app on an `http://` hub URL off loopback trusts its network for calls, as it already does for its token.
- **Spec 0.1 grows in place** by the binding and `not_websocket`, under ADR-0003 §2's amended rule. A future change to a document schema still starts 0.2.
- **`transport/jsonrpc` loses its message code to `transport/callmsg`,** with no change in behaviour.
- **The SDK gains `connection` and `onConnection`,** and its websocket path needs Node 22.4 or later. `http` apps keep Node 22.
- **CI's e2e job runs Electron** under `xvfb-run`, and the install downloads its binary.
- **Later issues build on this binding:** the local daemon can hold sessions for the apps on a machine with their own tokens, the Python SDK speaks it, and `koopla dev` reads presence. A change to the binding that isn't additive is `koopla.v2`.
- **The older ADRs point here:** ADR-0003 §2 and ADR-0028 in this commit, and the rest in §11's docs commit.

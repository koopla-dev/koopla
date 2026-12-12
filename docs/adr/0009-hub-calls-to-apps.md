# ADR-0009: Hub calls to apps: the caller port, JSON-RPC over HTTPS, validation, the call log and signatures

- **Status:** Accepted
- **Date:** 2026-12-06
- **Issue:** BORG-395. §8 was built in BORG-444.

## Context

BORG-395 makes the hub call an app's action. The hub:

- sends JSON-RPC 2.0 over HTTPS (spec §7)
- checks the input before sending and the output after receiving, against the app's current manifest
- takes the timeout from the manifest, 10 seconds by default
- records every call, with its duration and result, for the Events page

It is done when:

- a call with invalid input never reaches the target app
- an output that breaks the schema is recorded as a contract failure

Earlier ADRs left these parts to this one:

- **[ADR-0001 §2](0001-monorepo-layout-and-toolchain.md#2-go-one-module-at-the-root)** named `transport/jsonrpc`, "the outbound dispatcher that implements core's port". Its "Next ADRs" asks for the call transport, including how the hub authenticates its calls.
- **[ADR-0005](0005-hub-core-storage-and-registry-api.md)** §3 says BORG-395 reads each app's current manifest. §2 says that, from BORG-395, an answered call counts towards presence.
- **[ADR-0007](0007-hub-authentication-pairing-tokens-and-scopes.md)** §5 and §7 say the hub sends a call only to an app that still has an active token with `actions:serve`. §12 says that anything apps need to check the hub's calls is an additive change.
- **Spec §7** fixes the messages. A later draft adds "how they travel over HTTPS and WebSocket, including authentication".

Later issues build on this one:

- **BORG-396** (rules) is the first caller. Every call it makes carries `meta.rule` and `meta.event`. [ADR-0010](0010-events-and-rules.md) decides how.
- **BORG-397** (retries, offline queue) sends a call again with the next `attempt`. It decides from each attempt's outcome whether to retry. [ADR-0013](0013-delivery-retries-idempotency-and-the-offline-queue.md) decides how, and adds two things to `Call`: it marks an app unreached (§5 there) and wraps errors from before sending in `ErrNotSent` (§7 there).
- **BORG-398** (the SDK) serves actions over HTTPS, so it needs the request format and the signature check.
- **BORG-405** (Events page) reads the call log. It shows status, duration, the mapped input and the response. On the Events artboard, a failed call reads "output breaks contract v3.1.0 · attempt 1 of 5".
- **BORG-444** signs calls (§8). It was split from BORG-395 because only the SDK needs it, so BORG-396 doesn't wait for it.
- **[ADR-0008](0008-dashboard-serving-live-updates-and-theming.md)** (the dashboard, BORG-403) reserves an `activity` message in its live stream for BORG-405.

This ADR does not decide:

- retries, backoff, idempotency keys or the offline queue (BORG-397)
- events and rules (BORG-396)
- the Events API and its live messages (BORG-405)
- MCP calls (BORG-414) or the WebSocket transport (P4)

## Decision

### 1. Packages

```text
hub/internal/
├── domain/             + Action, Contract, CallRequest, Answer, CallRecord, outcomes, errors (§2, §3, §4)
├── core/               + Calls: the call use case, and the Caller port it sends through (§2, §4)
├── store/sqlite/       + migrations/0003_calls.sql: the call log (§6)
└── transport/jsonrpc/  new: core.Caller for "http" apps, JSON-RPC 2.0 over HTTPS (§4)
```

```mermaid
flowchart LR
  rules["core: rules (BORG-396)"] --> calls["core.Calls"]
  calls -- "View, Update" --> store["store/sqlite"]
  calls -- "Caller port" --> jsonrpc["transport/jsonrpc"] -- "POST, JSON-RPC 2.0" --> app["app"]
  calls --> domain["domain: Contract, CallRecord"] --> validate["spec/validate"]
```

- `transport/jsonrpc` and `transport/httpapi` never import each other. The `transport` depguard rule only keeps transports away from stores and the dashboard, so the implementation PR adds a rule for this.
- `cmd/koopla-hub` builds the adapter and passes it to `core.NewCalls`.
- **[ADR-0025 §1](0025-mcp-servers-as-apps-lifecycles-tools-versions-and-pairing.md#1-what-changes-by-package) adds `transport/mcp`:** `core.Caller` for `mcp` apps, beside `transport/jsonrpc`.

> [ADR-0031](0031-websocket-transport-sessions-offline-hold-and-sdk.md) §6 adds `transport/websocket`, the `core.Caller` for `websocket` apps, and `transport/callmsg`, the request and answer that it and `jsonrpc` share.

### 2. The call use case

```go
package core

func NewCalls(store Store, callers map[domain.TransportKind]Caller, now func() time.Time, random io.Reader, log *slog.Logger) *Calls

// Call sends one attempt of a call and records it.
func (c *Calls) Call(ctx context.Context, who domain.Principal, req domain.CallRequest) (domain.CallRecord, error)
```

```go
package domain

type CallRequest struct {
	ID     CallID // empty means Call draws "call_" + 16 hex characters; rules pass the id they drew at intake (ADR-0010 §7)
	App    AppID
	Action string
	Params []byte // a JSON object
	Meta   CallMeta
}

type CallMeta struct {
	Rule    string // empty when no rule made the call
	Event   string
	Attempt int // 1 on the first attempt
}
```

`Call` runs these steps:

1. **Authorise.** `who` needs `domain.ActionsCall(req.App)` (§5). Otherwise `Call` returns a `*domain.ForbiddenError` and records nothing.
2. **Read.** One `View` reads the app, its current manifest record and its tokens.
3. **Refuse what can't be sent.** If the app can't receive this call, the attempt is `refused` and nothing is sent. The reasons, checked in this order:
   1. `app_not_found`: the app doesn't exist.
   2. `not_serving`: it has no active token with `actions:serve`.
   3. `transport_unsupported`: no caller handles its transport kind. In P1 only `http` has one.
   4. `action_not_found`: its current manifest doesn't declare the action.
4. **Check the input** against the action's `input` schema (§3). If it fails, the attempt is `input_invalid` and nothing is sent. This is the first "done when".
5. **Send** through the `Caller` for the app's transport, with the action's timeout as the deadline (§3).
6. **Check the output** against the action's `output` schema. If it fails, the attempt is `output_invalid`, a contract failure. This is the second "done when".
7. **Record.** One `Update` does three things:
   - adds the record (§6)
   - deletes up to 10 records past retention
   - marks the app as seen when it answered with a JSON-RPC response (ADR-0005 §2)

   The `Update` reads the app again inside its transaction, so it never undoes a publish that happened during the call.

8. **Return** the record.

The rules:

- **`Call` returns an error only when the hub failed:** forbidden, a store error, or a request that no code in `core` should build, such as an attempt below 1 or params that aren't JSON. Every way the app or the call can fail is an outcome in the returned record. Callers branch on `record.Outcome`, never on an error.
- **Transactions only read and write** (ADR-0005 §4). Compiling and checking schemas, and sending the request, happen between the `View` and the `Update`.
- **Shutdown.** If `ctx` ends before the app answers, the attempt is `interrupted`. It is still recorded, with `context.WithoutCancel(ctx)`, because the app may have run the action.
- **Retries** reuse the call's `ID` with the next `Attempt`. `(ID, Attempt)` is unique in the log. BORG-397 decides when to retry.
- **Duration** runs from sending to the answer or the failure. It is measured with the hub's clock in whole milliseconds and is never negative.

**Outcomes.** `domain.CallOutcome` is a closed list:

| Outcome          | Sent  | Means                                                                                        |
| ---------------- | ----- | -------------------------------------------------------------------------------------------- |
| `ok`             | yes   | The app answered with a result that matches the output schema                                |
| `app_error`      | yes   | The app answered with a JSON-RPC error. The record keeps its `code`                          |
| `output_invalid` | yes   | The app answered with a result that breaks the output schema. **Contract failure**           |
| `bad_response`   | yes   | The app answered `200`, but not with a JSON-RPC response to this call (§4)                   |
| `timeout`        | maybe | No answer before the action's timeout                                                        |
| `interrupted`    | maybe | The hub stopped waiting first, for example on shutdown                                       |
| `unreachable`    | maybe | The hub couldn't connect, or the app answered with an HTTP status other than `200`           |
| `input_invalid`  | no    | The input breaks the input schema. **Contract failure**                                      |
| `refused`        | no    | The hub won't send it. `Reason` says why: step 3, or `url_not_allowed` from the adapter (§4) |

- "Maybe" means the app may have run the action. For `unreachable`, that is only when there was an HTTP status: a failed connection sent nothing. BORG-397 decides what to retry.
- `CallRecord.ContractFailure()` is true for `input_invalid` and `output_invalid`.

### 3. Checking against the stored manifest

- **Which version.** An attempt is checked against the app's current manifest when the attempt starts. That is the version the app last published (ADR-0005 §2). The record keeps the `version`, so the Events page can say "output breaks contract v3.1.0". Pinning a rule to an older version is BORG-408 (P2).
- **`domain.Contract`** is a manifest version ready to check values:
  - `NewContract(m Manifest) (*Contract, error)` runs `validate.Manifest` on the stored document again. It keeps the `*validate.CheckedManifest` that returns, which holds the compiled schemas and is safe for concurrent use.
  - It has `Manifest()`, `Action(name) (Action, bool)`, `CheckInput(action, params)` and `CheckOutput(action, result)`.
  - A failed check returns `*domain.InvalidPayloadError{Problems}`. It unwraps to the checker's `*validate.InvalidError`, as `InvalidManifestError` does. Problems point into the value, such as `/amount`, not into the manifest.
- **`Manifest.Actions` becomes `[]Action`,** sorted by name, each with a `Name` and a `Timeout`. `Manifest.Action(name)` looks one up. `Timeout` is `timeoutMs`, or 10 seconds when it's absent (spec §3). ADR-0005 §2 has later issues decode the fields they read, so `idempotent` waits for BORG-397.
- **A cache in `core`** keeps one `*Contract` per app and replaces it when the current manifest's digest changes:
  - a digest names one document forever, so an entry is never stale
  - there are never more entries than apps
  - the first call after a publish compiles the schemas, outside any transaction
- **Only `result` is checked.** An app error's `data` has no schema in spec 0.1.
- **`format` stays an annotation** (spec §5). `spec/validate` already treats it that way.

### 4. The Caller port and the JSON-RPC adapter

> `Send` now takes a `domain.Endpoint`: the transport and the bearer token to present, which only an MCP server with a server credential has ([ADR-0030 §6](0030-mcp-server-credentials-bearer-tokens-sealed-storage-and-revocation.md#6-presenting-it-endpoint-the-adapter-and-egress)).

```go
package core

// Caller sends one attempt of a call to an app and returns its answer.
// transport/jsonrpc implements it for "http" apps.
type Caller interface {
	Send(ctx context.Context, to domain.Transport, req domain.CallRequest) (domain.Answer, error)
}
```

```go
package domain

// Answer is a JSON-RPC response to the call. Exactly one of Result and Error is set.
type Answer struct {
	HTTPStatus int    // 200 over HTTPS; 0 for a transport without statuses
	Body       []byte // the whole response, as received
	Result []byte // the "result" member; "null" is a result
	Error  *AppError
}

type AppError struct {
	Code    int
	Message string
	Data    []byte // nil when absent
}
```

**The port's contract:**

- `Send` returns an `Answer` when the app answered with a JSON-RPC response to this call, whatever the response says.
- Otherwise it returns one of these errors, and `core` maps it to an outcome:

  | Error                                                                                                                                                            | Outcome                      |
  | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------- |
  | `*domain.UnreachableError{HTTPStatus}`, with `HTTPStatus` 0 when the connection failed                                                                           | `unreachable`                |
  | `*domain.BadResponseError{HTTPStatus, Problems, Reason, Body}`. With `Problems`, it unwraps to `*validate.InvalidError`. `Body` is the response when it was JSON | `bad_response`               |
  | an error wrapping `domain.ErrURLNotAllowed`                                                                                                                      | `refused`, `url_not_allowed` |
  | any error once `ctx` has ended                                                                                                                                   | `timeout` or `interrupted`   |

- `core` set the deadline itself, so it can tell a `timeout` (its deadline passed) from an `interrupted` call (the caller's context ended first).
- **The adapter checks the protocol** (`call.schema.json`). **`core` checks the contract** (the manifest). Neither does the other's job.
- **Callers are kept by transport kind,** so new transports are additive: P4 adds `websocket` and BORG-414 adds `mcp`. A kind with no caller is `refused` with `transport_unsupported`.
- **The `mcp` caller** maps each call to `tools/call` and each answer to an `Answer` or one of these errors. A stdio app it doesn't run is `refused` with `not_serving` ([ADR-0025 §6](0025-mcp-servers-as-apps-lifecycles-tools-versions-and-pairing.md#6-calls)).

**What `transport/jsonrpc` does:**

- **The request.** It builds `{ "jsonrpc": "2.0", "id", "method", "params", "meta" }`. `method` is the action name, and `meta.rule` and `meta.event` are left out when they are empty. It checks the message with `validate.Call` before sending it. A failure there is a bug in the hub, so it is an internal error, not an outcome.
- **HTTP.** It sends a `POST` to the manifest's `transport.url`, with `Content-Type: application/json`, `Accept: application/json` and `User-Agent: koopla-hub/<version>`. One shared `http.Client` keeps connections open between calls.
- **Redirects are not followed.** A `3xx` is `unreachable`, with its status. A redirect would send the call to a URL the manifest doesn't name.
- **The response.**
  - Its status must be `200`. Any other status is `unreachable`.
  - Its body may be up to 1 MiB, the same limit as the hub's own API.
  - The body is checked with `validate.Call`. It must be a result or an error, not a request.
  - Its `id` must equal the call's `id`. An error with `"id": null` is accepted, because spec §7 allows it when the app couldn't read the id.
  - Anything else is a `*BadResponseError`.
- **The response's `Content-Type` is not checked.** The body is either a JSON-RPC response or it isn't, and a missing header shouldn't fail a call that worked.
- **Which URLs.**
  - `https://` works for any host.
  - `http://` works only for a loopback host, unless `koopla-hub --allow-http-apps` is set. That flag is for Docker networks and LANs, where spec §2 allows `http://`.
  - The hub never connects to link-local, multicast or unspecified addresses. That includes cloud metadata services at `169.254.169.254`.
  - The check runs on the resolved address when dialing (`net.Dialer.Control`), so DNS can't change the answer after the check.
  - Private ranges such as `10.0.0.0/8` stay allowed, because a self-hosted hub calls apps on its own network.

The implementation PR adds this to spec §7. It is the contract the SDK (BORG-398) serves:

> Over HTTPS, the hub sends each request as an HTTP `POST` to the app's `transport.url`, with `Content-Type: application/json`. The app answers with status `200` and the response as a JSON body of at most 1 MiB. Any other status means the app didn't take the call. The hub doesn't follow redirects.

> [ADR-0031](0031-websocket-transport-sessions-offline-hold-and-sdk.md) §6: a `websocket` app's session that closes after a call was sent returns `domain.ErrSessionClosed`, recorded as `interrupted`, without marking the app unreached. With no session, `Send` returns an `UnreachableError`, though the store's session hold means the dispatcher never sends one then.

### 5. Who may send a call, and who may receive one

| Question                                       | Answer                                                                                                                                                                                                                                    |
| ---------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Who may make the hub call `<app>`?             | A principal with `actions:call:<app>`, the scope ADR-0007 §5 defines. The operator passes every check. No endpoint lets an app call another app in P1, so only the operator and rules reach `Call`                                        |
| What authorises a rule's call?                 | The authority of whoever applied the rule. In v0.1 that is always the operator (BORG-402). BORG-396 passes that principal to `Call`. The event's publisher authorises nothing here: it needed `events:publish` to send the event          |
| Who may receive calls?                         | An app with at least one active app token that holds `actions:serve`, checked on every attempt (ADR-0007 §7). Revoking its last such token stops its calls from the next attempt. An app the operator published without pairing gets none |
| How does an app know a call came from the hub? | From the hub's signature (§8). The hub can't send an app token, because it stores only their hashes (ADR-0007 §2)                                                                                                                         |

- **One check in one place.** `Call` authorises `who` before anything else, as ADR-0007 §6 requires. BORG-396's rules and BORG-397's queue go through `Call`, never around it.
- **The receiving side** is a pure `domain` function, such as `CanReceiveCalls(tokens []Token, now time.Time) bool`.
- **`ReadTx` gains `AppTokens(ctx, app)`,** so the check reads one app's tokens instead of every token on the hub.

> [ADR-0035 §4](0035-team-hub-link-linked-apps-link-credential-and-dropped-links.md#4-the-link-credential-a-new-principal-with-its-own-token): a linked app (`<link>--<app>`) can receive calls while its link has an active token, and only through a session its link opened.

### 6. The call log

There is one record per attempt, in one table:

| Field (`domain.CallRecord`) | Column              | Holds                                                                                                          |
| --------------------------- | ------------------- | -------------------------------------------------------------------------------------------------------------- |
| `ID`, `Attempt`             | `id`, `attempt`     | The call's id and the attempt number. Together they are the key                                                |
| `App`, `Action`             | `app`, `action`     | What was called                                                                                                |
| `Version`                   | `version`           | The manifest version checked against. `NULL` only when the app doesn't exist                                   |
| `Rule`, `Event`             | `rule`, `event`     | From `meta`. `NULL` when no rule made the call                                                                 |
| `StartedAt`                 | `started_at`        | When the attempt started                                                                                       |
| `Duration`                  | `duration_ms`       | From sending to the answer or the failure. `NULL` when nothing was sent                                        |
| `Outcome`, `Reason`         | `outcome`, `reason` | See §2. `reason` is set only for `refused`                                                                     |
| `HTTPStatus`                | `http_status`       | The app's HTTP status, when there was one                                                                      |
| `ErrorCode`                 | `error_code`        | The JSON-RPC error code, for `app_error`                                                                       |
| `Params`                    | `params`            | The input as it was sent, or refused                                                                           |
| `Response`                  | `response`          | The response body when it was JSON, otherwise `NULL`                                                           |
| `Problems`                  | `problems`          | For `input_invalid`, `output_invalid` and `bad_response`: `[{code, at, message}]`, as in `manifest_invalid`    |
| `Detail`                    | `detail`            | For people: a transport error, or why a response was bad when `Problems` don't say. Clients never branch on it |

```sql
-- migrations/0003_calls.sql
CREATE TABLE calls (
  id          TEXT    NOT NULL,          -- call_<16 hex>, the same on every attempt
  attempt     INTEGER NOT NULL CHECK (attempt >= 1),
  app         TEXT    NOT NULL,          -- no foreign key: a refused call may name an unknown app
  action      TEXT    NOT NULL,
  version     TEXT,
  rule        TEXT,
  event       TEXT,
  started_at  INTEGER NOT NULL,          -- Unix milliseconds, UTC
  duration_ms INTEGER CHECK (duration_ms >= 0),  -- NULL when nothing was sent
  outcome     TEXT    NOT NULL CHECK (outcome IN ('ok', 'app_error', 'output_invalid', 'bad_response',
                'timeout', 'interrupted', 'unreachable', 'input_invalid', 'refused')),
  reason      TEXT    CHECK ((outcome = 'refused') = (reason IS NOT NULL)),
  http_status INTEGER,
  error_code  INTEGER CHECK ((outcome = 'app_error') = (error_code IS NOT NULL)),
  params      TEXT    NOT NULL,
  response    TEXT,
  problems    TEXT,                      -- a JSON array
  detail      TEXT    NOT NULL DEFAULT '',
  CHECK ((outcome IN ('input_invalid', 'refused')) = (duration_ms IS NULL)),
  PRIMARY KEY (id, attempt)
) STRICT;

CREATE INDEX calls_by_start ON calls (started_at);
```

- **A contract failure is a call record.** The record holds the outcome, the version, the problems and both bodies, so there is no second table. If the Contracts page (P2) needs failures by app, it adds an index.
- **Retention is 7 days,** the Events page's longest range.
  - Every `Update` that records a call also deletes up to 10 records that started more than 7 days ago, using the index.
  - At a steady rate that keeps up with any load. A backlog after a long stop drains at ten times the call rate.
  - Nothing runs in the background, as in ADR-0005 §2. A flag for the retention comes when someone needs one.
- **The bodies are personal data.** An input or a response can hold names and email addresses. Only the operator can read them, because BORG-405's endpoint is for the operator, like every read in ADR-0007 §9. They are deleted after 7 days.
- **Size.** Each body is at most 1 MiB. The adapter limits responses. Inputs come from events, and the hub's API limits those.
- **Logging.** Every attempt that isn't `ok` writes one `slog` line at `Warn`, with the id, attempt, app, action, outcome and reason. It never includes a body (ADR-0007 §10).
- **What BORG-405 adds** is decided in [ADR-0015](0015-events-feed-read-model-activity-and-filters.md): the read endpoints, with their bodies in `spec/hub-api.schema.json`, the indexes its filters need, and the `activity` messages ADR-0008 reserves for it. In P1 every call is a delivery's attempt, so the dispatcher reports each change after its commit, and `Calls` publishes nothing.

  BORG-395 adds no endpoint and no stream message.

### 7. The store port

```go
// ReadTx
AppTokens(ctx context.Context, app domain.AppID) ([]domain.Token, error)       // the app's tokens, revoked ones included, any order
CallRecords(ctx context.Context, id domain.CallID) ([]domain.CallRecord, error) // every attempt of one call, any order; empty when none

// Tx
AddCallRecord(ctx context.Context, r domain.CallRecord) error // a new (id, attempt)
DeleteCallRecords(ctx context.Context, startedBefore time.Time, limit int) error
```

The tests read records back with `CallRecords`. BORG-397 uses it to find a call's last attempt.

### 8. Signed calls (BORG-444)

> The call key below is the one secret the hub stores as it is. MCP servers' bearer tokens are sealed under a key outside the database ([ADR-0030 §3](0030-mcp-server-credentials-bearer-tokens-sealed-storage-and-revocation.md#3-sealing-the-hubs-sealing-key)).

The hub signs every call with [Standard Webhooks 1.0.0](https://github.com/standard-webhooks/standard-webhooks/blob/main/spec/standard-webhooks.md), using its asymmetric `v2a` signature (Ed25519). An app checks the signature with the hub's public key, which it reads with its own token.

```http
POST /koopla HTTP/1.1
Host: invoicer.acme.internal
Content-Type: application/json
webhook-id: call_8f2k1
webhook-timestamp: 1796570415
webhook-signature: v2a,kG9X…==

{"jsonrpc":"2.0","id":"call_8f2k1","method":"create_invoice",…}
```

- **What is signed.** `v2a` signs the SHA-256 of `<endpoint id>.<webhook-id>.<webhook-timestamp>.<body>`.
  - The endpoint id is the app id, so a call signed for `invoicer` fails at `shop`.
  - `webhook-id` is the call's `id`, which spec §7 already keeps the same on every attempt.
  - Each attempt is signed again, with a new timestamp.
- **The hub's key.** It has one Ed25519 key.
  - `core.Access.EnsureCallKey` creates it the first time the hub starts, next to `EnsureOperator`.
  - It is stored in a `call_keys` table. It is the one secret the hub stores as it is, because the hub signs with it. A copy of the database can therefore sign calls to the hub's apps. A copy of the database already gives away the whole hub, so a stolen backup costs no more than before.
  - `cmd` passes the key to the adapter, which signs.
- **How apps get the public key.** `GET /api/v1/call-keys`, with any app token or as the operator, answers `{ "keys": [{ "publicKey": "whpk_…", "createdAt": "…" }] }`.
  - The SDK fetches it in `connect()`, with the `KOOPLA_TOKEN` it already has.
  - The pairing response doesn't change, and `.env.local` keeps only `KOOPLA_TOKEN`, as the "koopla pair" artboard shows.
- **What apps do,** written into spec §7:
  - verify against any listed key
  - reject a timestamp more than 5 minutes from their own clock
  - answer `401` without running the action when the check fails
  - fetch the keys again when no key verifies, at most once a minute
  - treat a repeated `(id, attempt)` as a replay
- **Where the code lives.** Signing and verifying are part of the contract, so they live in `spec`, as the checker does (ADR-0004 §4).
  - It is `spec/callsig` in Go and `@koopla/spec/callsig` in TypeScript. Both use their standard library's Ed25519.
  - Both are tested against new fixtures in `spec/fixtures/signatures/`, valid and invalid.
  - A test in `spec` also verifies one fixture with the official `standardwebhooks` npm package, as a dev dependency. That keeps the claim "Standard Webhooks compatible" true, and lets an app without the SDK use any Standard Webhooks library.
- **Rotation** is not in P1. It can be added without breaking anything: the list can hold several keys, and a request can carry several signatures, separated by spaces.
- **As built in BORG-444:**
  - `call_keys` (migration `0004`) holds the `whsk_` text of the key and its creation time. The store returns keys newest first, and `EnsureCallKey` signs with the newest.
  - `core.Access.CallKeys(ctx, who)` returns only the public halves (`domain.PublicCallKey`). Its check is `Principal.RequireCredential`: any app or the operator, with no scope, because an app needs the keys to serve any action. `CallKeyList` in `hub-api.schema.json` always has at least one key.
  - `jsonrpc.Options` gets `Key` and `Now`. The adapter signs after it builds and checks the body, with the request's app id as the endpoint id, and `Send` without a key is an error, not an outcome.
  - A failed check has one of five codes, which spec §7 lists and the fixtures name: `missing_header`, `invalid_timestamp`, `timestamp_too_old`, `timestamp_too_new` and `no_matching_signature`. Go returns a `*callsig.VerifyError`; TypeScript returns `{ ok: false, code }`, as `checkCall` returns problems rather than throwing.
  - `webhook-timestamp` must be decimal digits with no sign and no leading zero. That is stricter than the `standardwebhooks` npm package, which reads `+1796570415` or `1796570415.5` with `parseInt`, so those cases are unit tests and not shared fixtures. The hub never sends them.
  - TypeScript uses Web Crypto (`crypto.subtle`), not `node:crypto`, so apps on edge runtimes can verify too.
  - The fixtures were signed with the official `standardwebhooks` package, and a test in `spec` checks every one with it.

### 9. Conformance

In the implementation PR, the hub's conformance subjects for calls and payloads switch from the checker to the hub's own code, and the `TODO(BORG-395)` goes (ADR-0004 §5):

- **Payload.** The subject runs the manifest through `domain.ParseManifest` and `domain.NewContract`. It checks an action's `input` with `CheckInput` and its `output` with `CheckOutput`. Event payloads stay on the checker, marked `TODO(BORG-396)`, until the hub takes in events.
- **Call.**
  - A fixture without a `method` member is served by an `httptest` app as its answer, and goes through the adapter's real `Send`. The call's id is the fixture's `id` when that is a string. A valid result or error must come back as an `Answer`, and an invalid one as a `*BadResponseError` that unwraps to its problems.
  - A fixture with a `method` member is a request. The hub only writes requests and never reads one, so these stay on the checker for good. That isn't a stand-in, so it has no marker. The adapter's own tests rebuild each valid request fixture from its fields and compare the bytes it sends.
- **Signatures** (BORG-444). Both runners have a `signatures` kind, with `Sign` and `Verify` subjects. `spec/callsig` and `@koopla/spec/callsig` run against it as the reference. The hub's subject is `Sign` only, since the hub never verifies: each valid case's body is rebuilt as a `CallRequest` and sent through the adapter's real `Send` with the case's key and clock, and the body, `webhook-id` and `webhook-timestamp` it sends must equal the case's.

### 10. Tests

Tests come first, as in ADR-0005 §9:

| Package             | Tests                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `domain`            | An action's timeout: absent, 1 and 300000 ms. `NewContract` on the manifest fixtures. `CheckInput` and `CheckOutput` on the `payloads/` cases, with problems pointing into the value. `CanReceiveCalls` with no token, a revoked token, and a token without `actions:serve`. `ContractFailure` for each outcome                                                                                                                                                                                                     |
| `core`              | On SQLite in `t.TempDir()`, with a fake clock and a fake `Caller` that counts calls and can move the clock. Each outcome in §2, recorded with the right fields. Invalid input never reaches the fake `Caller`. Each refusal reason. A `who` without `actions:call:<app>` gets a `ForbiddenError` and records nothing. A publish during a call isn't undone. Presence moves only for a JSON-RPC answer. Retention deletes at most 10 at a time. The contract cache compiles again after a new version, and only then |
| `store/sqlite`      | A black-box round trip of every field, `NULL`s included. The `CHECK` constraints. `DeleteCallRecords` keeps to its limit. Migrating a database created by `0002`                                                                                                                                                                                                                                                                                                                                                    |
| `transport/jsonrpc` | Against `httptest` apps: each valid request fixture rebuilt from its fields. Redirects not followed. `200` required. The 1 MiB limit. A wrong `id`, a request sent back as a response, a body that isn't JSON, a JSON-RPC error, a `null` id. The deadline. `http://` to another host refused unless allowed. A link-local address refused when dialing, also when a name resolves to it                                                                                                                            |
| end to end          | In `transport/jsonrpc` (package `jsonrpc_test`): `core.Calls` on SQLite with the real adapter and an `httptest` app. Invalid input: the app receives no request. An output that breaks the schema: recorded as `output_invalid`, with the version and the problems                                                                                                                                                                                                                                                  |
| `conformance`       | §9                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `cmd/koopla-hub`    | `--allow-http-apps` reaches the adapter                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |

The two end-to-end tests prove the two "done when" items.

## Options considered

**Where the checks live**

- **The adapter checks input and output.** Every transport (MCP in P2, WebSocket in P4) would repeat the checks, and each adapter would need the manifest. Rejected: the adapter checks the protocol, and `core` checks the contract.
- **Compiling the schemas on every call.** It's simpler, but it compiles every schema in the manifest at up to 50 calls a second. Rejected for a cache keyed by digest, which can never be stale.
- **Keeping the compiled schemas from `ParseManifest`.** Only manifests published since the hub started would have them. Rejected; the cache compiles when it needs to.

**Authorising calls**

- **A path for rules that skips `who`.** There would be two ways to send a call, and only one would be checked. Rejected: rules pass the principal of whoever applied them to the one `Call`.
- **A new `hub:call` scope, or a "rule" principal.** ADR-0007 already rejected scopes that nobody can grant, and `actions:call:<app>` already covers this. Rejected.

**The call log**

- **Writing a record before sending and updating it after.** It would show calls in flight, but it doubles the writes, and BORG-397's queue owns calls that haven't finished. Rejected.
- **A separate table for contract failures.** A contract failure is a call outcome, and the Events page would have to join the tables back together. Rejected.
- **Not storing bodies, or cutting them short.** The Events page's detail panel shows the input and the response. Rejected; bodies are bounded by their 1 MiB limits and by 7 days.
- **A background job that prunes old records.** It needs a scheduler and brings its own ways to fail. Rejected for pruning as records are written.
- **One outcome per refusal reason.** It would double the list and every `switch` over it. Rejected for `refused` with a `reason`.

**Authenticating the hub to apps**

- **Sending the app's token as a bearer token.** The hub stores only token hashes (ADR-0007 §2), so it can't. Rejected.
- **HMAC keyed by the token's stored hash.** The app could compute the key itself, so no new secret is needed. But the stored hash would become a secret, against ADR-0007 §2, and an app with several tokens would need a signature for each. Rejected.
- **A per-app HMAC secret from pairing (Standard Webhooks `v1`).** It needs a second secret in `.env.local`, which the artboards don't show, and the hub would store one secret per app instead of one key. Rejected.
- **Mutual TLS.** Apps on PaaS hosts can't check client certificates. Rejected.
- **An IP allowlist.** Self-hosted hubs move and sit behind NAT. Rejected.
- **Our own signature format, or RFC 9421 HTTP Message Signatures.** Our own format has no libraries, and RFC 9421 is more general and heavier than one `POST` needs. Rejected for Standard Webhooks, which apps without the SDK can check with existing libraries.

**The transport**

- **Following redirects.** Rejected (§4).
- **Blocking private address ranges.** That would break self-hosting on a LAN. Rejected; only link-local, multicast and unspecified addresses are blocked.
- **An endpoint to call an action by hand, now.** It would help debugging, but it isn't in BORG-395's scope, and its body would be designed without a user. Deferred. It would go through `Call` as the operator.

## Consequences

- **The hub can call web apps.** Every attempt is recorded with its outcome, duration, the version it was checked against and both bodies. BORG-396 and BORG-397 build on `Call` and branch on outcomes, never on errors.
- **No call reaches an app with input its manifest rejects.** An app that breaks its own output schema shows up as a contract failure that names the version.
- **The database grows by 7 days of calls.** At the Events artboard's 512 an hour with 2 KiB bodies, that's about 170 MB. A hub that sustains 50 calls a second would need about 60 GB, and a shorter retention: the flag comes then.
- **Presence also comes from calls,** as ADR-0005 §2 planned.
- **`http://` apps on another host need `--allow-http-apps`,** for example a hub in Docker calling `http://host.docker.internal:3000`.
- **The hub stores one secret as it is:** its call key (BORG-444). A database backup must be protected like the hub itself.
- **Spec §7 grows** by its HTTPS part in BORG-395 and its authentication in BORG-444. Spec 0.1 is a draft, so both change it in place (ADR-0003 §2).
- **The older ADRs point here:** ADR-0001 (`transport/jsonrpc` and "Next ADRs"), ADR-0004 §5 (who switches which subject), ADR-0005 §1 and §2, and ADR-0007 §7 and §12.

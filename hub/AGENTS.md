# hub/: guide for coding agents

The hub: one Go binary, `koopla-hub`, that registers apps and their manifests, routes calls and events between them by rules, checks contracts and serves the dashboard. AGPL-3.0. Today it keeps every app and manifest version it is sent, tracks presence, and serves the registry API under `/api/v1` ([ADR-0005](../docs/adr/0005-hub-core-storage-and-registry-api.md)). Apps join with a one-time pairing code and then use their own scoped token; the operator uses the operator token the hub prints on its first start ([ADR-0007](../docs/adr/0007-hub-authentication-pairing-tokens-and-scopes.md)). It calls apps' actions over JSON-RPC, signs each request with its call key so apps can verify it, checks each call against the app's current manifest, and logs every attempt for 7 days ([ADR-0009](../docs/adr/0009-hub-calls-to-apps.md)). Apps publish events; the hub checks each against the app's contract, matches it against the active rule set the operator applied, maps the payload to the action's input with JSONata, and its dispatcher sends each match as a call ([ADR-0010](../docs/adr/0010-events-and-rules.md)). It retries failed calls with backoff, holds an unreachable app's calls until it is heard from again, and loses none on a restart ([ADR-0013](../docs/adr/0013-delivery-retries-idempotency-and-the-offline-queue.md)). The dashboard reads each app's traffic, computed from the call log when it is read ([ADR-0012](../docs/adr/0012-dashboard-read-model-traffic-groups-pairing.md)).

## Commands

Run from the repo root.

```sh
go build -o bin/koopla-hub ./hub/cmd/koopla-hub
go run ./hub/cmd/koopla-hub --version
go run ./hub/cmd/koopla-hub                                # serves 127.0.0.1:7400, database ./koopla-hub.db; the first start prints the operator token
go run ./hub/cmd/koopla-hub --listen 127.0.0.1:0 --db /tmp/hub.db --name hub.local
go run ./hub/cmd/koopla-hub --db /tmp/hub.db --reset-operator-token  # new operator token; works while the hub runs
go run ./hub/cmd/koopla-hub --allow-http-apps              # call http:// apps on any host (Docker, LAN); otherwise only loopback
curl -H "Authorization: Bearer $KOOPLA_OPERATOR_TOKEN" http://127.0.0.1:7400/api/v1/apps
make build && bin/koopla-hub                               # the binary with the dashboard embedded, at http://127.0.0.1:7400
curl -N -H "Authorization: Bearer $KOOPLA_OPERATOR_TOKEN" 127.0.0.1:7400/api/v1/stream  # watch the live stream
curl -H "Authorization: Bearer $KOOPLA_OPERATOR_TOKEN" 127.0.0.1:7400/api/v1/call-keys  # the public keys apps verify calls with
curl -H "Authorization: Bearer $KOOPLA_OPERATOR_TOKEN" 127.0.0.1:7400/api/v1/rules      # the active rule set
curl -X PUT -H "Authorization: Bearer $KOOPLA_OPERATOR_TOKEN" -H "Content-Type: application/json" \
  -d @rules.json 127.0.0.1:7400/api/v1/rules                                             # apply a RuleSetRequest; POST /api/v1/rules/plan only checks it
curl -H "Authorization: Bearer $KOOPLA_OPERATOR_TOKEN" -H "Content-Type: application/json" \
  -d '{"event":"order.paid","payload":{…}}' 127.0.0.1:7400/api/v1/apps/shop/events      # publish an event as an app would
curl -H "Authorization: Bearer $KOOPLA_OPERATOR_TOKEN" 127.0.0.1:7400/api/v1/traffic    # every app's calls per minute, last hour and failures, and each rule's
go test -race -shuffle=on ./hub/...                        # unit and conformance tests
go test -race -shuffle=on -v ./hub/internal/conformance    # only the shared fixtures
go test -race -shuffle=on -run TestEndToEnd ./hub/internal/transport/jsonrpc  # calls, rules and retries on SQLite through the real adapter
go test ./hub/internal/transport/httpapi -run TestGolden -update  # rewrite the API golden files, then review the diff
golangci-lint run ./hub/...                                # needs the version pinned in the Makefile
make check                                                 # before you push
```

## Boundaries

- Code lives under `hub/internal/`, so nothing outside `hub/` can import it. `cmd/koopla-hub` is the only package that wires adapters together.
- Before you create a package under `internal/`, read [ADR-0001 §2](../docs/adr/0001-monorepo-layout-and-toolchain.md#2-go-one-module-at-the-root): it says where each kind of code goes and what each package may import. depguard in `.golangci.yml` enforces it, so a depguard finding means the code belongs in another package.
- The hub's domain, storage and transport each get an ADR before their code. Check [`docs/adr/README.md`](../docs/adr/README.md). [ADR-0005](../docs/adr/0005-hub-core-storage-and-registry-api.md) covers the domain model, the registry use cases, the store port, SQLite and its migrations, and the HTTP API under `/api/v1` with its errors. [ADR-0008](../docs/adr/0008-dashboard-serving-live-updates-and-theming.md) covers serving the dashboard, the live stream (`core.Feed`), health and presence changes (`core.Monitor`), and `GET /api/v1/hub`.
- Authentication follows [ADR-0007](../docs/adr/0007-hub-authentication-pairing-tokens-and-scopes.md): the operator token and dashboard sessions, pairing codes, app tokens and scopes. `transport/httpapi` only authenticates. Every `core` use case takes a `who domain.Principal` and checks it before doing anything else. Secrets are stored only as hashes and never appear in URLs or logs. `Access.Pair` also checks the active rules that use the app against the new manifest, before its `Update`, and reports the broken ones without refusing the pairing ([ADR-0016 §4](../docs/adr/0016-koopla-pair-finding-the-hub-contract-check-and-the-token.md#4-the-exchange-and-the-contract-check)).
- Calls to apps follow [ADR-0009](../docs/adr/0009-hub-calls-to-apps.md): `core.Calls` authorises, checks the input and output against the app's current manifest, and records every attempt. `transport/jsonrpc` only speaks the protocol, and signs every request with `spec/callsig` (§8). Every way a call can fail is an outcome in its record, not an error.
- Events and rules follow [ADR-0010](../docs/adr/0010-events-and-rules.md). `core.Events` takes an event in and records each rule it matches as a delivery, `core.Rules` plans and applies whole rule sets as numbered revisions, and `core.Dispatcher` sends pending deliveries through `core.Calls` as the operator. The deliveries table is the queue, so nothing is lost on a restart. Maps are compiled, applied and checked by `spec/mapping`, the only package that imports gnata (depguard); `domain.Rule` holds the compiled map.
- Retries follow [ADR-0013](../docs/adr/0013-delivery-retries-idempotency-and-the-offline-queue.md). `domain.NextState` decides each delivery's next state from its attempt's record, and the dispatcher claims every attempt (`pending` → `sending`) before it sends it, so no `(id, attempt)` goes out twice. A call id is its idempotency key. An app is unreachable while `App.UnreachedAt` is after `LastSeen`: the store then returns only one first attempt to it at a time and holds its retries. A hub-side error backs off in memory and spends no attempt; `Calls` returns `domain.ErrNotSent` when nothing was sent, and the dispatcher undoes the claim.
- Traffic follows [ADR-0012 §1–2](../docs/adr/0012-dashboard-read-model-traffic-groups-pairing.md#1-traffic-get-apiv1traffic): `domain.ComputeTraffic` is pure and owns every window, each one `[at − W, at)`; `core.Traffic` makes its five reads in one `View`, the last being each active rule's newest call (§9, `calls_by_rule`). The `Monitor` publishes `traffic` every check while the newest call is under 61 minutes old, so nothing else publishes it.
- The call key is the one secret stored as it is (`call_keys`), because the hub signs with it. `core.Access.EnsureCallKey` creates it on the first start; only its public half leaves `core`, through `Access.CallKeys` and `GET /api/v1/call-keys`.
- Contracts come from the `spec` package: `spec.ManifestSchema`, `spec.CallSchema`, `spec.EventSchema`, `spec.RuleSchema`, `spec.HubAPISchema` and `spec.Fixtures`. Documents are checked with `spec/validate`, and the hub wraps its `*validate.InvalidError` in the hub's own typed errors. The JSON Schema library is reachable only through `spec/validate`.
- Tests use the standard `testing` package with `github.com/google/go-cmp` for diffs, and run with `-race -shuffle=on`.

## Packages

| Package                      | Job                                                                                                                                                                                                                                                                          |
| ---------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `cmd/koopla-hub`             | Flags (`--listen`, `--db`, `--name`, `--reset-operator-token`, `--allow-http-apps`, `--version`), opens the store, prints a new operator token, makes the call key, wires everything, serves `/api/` and `/`                                                                 |
| `internal/domain`            | Pure model: `AppID`, `Version`, `Manifest`, `Action`, `Contract`, `App`, presence, `Principal`, `Scope`, `Token`, `PairingCode`, `CallKey`, calls and their outcomes, events, rules, rule sets, deliveries, `Traffic`, the typed errors. Its types carry no JSON tags or SQL |
| `internal/core`              | The `Registry`, `Access`, `Calls`, `Events`, `Rules` and `Traffic` use cases, the `Dispatcher` with its retries, the `Store` and `Caller` ports, the `Feed` of changes and the health, presence and traffic `Monitor`                                                        |
| `internal/store/sqlite`      | `core.Store` on SQLite (`modernc.org/sqlite`, no cgo) and its migrations                                                                                                                                                                                                     |
| `internal/transport/httpapi` | The HTTP API under `/api/v1`: authentication, routes, response bodies, RFC 9457 problems and the live stream                                                                                                                                                                 |
| `internal/transport/jsonrpc` | `core.Caller` for `http` apps: JSON-RPC 2.0 over HTTPS, signed requests, the URLs it may dial, and the response checks of `call.schema.json`                                                                                                                                 |
| `internal/dashboard`         | Serves the embedded dashboard build: SPA fallback, caching and security headers. Imports nothing from the hub                                                                                                                                                                |
| `internal/conformance`       | Tests only: runs the hub against `spec/fixtures`                                                                                                                                                                                                                             |

- **A use case** is a `core.Registry`, `core.Access`, `core.Calls`, `core.Events`, `core.Rules` or `core.Traffic` method around one `Store.View` or `Store.Update`. It takes `who domain.Principal` after `ctx` and authorises it first. Business rules live there or in `domain`, never in an adapter. `Update` may be retried, so its function only reads and writes through the transaction: draw random bytes before it.
- **Migrations** are `internal/store/sqlite/migrations/NNNN_snake_name.sql`, numbered with no gaps and forward-only. Never edit a merged one: add the next number.
- **The API's bodies** are definitions in `spec/hub-api.schema.json`. The golden files in `internal/transport/httpapi/testdata/` pin them, and the tests check every body and stream message against the schema with `validate.HubAPI`. A change to them is a change to the contract: change the schema in the same PR. Only the session's body is pinned by its golden file alone (ADR-0007 §12).
- **Routes need a credential**, except the ones `httpapi.New` lists as public (only `POST /api/v1/pairings`). A new public route needs an update to ADR-0007 §6.
- **A change to a collection** publishes its topic on the `Feed` after its transaction commits, never inside it ([ADR-0008 §3](../docs/adr/0008-dashboard-serving-live-updates-and-theming.md#3-live-updates-one-server-sent-events-stream)). The `Monitor` publishes `hub` and `traffic`. A new topic goes into the `Topic` enum in `hub-api.schema.json`.
- **The dashboard build** is copied into `internal/dashboard/dist/` by `make build` and embedded. Only `.gitkeep` is committed; without a build every page answers 503 "dashboard not built".
- **Tests that need a store** open SQLite in `t.TempDir()`, never `:memory:`, with a fake clock, and a deterministic `io.Reader` in place of `crypto/rand`.

## Conformance

`internal/conformance` runs the hub against `spec/fixtures`. Manifests go through the hub's real request path: each one is `POST`ed to the API on a fresh store with its operator token and read back, and a 422's `problems` are compared with the fixture. Call responses go through the JSON-RPC adapter's real `Send`, served by an `httptest` app, and action payloads through `domain.Contract` ([ADR-0009 §9](../docs/adr/0009-hub-calls-to-apps.md#9-conformance)). Request fixtures stay on the spec's checker for good, because the hub never reads a request. Valid signature fixtures are rebuilt as calls and signed by the adapter's real `Send`, which must send each one's body, id and timestamp exactly; the hub never verifies a signature, so it has no `Verify`. Event messages go through `domain.ParseEventMessage` and rules through `domain.ParseRule`. Event payloads are `POST`ed as events, and mappings as a plan of one rule, to the API on a fresh store, and the `/payload` or `/rules/0/rule` prefix is taken off their problems ([ADR-0010 §10](../docs/adr/0010-events-and-rules.md#10-what-goes-into-spec)). The checker still stands in for compatibility until BORG-407. The PR that adds that code switches the kind's subject to it and removes the stand-in's marker ([ADR-0004 §5](../docs/adr/0004-conformance-fixtures-checker-and-runner.md#5-who-runs-the-suite)).

## Designs

None. The dashboard's artboards belong to [`dashboard/`](../dashboard/AGENTS.md); the hub only embeds its build ([ADR-0001 §6](../docs/adr/0001-monorepo-layout-and-toolchain.md#6-how-the-dashboard-is-embedded)).

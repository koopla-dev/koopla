# hub/: guide for coding agents

The hub: one Go binary, `koopla-hub`, that registers apps and their manifests, routes calls and events between them by rules, checks contracts and serves the dashboard. AGPL-3.0. Today it keeps every app and manifest version it is sent, tracks presence, and serves the registry API under `/api/v1` ([ADR-0005](../docs/adr/0005-hub-core-storage-and-registry-api.md)). Apps join with a one-time pairing code and then use their own scoped token; the operator uses the operator token the hub prints on its first start ([ADR-0007](../docs/adr/0007-hub-authentication-pairing-tokens-and-scopes.md)).

## Commands

Run from the repo root.

```sh
go build -o bin/koopla-hub ./hub/cmd/koopla-hub
go run ./hub/cmd/koopla-hub --version
go run ./hub/cmd/koopla-hub                                # serves 127.0.0.1:7400, database ./koopla-hub.db; the first start prints the operator token
go run ./hub/cmd/koopla-hub --listen 127.0.0.1:0 --db /tmp/hub.db
go run ./hub/cmd/koopla-hub --db /tmp/hub.db --reset-operator-token  # new operator token; works while the hub runs
curl -H "Authorization: Bearer $KOOPLA_OPERATOR_TOKEN" http://127.0.0.1:7400/api/v1/apps
go test -race -shuffle=on ./hub/...                        # unit and conformance tests
go test -race -shuffle=on -v ./hub/internal/conformance    # only the shared fixtures
go test ./hub/internal/transport/httpapi -run TestGolden -update  # rewrite the API golden files, then review the diff
golangci-lint run ./hub/...                                # needs the version pinned in the Makefile
make check                                                 # before you push
```

## Boundaries

- Code lives under `hub/internal/`, so nothing outside `hub/` can import it. `cmd/koopla-hub` is the only package that wires adapters together.
- Before you create a package under `internal/`, read [ADR-0001 §2](../docs/adr/0001-monorepo-layout-and-toolchain.md#2-go-one-module-at-the-root): it says where each kind of code goes and what each package may import. depguard in `.golangci.yml` enforces it, so a depguard finding means the code belongs in another package.
- The hub's domain, storage and transport each get an ADR before their code. Check [`docs/adr/README.md`](../docs/adr/README.md). [ADR-0005](../docs/adr/0005-hub-core-storage-and-registry-api.md) covers the domain model, the registry use cases, the store port, SQLite and its migrations, and the HTTP API under `/api/v1` with its errors. [ADR-0008](../docs/adr/0008-dashboard-serving-live-updates-and-theming.md) covers serving the dashboard, the live stream (`core.Feed`), health and presence changes (`core.Monitor`), and `GET /api/v1/hub`.
- Authentication follows [ADR-0007](../docs/adr/0007-hub-authentication-pairing-tokens-and-scopes.md): the operator token and dashboard sessions, pairing codes, app tokens and scopes. `transport/httpapi` only authenticates. Every `core` use case takes a `who domain.Principal` and checks it before doing anything else. Secrets are stored only as hashes and never appear in URLs or logs.
- Contracts come from the `spec` package: `spec.ManifestSchema`, `spec.CallSchema` and `spec.Fixtures`. Documents are checked with `spec/validate`, and the hub wraps its `*validate.InvalidError` in the hub's own typed errors. The JSON Schema library is reachable only through `spec/validate`.
- Tests use the standard `testing` package with `github.com/google/go-cmp` for diffs, and run with `-race -shuffle=on`.

## Packages

| Package                      | Job                                                                                                                                                              |
| ---------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `cmd/koopla-hub`             | Flags (`--listen`, `--db`, `--reset-operator-token`, `--version`), opens the store, prints a new operator token, wires the registry, access and API, serves      |
| `internal/domain`            | Pure model: `AppID`, `Version`, `Manifest`, `App`, presence, `Principal`, `Scope`, `Token`, `PairingCode`, the typed errors. Its types carry no JSON tags or SQL |
| `internal/core`              | The `Registry` and `Access` use cases and the `Store` port they run on                                                                                           |
| `internal/store/sqlite`      | `core.Store` on SQLite (`modernc.org/sqlite`, no cgo) and its migrations                                                                                         |
| `internal/transport/httpapi` | The HTTP API under `/api/v1`: authentication, routes, response bodies and RFC 9457 problems                                                                      |
| `internal/conformance`       | Tests only: runs the hub against `spec/fixtures`                                                                                                                 |

- **A use case** is a `core.Registry` or `core.Access` method around one `Store.View` or `Store.Update`. It takes `who domain.Principal` after `ctx` and authorises it first. Business rules live there or in `domain`, never in an adapter. `Update` may be retried, so its function only reads and writes through the transaction: draw random bytes before it.
- **Migrations** are `internal/store/sqlite/migrations/NNNN_snake_name.sql`, numbered with no gaps and forward-only. Never edit a merged one: add the next number.
- **The API's bodies** are pinned by the golden files in `internal/transport/httpapi/testdata/`. A change to them is a change to the contract in ADR-0005 §7 or ADR-0007 §9.
- **Routes need a credential**, except the ones `httpapi.New` lists as public (only `POST /api/v1/pairings`). A new public route needs an update to ADR-0007 §6.
- **Tests that need a store** open SQLite in `t.TempDir()`, never `:memory:`, with a fake clock, and a deterministic `io.Reader` in place of `crypto/rand`.

## Conformance

`internal/conformance` runs the hub against `spec/fixtures`. Manifests go through the hub's real request path: each one is `POST`ed to the API on a fresh store with its operator token and read back, and a 422's `problems` are compared with the fixture. The spec's checker still stands in for the other kinds until the hub has its own code for them: calls and payloads in BORG-395, compatibility in BORG-407. The PR that adds that code switches the kind's subject to it and removes the stand-in's marker ([ADR-0004 §5](../docs/adr/0004-conformance-fixtures-checker-and-runner.md#5-who-runs-the-suite)).

## Designs

None. The dashboard's artboards belong to [`dashboard/`](../dashboard/AGENTS.md); the hub only embeds its build ([ADR-0001 §6](../docs/adr/0001-monorepo-layout-and-toolchain.md#6-how-the-dashboard-is-embedded)).

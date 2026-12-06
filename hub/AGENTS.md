# hub/: guide for coding agents

The hub: one Go binary, `koopla-hub`, that registers apps and their manifests, routes calls and events between them by rules, checks contracts and serves the dashboard. AGPL-3.0. In P0 it only prints its version.

## Commands

Run from the repo root.

```sh
go build -o bin/koopla-hub ./hub/cmd/koopla-hub
go run ./hub/cmd/koopla-hub --version
go test -race -shuffle=on ./hub/...                        # unit and conformance tests
go test -race -shuffle=on -v ./hub/internal/conformance    # only the shared fixtures
golangci-lint run ./hub/...                                # needs the version pinned in the Makefile
make check                                                 # before you push
```

## Boundaries

- Code lives under `hub/internal/`, so nothing outside `hub/` can import it. `cmd/koopla-hub` is the only package that wires adapters together.
- Before you create a package under `internal/`, read [ADR-0001 §2](../docs/adr/0001-monorepo-layout-and-toolchain.md#2-go-one-module-at-the-root): it says where each kind of code goes and what each package may import. depguard in `.golangci.yml` enforces it, so a depguard finding means the code belongs in another package.
- The hub's domain, storage and transport each get an ADR before their code. Check [`docs/adr/README.md`](../docs/adr/README.md). [ADR-0005](../docs/adr/0005-hub-core-storage-and-registry-api.md) covers the domain model, the registry use cases, the store port, SQLite and its migrations, and the HTTP API under `/api/v1` with its errors.
- Contracts come from the `spec` package: `spec.ManifestSchema`, `spec.CallSchema` and `spec.Fixtures`. Documents are checked with `spec/validate`, and the hub wraps its `*validate.InvalidError` in the hub's own typed errors. The JSON Schema library is reachable only through `spec/validate`.
- Tests use the standard `testing` package with `github.com/google/go-cmp` for diffs, and run with `-race -shuffle=on`.

## Conformance

`internal/conformance` runs the hub against `spec/fixtures`. The spec's checker stands in for each kind of document until the hub has its own code for it: manifests in BORG-393, calls and payloads in BORG-395, compatibility in BORG-407. The PR that adds that code switches the kind's subject to it and removes the stand-in's marker ([ADR-0004 §5](../docs/adr/0004-conformance-fixtures-checker-and-runner.md#5-who-runs-the-suite)).

## Designs

None. The dashboard's artboards belong to [`dashboard/`](../dashboard/AGENTS.md); the hub only embeds its build ([ADR-0001 §6](../docs/adr/0001-monorepo-layout-and-toolchain.md#6-how-the-dashboard-is-embedded)).

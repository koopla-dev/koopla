# ADR-0001: Monorepo layout and toolchain

- **Status:** Accepted
- **Date:** 2026-12-06
- **Issue:** BORG-389

## Context

The spec, hub, JS SDK, CLI and dashboard live in one repository so they change together. The owner's quality bar asks for:

- small packages with one job each, and dependencies that point inward
- contracts generated from or checked against `spec/`, never hand-copied
- strict linting (golangci-lint, `tsc --strict`, ESLint, Prettier)
- tests that run against `spec/fixtures`
- one command that builds and tests everything on a fresh clone

This ADR sets the boundaries that every later issue builds on. It does not cover the spec format, the hub's domain model, storage, transport, the SDK's public API or the CLI's command structure. Each of those gets its own ADR before its code (see [Next ADRs](#next-adrs)).

## Decision

### 1. Top-level layout

```text
koopla/
├── go.mod, go.sum          one Go module for the whole repo (§2)
├── pyproject.toml, uv.lock one uv workspace for the Python packages (ADR-0033 §11)
├── .python-version         Python for development and CI (ADR-0033 §11)
├── package.json            private workspace root: dev tooling only
├── pnpm-workspace.yaml     workspace packages and pnpm settings (§3)
├── Makefile                the single entry point (§5)
├── tsconfig.base.json      strict compiler options every TS package extends
├── tsconfig.json           project references for `tsc -b`
├── eslint.config.js        one flat config, one root run
├── .prettierrc.json, .prettierignore
├── .golangci.yml
├── .nvmrc
├── .github/                CI workflow and a shared setup action (§8)
├── scripts/                repo-wide checks (check-todos.sh)
├── docs/adr/               ADRs, NNNN-kebab-title.md
├── design/                 @koopla/design: artboards and design tokens (ADR-0002)
├── spec/                   manifest and protocol schemas and fixtures: a Go package and an npm package
├── hub/                    the hub binary (Go)
├── sdk-js/                 @koopla/sdk
├── sdk-py/                 koopla, the Python SDK (ADR-0033)
├── cli/                    koopla, the CLI: bin `koopla` (ADR-0029 §10)
├── dashboard/              @koopla/dashboard (React, Vite, Tailwind), embedded in the hub
├── site/                   @koopla/site: koopla.dev, the website and docs (Astro), a static build (ADR-0027)
├── examples/               example apps, one folder each, and the quickstart (ADR-0018)
├── e2e/                    the end-to-end test: the hub, the CLI and the examples as processes (ADR-0018)
└── release/                @koopla/release: builds, smoke-tests and publishes the artefacts, drafts release notes (ADR-0029)
```

Product folders sit at the top level, without `packages/` or `apps/` grouping. With five packages, grouping adds path depth and nothing else, and one folder per licence keeps §7 easy to read. `adapters/` is reserved for MIT adapters. Adding any other top-level folder needs an update to this ADR. [ADR-0033](0033-python-sdk-api-schemas-transports-packaging-and-init.md) added `sdk-py/` and the Python workspace files.

### 2. Go: one module at the root

- `go.mod` sits at the repo root with module path `github.com/koopla-dev/koopla`, `go 1.27` and `toolchain go1.27.4`. CI reads the Go version from this file.
- `go.mod` declares `ignore node_modules`. Without it, `./...` walks into pnpm's `node_modules`, and some npm packages ship `.go` files that break `go vet ./...`. The directive has been checked with Go 1.27: it skips `node_modules` at any depth.
- Go code lives in two places:
  - **`spec/spec.go`** (package `spec`): uses `//go:embed` to export the schemas as bytes and the fixtures as an `fs.FS` ([ADR-0003](0003-spec-layout-versioning-and-consumption.md)). This is the only way Go code reads contracts: no copies, no generate step.
  - **`hub/`**: everything else, under `hub/internal/`. The compiler then stops any code outside `hub/` from importing hub code, which enforces the licence direction in §7.

Hub package layout:

```text
hub/
├── cmd/koopla-hub/          main: config and wiring. The only package that imports adapters.
└── internal/
    ├── domain/              the model and its rules as pure functions: apps, manifests, actions,
    │                        events, rules, contract compatibility, typed errors. No I/O.
    ├── core/                use cases (register app, route call, deliver event, apply rules,
    │                        check contract). Declares the ports it needs as interfaces.
    ├── store/sqlite/        storage adapter: implements core's store port (ADR-0005)
    ├── transport/httpapi/   the hub's HTTP API under /api/v1, for apps, the CLI and the
    │                        dashboard (ADR-0005)
    ├── transport/jsonrpc/   JSON-RPC 2.0 calls to apps: the outbound dispatcher that implements
    │                        core's port (ADR-0009)
    ├── transport/egress/    the outbound HTTP client and the URLs the hub may reach, shared by
    │                        jsonrpc, webhook and mcp. Implements no port (ADR-0019 §8)
    ├── transport/webhook/   posts audit entries to the operator's webhook: core's AuditSender
    │                        (ADR-0019 §8)
    ├── transport/smtp/      the hub's email through its operator's SMTP server: core's Mailer
    │                        and the email NotificationSender (ADR-0038 §6)
    ├── transport/slack/     a Slack channel's notifications: core's NotificationSender, through
    │                        egress (ADR-0038 §6)
    ├── transport/mcp/       MCP servers as apps: core's Caller for mcp apps and its MCPServers
    │                        port, on the official MCP Go SDK (ADR-0025)
    ├── dashboard/           serves the embedded dashboard build (§6)
    └── conformance/         tests only: runs the hub against spec/fixtures
```

To place code:

- A pure function of values goes in `domain`.
- Code that needs a port or a `context.Context` goes in `core`.
- Code that talks to SQL, HTTP, WebSocket or the filesystem goes in an adapter package named after its technology.

A directory is created when its first code lands. P0 creates only `cmd/koopla-hub` and `internal/conformance`. The import rules below apply from the first commit, enforced by depguard in `.golangci.yml`:

| Package                               | May import                                                                                                                                                                            |
| ------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `hub/internal/domain`                 | stdlib (excluding `net/...`, `database/...`, `os/exec`), `spec`. A third-party library needs an ADR.                                                                                  |
| `hub/internal/core`                   | `domain`, stdlib (excluding `net/http`, `database/sql`)                                                                                                                               |
| `store/*`, `transport/*`, `dashboard` | `core`, `domain`, `spec` and the libraries for their own technology. Never each other.                                                                                                |
| `transport/egress`                    | `domain` only, and no other transport. `jsonrpc`, `webhook` and `mcp`, which reach out, may import it.                                                                                |
| `transport/mcp`                       | as any transport, plus the MCP Go SDK, which no other package may import ([ADR-0025 §1](0025-mcp-servers-as-apps-lifecycles-tools-versions-and-pairing.md#1-what-changes-by-package)) |
| `hub/cmd/*`                           | anything                                                                                                                                                                              |

Go tests use the stdlib `testing` package and `github.com/google/go-cmp` for diffs. There is no assertion framework. Tests run with `go test -race -shuffle=on`. The `domain`, `core` and `transport` rules skip `_test.go` files, so tests there can use go-cmp, and the `core` and `transport` tests can run on the SQLite store ([ADR-0005 §9](0005-hub-core-storage-and-registry-api.md#9-tests)).

### 3. TypeScript: one pnpm workspace

`pnpm-workspace.yaml` lists `spec`, `design`, `sdk-js`, `cli`, `dashboard`, `site`, `examples/*`, `e2e` ([ADR-0018](0018-example-apps-and-the-end-to-end-test.md), [ADR-0027](0027-site-package-astro-tokens-demo-and-lighthouse.md)) and `release` ([ADR-0029](0029-release-pipeline-artefacts-signing-dry-runs-and-notes.md)).

| Folder       | Package                   | Build                              | Published?                  |
| ------------ | ------------------------- | ---------------------------------- | --------------------------- |
| `spec`       | `@koopla/spec`            | `tsc -b` → `dist/` (ADR-0004)      | from P3 (ADR-0003)          |
| `design`     | `@koopla/design`          | none (it exports `tokens.json`)    | never                       |
| `sdk-js`     | `@koopla/sdk`             | `tsc -b` → `dist/` (ESM + `.d.ts`) | from P3 (ADR-0029)          |
| `cli`        | `koopla` (bin `koopla`)   | `tsc -b` → `dist/`                 | from P3 (ADR-0029)          |
| `dashboard`  | `@koopla/dashboard`       | `vite build` → `dashboard/dist/`   | never (embedded in the hub) |
| `examples/*` | `@koopla-examples/<name>` | its own                            | never                       |
| `site`       | `@koopla/site`            | `astro build` → `site/dist/`       | never (a static site)       |
| `e2e`        | `@koopla/e2e`             | none (Vitest runs it)              | never                       |
| `release`    | `@koopla/release`         | none (Node runs its TS)            | never                       |

- Every package is `"private": true` until the P3 release pipeline turns on publishing for the ones that ship. The `@koopla` npm scope has to be claimed before then; if it is taken, only the package names change. [ADR-0029 §10](0029-release-pipeline-artefacts-signing-dry-runs-and-notes.md#10-npm-packages-and-the-clis-name) publishes `@koopla/spec`, `@koopla/sdk` and the CLI. The CLI, `@koopla/cli` until then, is renamed to the unscoped `koopla`, so `npx koopla` resolves to it.
- Every package is `"type": "module"` and ESM-only. Workspace dependencies use `workspace:*`.
- TS code reads contracts through the `@koopla/spec` package, for example `require.resolve("@koopla/spec/package.json")`. It never uses a relative path such as `../spec`.
- **Node** is pinned in `.nvmrc` to `24`, the LTS line our machines and runners use (maintained until 2028-04). The runtime range supported by published packages is decided in the SDK ADR.
- **pnpm** is pinned by `"packageManager": "pnpm@12.26.0"` in the root `package.json`, and pnpm switches to that version automatically. CI uses `pnpm/action-setup`, which reads the same field. Do not use Corepack: Node 25 and later no longer bundle it.
- **TypeScript** is pinned to 6.0.x, not 7. typescript-eslint 8.74 (current) supports only `typescript <6.1`, and type-aware linting is part of the quality bar. Moving to TS 7 is a one-line bump once typescript-eslint supports it.
- `tsconfig.base.json` turns on `strict` plus `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`, `noImplicitOverride`, `noImplicitReturns`, `noFallthroughCasesInSwitch`, `noPropertyAccessFromIndexSignature`, `verbatimModuleSyntax`, `isolatedModules` and `forceConsistentCasingInFileNames`. It targets ES2023 with `module`/`moduleResolution` set to `NodeNext`.
- The dashboard overrides the base config with `Bundler` resolution, `jsx: react-jsx` and DOM libs.
- The root `tsconfig.json` lists every package as a project reference, so a single `tsc -b` typechecks all of them in dependency order.
- Every TS package tests with Vitest. The dashboard adds jsdom and Testing Library.

> [ADR-0033 §11](0033-python-sdk-api-schemas-transports-packaging-and-init.md#11-packaging-and-tooling) adds a uv workspace beside this one: `koopla-spec` in `spec/`, `koopla` in `sdk-py/`, init's scanner in `cli/python/` and `examples/invoicer-py`, with Python 3.11 or later.

### 4. Lint and format: strict, zero warnings

| Tool                            | Covers                                  | Settings                                                                                                                                                                                                                                                                                                                                  |
| ------------------------------- | --------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| golangci-lint v2.15.0           | Go                                      | Linters: `linters.default: standard` plus bodyclose, depguard (§2), errname, errorlint, exhaustive, gocritic, gosec, misspell, nilerr, noctx, nolintlint (`require-specific`, `require-explanation`), revive, unconvert, unparam, usestdlibvars. Formatters: gofumpt, goimports with local prefix `github.com/koopla-dev/koopla`.         |
| tsc                             | TS                                      | `tsconfig.base.json` (§3)                                                                                                                                                                                                                                                                                                                 |
| ESLint 10 + typescript-eslint 8 | TS, TSX                                 | One flat config run from the root with `--max-warnings 0`. Uses `strictTypeChecked` and `stylisticTypeChecked` with `projectService`, and `@eslint-community/eslint-comments` (`require-description`, `no-unlimited-disable`). The dashboard adds `react-hooks` and `jsx-a11y` strict (WCAG 2.1 AA). `eslint-config-prettier` comes last. |
| Prettier 3                      | TS, JS, JSON, Markdown, YAML, CSS, HTML | Defaults; CI runs `prettier --check .`                                                                                                                                                                                                                                                                                                    |
| `scripts/check-todos.sh`        | all tracked files                       | Fails on `TODO`, `FIXME`, `XXX` or `HACK` unless it is written as `TODO(BORG-123)` or `TODO(#123)`. It skips itself and this ADR, which name the markers.                                                                                                                                                                                 |

- `eslint-plugin-jsx-a11y` 6.10.2 still declares a peer range of `eslint ≤9`, and ESLint 9 is out of support. It has been checked on ESLint 10.16 with TS 6.0.3: it reports violations correctly. Allow the peer through one scoped rule in `pnpm-workspace.yaml` (`peerDependencyRules.allowedVersions: { "eslint-plugin-jsx-a11y>eslint": "10" }`). Remove the rule when the plugin declares ESLint 10.
- Every `//nolint` and `eslint-disable` must name a specific rule and give a reason.

> [ADR-0033 §11](0033-python-sdk-api-schemas-transports-packaging-and-init.md#11-packaging-and-tooling) adds Python's: `ruff check` with every rule, `ruff format`, `mypy --strict` and import-linter. A `# noqa` names one rule and gives a reason.

### 5. One entry point: `make`

CI runs the same targets, so local runs match CI.

| Target             | What it does                                                                                                                                  |
| ------------------ | --------------------------------------------------------------------------------------------------------------------------------------------- |
| `make` (`all`)     | `install`, `build`, `test` and `conformance`. Needs only Go, Node and pnpm. This is the "fresh clone builds and tests every package" command. |
| `make install`     | `pnpm install --frozen-lockfile`. Go modules download on demand.                                                                              |
| `make build`       | `tsc -b`, the dashboard's `vite build`, `go build ./...`, and the binary `bin/koopla-hub`                                                     |
| `make test`        | Unit tests without conformance: `go test -race -shuffle=on` and `pnpm -r test`                                                                |
| `make conformance` | Only the conformance suites (§9)                                                                                                              |
| `make lint`        | golangci-lint, ESLint, `prettier --check`, `tsc -b` and `check-todos.sh`                                                                      |
| `make fmt`         | `golangci-lint fmt`, `prettier --write` and `eslint --fix`                                                                                    |
| `make e2e`         | Builds what it needs, then the end-to-end test ([ADR-0018 §5](0018-example-apps-and-the-end-to-end-test.md#5-make-and-ci))                    |
| `make site`        | Builds the site and checks its output ([ADR-0027 §10](0027-site-package-astro-tokens-demo-and-lighthouse.md#10-make-targets-and-the-ci-job))  |
| `make lighthouse`  | `make site`, then Lighthouse CI on `site/dist/` ([ADR-0027 §9](0027-site-package-astro-tokens-demo-and-lighthouse.md#9-lighthouse-in-ci))     |
| `make check`       | `lint`, `all`, `e2e` and `lighthouse`: everything CI enforces                                                                                 |
| `make dist`        | Every release artefact in `dist/`, for `KOOPLA_VERSION` (ADR-0029 §4)                                                                         |
| `make smoke`       | Installs and runs every artefact in `dist/` on this machine (ADR-0029 §8)                                                                     |
| `make draft-notes` | Drafts a release file from the PRs merged since the last tag (ADR-0029 §11)                                                                   |
| `make clean`       | Removes build outputs                                                                                                                         |

- The Makefile pins `GOLANGCI_LINT_VERSION`. `make lint` checks it against the installed `golangci-lint version` and stops with an install hint if they differ. CI installs the same version, so a mismatch fails CI.
- Keep the Makefile compatible with GNU Make 3.81, the version macOS ships: no `.ONESHELL`, no grouped targets.
- On Windows, use WSL. Native Windows development is revisited with P4 (desktop).

> [ADR-0033 §11](0033-python-sdk-api-schemas-transports-packaging-and-init.md#11-packaging-and-tooling) adds Python to `install`, `build`, `test`, `conformance`, `lint`, `fmt` and `e2e`. `make` then needs uv too, which installs Python.

### 6. How the dashboard is embedded

- `dashboard/` builds to `dashboard/dist/` and knows nothing about the hub.
- When the hub starts serving the dashboard (P1), `make build` copies that output into `hub/internal/dashboard/dist/`. The directory is gitignored except for a committed `.gitkeep`, and the hub embeds it with `//go:embed all:dist`.
- Go still compiles, tests and lints without a dashboard build. In that case the hub answers dashboard routes with a plain "dashboard not built" response.
- P0 creates nothing under `hub/internal/dashboard/`.
- [ADR-0008 §2](0008-dashboard-serving-live-updates-and-theming.md#2-the-hub-serves-the-build) decides how the hub serves the build: SPA fallback, caching and security headers.

### 7. Licence per folder

| Path                                                                    | Licence       | Why                                                                                |
| ----------------------------------------------------------------------- | ------------- | ---------------------------------------------------------------------------------- |
| `hub/`, `dashboard/`                                                    | AGPL-3.0-only | The dashboard ships inside the hub binary, so it takes the hub's licence.          |
| `spec/`                                                                 | Apache-2.0    | Owner decision.                                                                    |
| `sdk-js/`, `sdk-py/`, `cli/`, `adapters/` (later), `examples/`, `site/` | MIT           | Owner decision. Examples and the site's docs are meant to be copied (ADR-0027 §1). |
| `design/`                                                               | MIT           | Every package, including the MIT CLI, may use the tokens (ADR-0002).               |
| Everything else (root config, `scripts/`, `docs/`, `.github/`, `e2e/`)  | AGPL-3.0-only | Covered by the root `LICENSE`.                                                     |

- The root `LICENSE` holds the AGPL-3.0 text, so GitHub labels the repo by its main product. `LICENSING.md` lists this table, following the pattern Grafana uses.
- Every folder named in the table carries its own full `LICENSE` file, because each published artefact must include its licence.
- Every `package.json` sets the matching SPDX `license` field.
- Code may depend only on code under the same licence or a permissive one. AGPL code may use Apache-2.0 or MIT code. Apache-2.0 and MIT code may use each other (the MIT SDK and CLI depend on the Apache-2.0 `@koopla/spec`, ADR-0003), and never import AGPL code. Go's `internal/` rule enforces this for Go. In the workspace, `@koopla/dashboard` is private and no package may depend on it.
- We choose `-only` over `-or-later` so the licence stays the version the owner chose. This can still be changed while we hold all the copyright, which ends with the first outside contribution. Whether to require a CLA or DCO is a P3 question.

### 8. CI

The workflow is `.github/workflows/ci.yml`.

- **Triggers:** `pull_request`, and `push` to `main`.
- **Permissions:** `contents: read`.
- **Concurrency:** a new push to the same PR cancels the older run.
- **Runners:** `ubuntu-latest` only. macOS and Windows join in P4 with the desktop transport. The release workflow, `.github/workflows/release.yml`, already smoke-tests the release artefacts on Linux, macOS and Windows ([ADR-0029 §3](0029-release-pipeline-artefacts-signing-dry-runs-and-notes.md#3-one-workflow-two-modes)). It runs on `v*` tags and on PRs that touch release files, and it is not part of `ci`.
- **Timeout:** `timeout-minutes: 10` on every job.

Each job starts with the local composite action `.github/actions/setup`. It runs `setup-go` (version from `go.mod`, with module cache), `pnpm/action-setup`, `setup-node` (version from `.nvmrc`, with pnpm cache) and `make install`. The jobs run in parallel:

| Job           | Runs                                                                                                                                                            |
| ------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `lint`        | `golangci/golangci-lint-action` with `install-only: true` and the pinned version, then `make lint`                                                              |
| `test`        | `make test`                                                                                                                                                     |
| `conformance` | `make conformance`                                                                                                                                              |
| `build`       | `make build`                                                                                                                                                    |
| `e2e`         | `make e2e` ([ADR-0018 §5](0018-example-apps-and-the-end-to-end-test.md#5-make-and-ci))                                                                          |
| `site`        | `make lighthouse`, and uploads the build and the reports ([ADR-0027 §10](0027-site-package-astro-tokens-demo-and-lighthouse.md#10-make-targets-and-the-ci-job)) |
| `ci`          | Needs every job above, runs with `if: always()`, and fails unless all passed. This is the one check to require.                                                 |

- First-party `actions/*` are referenced by major tag. Third-party actions (pnpm, golangci) are pinned to a full commit SHA with a version comment.
- **Enforcement:** GitHub Free offers neither branch protection nor rulesets on private organisation repos. Until the repo goes public at P3, the QA merge gate (`gh pr checks --watch`) is the only enforcement. At P3, add a ruleset that requires `ci`. The repo is already set to squash-merge only, with branches deleted on merge.
- **Budget:** a private repo on the free plan gets 2,000 Actions minutes a month. One push costs about 8–10 runner-minutes. If we approach the cap, merge `conformance` and `lint` into fewer jobs before paying for more.

> [ADR-0033 §11](0033-python-sdk-api-schemas-transports-packaging-and-init.md#11-packaging-and-tooling): the setup action installs uv, and the `test` and `conformance` jobs gain a Python 3.11 entry with the lowest allowed dependency versions.

### 9. Conformance runner (in P0: wired but trivial)

[ADR-0004](0004-conformance-fixtures-checker-and-runner.md) replaces this section's P0 runner with the shared runners in `spec/` and adds the CLI's suite. The `conformance` script and the `test` script's exclusion stay as described here.

- BORG-390 adds the spec's own examples as the first fixtures ([ADR-0003](0003-spec-layout-versioning-and-consumption.md) §5). BORG-391 owns the rest of the suite.
- **Go:** `hub/internal/conformance/` walks `spec.Fixtures` for `*.json` files and runs one subtest per file. The P0 assertion is only that each file parses as JSON. Zero fixtures pass, and the test logs the count.
- **TS:** `sdk-js/test/conformance/` does the same walk through `@koopla/spec`. Each package exposes it as its `conformance` script, and its `test` script excludes `test/conformance/`.
- BORG-391 replaces the P0 assertion with real behaviour and adds a guard that fails when no fixtures are found.

## Options considered

- **One Go module per folder** (`hub/go.mod` plus `spec/go.mod`, tied together with `go.work` and `replace`). This makes the module boundary match the licence boundary. It needs two modules, a workspace file and a replace directive just to embed the schemas, and `internal/` already gives us the import boundary. Rejected.
- **A hub-only Go module plus `go generate` copying the schemas into the hub.** This duplicates spec files in the repo and needs a drift check. Rejected.
- **`packages/*` and `apps/*` grouping.** Nothing is gained at five packages. Rejected.
- **pnpm scripts, Turborepo, just or Taskfile as the entry point.**
  - pnpm scripts would make Go-only work depend on Node and would turn cross-language commands into JSON strings.
  - just and Taskfile are extra installs.
  - Turborepo's caching does not pay off at this size. Revisit it if CI takes longer than about 10 minutes.
  - Make is already on macOS, Linux and CI runners. Chosen.
- **TypeScript 7.** Blocked by typescript-eslint (§3).
- **ESLint 9 for jsx-a11y's peer range.** ESLint 9 is out of support. Rejected in favour of the scoped peer rule (§4).

## Consequences

- A fresh clone needs Go, Node and pnpm. Running `make lint` also needs golangci-lint.
- Boundaries are enforced by tools (`internal/`, depguard, workspace dependencies, ESLint), not only by review.
- CI runs exactly the `make` targets, so every CI failure reproduces locally.
- Hub and spec share one Go module version, under the product's `v*` tags. A future Go SDK (MIT) should be its own nested module so that its users don't download hub code. We decide that when the SDK exists.
- Until typescript-eslint supports TS 7, typechecking is slower than it could be.
- Native Windows development is unsupported until P4.
- While the repo is private, nothing technically stops a merge with red CI; the QA gate is the control.

## Next ADRs

Each is written before its code:

- **Hub core:** domain model, ports, typed errors and manifest validation. Decided in [ADR-0005](0005-hub-core-storage-and-registry-api.md).
- **Storage:** SQLite driver and migrations. Decided in [ADR-0005](0005-hub-core-storage-and-registry-api.md).
- **Transport:** JSON-RPC 2.0 calls to apps over HTTPS, including how the hub authenticates those calls. Decided in [ADR-0009](0009-hub-calls-to-apps.md). The hub's own HTTP API is decided in [ADR-0005](0005-hub-core-storage-and-registry-api.md), and how apps and the operator authenticate to the hub in [ADR-0007](0007-hub-authentication-pairing-tokens-and-scopes.md).
- **JS SDK public API**, including the Node versions it supports. Decided in [ADR-0011](0011-js-sdk-public-api.md).
- **CLI command structure and output.** Decided in [ADR-0006](0006-cli-structure-output-kit-and-errors.md).
- **How Go and TS types are derived from the `spec/` schemas.** Decided in [ADR-0003](0003-spec-layout-versioning-and-consumption.md).
- **Where the shared design tokens live and how the dashboard consumes them.** Decided in [ADR-0002](0002-design-tokens.md).

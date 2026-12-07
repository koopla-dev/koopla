# Contributing

## Prerequisites

| Tool          | Version                                     | Notes                                                                                                 |
| ------------- | ------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| Go            | 1.27 or later                               | `go.mod` pins the toolchain, and Go downloads it on demand.                                           |
| Node          | 24 (`.nvmrc`)                               | `nvm use` or `fnm use` picks it up.                                                                   |
| pnpm          | 10 or later                                 | The `packageManager` field pins 12.26.0, and pnpm switches to it. `make install` stops on older pnpm. |
| golangci-lint | 2.15.0                                      | Only for `make lint`. The target prints an install command if the version differs.                    |
| GNU Make      | 3.81 or later (the one macOS ships is fine) |                                                                                                       |

On Windows, use WSL.

## Make targets

`make` is the single entry point, and CI runs the same targets.

| Target             | What it does                                                                                      |
| ------------------ | ------------------------------------------------------------------------------------------------- |
| `make`             | `install`, `build`, `test` and `conformance`: builds and tests all                                |
| `make install`     | `pnpm install --frozen-lockfile`                                                                  |
| `make build`       | `tsc -b`, the dashboard and site builds, `go build`, the hub with the dashboard embedded          |
| `make test`        | Unit tests for every package, without conformance                                                 |
| `make conformance` | The conformance suites, which run against `spec/fixtures`                                         |
| `make e2e`         | The quickstart and MCP apps end to end, on the hub, the CLI and the examples (ADR-0018, ADR-0025) |
| `make readme-demo` | Captures the README's demo from a real run and redraws its images. Not run in CI                  |
| `make site`        | Builds koopla.dev into `site/dist/` and checks the built pages (ADR-0027)                         |
| `make lighthouse`  | `make site`, then Lighthouse CI on `site/dist/`. Needs Google Chrome                              |
| `make lint`        | golangci-lint, `tsc -b`, `astro check`, ESLint, Prettier and `check-todos.sh`                     |
| `make fmt`         | Rewrites Go, TS and other files in their canonical format                                         |
| `make check`       | `lint`, `make`, `e2e` and `lighthouse`: everything CI enforces. Run it before you push.           |
| `make clean`       | Removes build outputs                                                                             |

## Guides for coding agents

[`AGENTS.md`](AGENTS.md) at the root describes the architecture on one page. Each package has its own `AGENTS.md` with its commands, boundaries and the artboards it implements, plus a `CLAUDE.md` that imports it. A PR that changes any of those updates the matching `AGENTS.md`.

## Architecture decisions

Boundaries such as the repo layout, hub internals, storage, transport, the SDK's public API and the CLI's commands are decided in ADRs under [`docs/adr/`](docs/adr/).

- Write the ADR before the code that depends on it.
- Follow the ADRs. If the code has to diverge, update the ADR in the same PR.
- Tests come first and run against the shared fixtures in `spec/fixtures`. Contracts are read from `spec/`, never copied.

## TODOs

A `TODO`, `FIXME`, `XXX` or `HACK` marker must name the issue that resolves it, as `TODO(BORG-123)` or `TODO(#123)`. `scripts/check-todos.sh` fails the build on any other form.

Every `//nolint` and `eslint-disable` comment names a specific rule and gives a reason.

## Pull requests

- Never push to `main`. Every change goes through a PR.
- Start the PR title with the issue key, for example `BORG-123: Add the app registry`.
- Keep PRs small: one capability or one design artboard each.
- The `ci` check must be green. It passes only when every other job in `.github/workflows/ci.yml` passes.
- PRs are squash-merged, and the branch is deleted on merge.
- UI PRs include screenshots next to the matching artboard and name any deviation with a reason.

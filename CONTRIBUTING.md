# Contributing

## Prerequisites

| Tool          | Version                                     | Notes                                                                                                 |
| ------------- | ------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| Go            | 1.27 or later                               | `go.mod` pins the toolchain, and Go downloads it on demand.                                           |
| Node          | 24 (`.nvmrc`)                               | `nvm use` or `fnm use` picks it up.                                                                   |
| pnpm          | 10 or later                                 | The `packageManager` field pins 12.26.0, and pnpm switches to it. `make install` stops on older pnpm. |
| uv            | 0.10.12                                     | `pyproject.toml` pins it. uv installs the Python that `.python-version` pins, so no system Python.    |
| golangci-lint | 2.15.0                                      | Only for `make lint`. The target prints an install command if the version differs.                    |
| shellcheck    | any recent                                  | Only for `make lint`, on `release/*.sh`.                                                              |
| GoReleaser    | 2.20.5                                      | Only for `make dist`. The target prints an install command if the version differs.                    |
| GNU Make      | 3.81 or later (the one macOS ships is fine) |                                                                                                       |

On Windows, use WSL.

## Make targets

`make` is the single entry point, and CI runs the same targets.

| Target             | What it does                                                                                                                                                             |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `make`             | `install`, `build`, `test` and `conformance`: builds and tests all                                                                                                       |
| `make install`     | `pnpm install --frozen-lockfile` and `uv sync --all-packages --frozen`                                                                                                   |
| `make build`       | `tsc -b`, the dashboard and site builds, `go build`, the hub with the dashboard embedded, and the Python wheels                                                          |
| `make test`        | Unit tests for every package, without conformance                                                                                                                        |
| `make conformance` | The conformance suites, which run against `spec/fixtures`                                                                                                                |
| `make e2e`         | The quickstart, MCP apps, a desktop app and `koopla dev` end to end, on the hub, the CLI and the examples (ADR-0018, ADR-0025, ADR-0031, ADR-0036)                       |
| `make dev-load`    | Runs `koopla dev` full screen at 160 × 44 under `script(1)` at 50 events a second, and writes its frame rate, key latency and a screenshot to `e2e/.out/`. Not run in CI |
| `make readme-demo` | Captures the README's demo from a real run and redraws its images. Not run in CI                                                                                         |
| `make site`        | Builds koopla.dev into `site/dist/` and checks the built pages (ADR-0027)                                                                                                |
| `make lighthouse`  | `make site`, then Lighthouse CI on `site/dist/`. Needs Google Chrome                                                                                                     |
| `make lint`        | golangci-lint, `tsc -b`, `astro check`, ESLint, Prettier, ruff, mypy, import-linter, shellcheck and `check-todos.sh`                                                     |
| `make fmt`         | Rewrites Go, TS and other files in their canonical format                                                                                                                |
| `make check`       | `lint`, `make`, `e2e` and `lighthouse`: everything CI enforces. Run it before you push.                                                                                  |
| `make clean`       | Removes build outputs                                                                                                                                                    |
| `make dist`        | Every release artefact in `dist/`, for `KOOPLA_VERSION` (ADR-0029 §4)                                                                                                    |
| `make smoke`       | Installs and runs every artefact in `dist/` on this machine (ADR-0029 §8)                                                                                                |
| `make draft-notes` | Drafts `site/src/content/releases/<VERSION>.md` from the PRs merged since the last tag (§11)                                                                             |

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
- Every PR body ends with a `## Changelog` section, which the release notes are drafted from ([ADR-0029 §11](docs/adr/0029-release-pipeline-artefacts-signing-dry-runs-and-notes.md#11-release-notes)). Write `none` when users won't notice the change. Otherwise write a fenced `yaml` list of changes, each with a `kind` (`added`, `changed`, `deprecated`, `removed`, `fixed` or `security`), an `area` (`hub`, `cli`, `sdk` or `spec`) and one line of `text`. A breaking change adds `breaking: true` and a `migrate` line that says how to move. Leave out `pr`: the drafter adds it. Write `text` for someone who uses Koopla, not for a reviewer: what they can do now or what behaves differently, in one line of about 90 characters or fewer, with no full stop. Name commands, flags and files in backticks, and quote a `text` that starts with one.

  ````md
  ## Changelog

  ```yaml
  - kind: added
    area: cli
    text: "`koopla test` says when koopla.json is behind the code"
  ```
  ````

## Releases

A release is a `vX.Y.Z` tag on a commit in `main`, and only a person pushes it ([ADR-0029](docs/adr/0029-release-pipeline-artefacts-signing-dry-runs-and-notes.md)). Before the tag, run `make draft-notes VERSION=X.Y.Z`, write the title and the summary in the file it drafts, and merge that in a release PR. The tag then runs `.github/workflows/release.yml`, which builds every artefact, installs each one on Linux, macOS and Windows, and publishes the same files. A PR that touches release files runs the same workflow as a dry run.

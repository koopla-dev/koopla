# Koopla: guide for coding agents

Koopla is a hub that lets apps use each other's actions and events, with no AI at runtime. This file is the architecture on one page and the rules that hold everywhere. Every package has its own `AGENTS.md` with its commands, boundaries and designs: read it before you change code in that package.

## Architecture

```mermaid
flowchart LR
  appA["App + SDK"] -- "manifest, events" --> hub["Hub"]
  hub -- "action calls (JSON-RPC 2.0)" --> appB["App + SDK"]
  appC["Desktop app + SDK"] -- "WebSocket it opens" --> hub
  cli["koopla CLI"] -- "rules from git" --> hub
  hub -- "serves" --> dash["Dashboard"]
```

An app publishes its manifest when it connects. The hub validates and versions it, checks it against every rule that uses the app, and pauses or refuses rules a new version would break. Rules live in git and reach the hub through the CLI. Each rule wires an event to an action, and the hub calls that action: a web app at its URL, a desktop app on the WebSocket it keeps open to the hub, which holds its calls while it is closed. Nothing at runtime is decided by AI.

### Packages

| Folder                              | Job                                                                                                                                                                                                                                      | Depends on                               |
| ----------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------- |
| [`spec/`](spec/AGENTS.md)           | The contract: schemas, the specification, shared fixtures, the checker, call signatures, rule maps, the compatibility checker, MCP tool translation and the runner                                                                       | nothing                                  |
| [`design/`](design/AGENTS.md)       | Every canvas artboard (PNG and source) and `tokens.json`                                                                                                                                                                                 | nothing                                  |
| [`hub/`](hub/AGENTS.md)             | `koopla-hub`, one Go binary: registry, routing, rules and contract checks; serves the dashboard                                                                                                                                          | `spec`                                   |
| [`sdk-js/`](sdk-js/AGENTS.md)       | `@koopla/sdk`: what a JS or TS app uses to join a hub                                                                                                                                                                                    | `spec`                                   |
| [`sdk-py/`](sdk-py/AGENTS.md)       | `koopla` on PyPI: what a Python app (FastAPI, Flask or any other) uses to join a hub                                                                                                                                                     | `spec` (`koopla-spec`)                   |
| [`adapters/`](adapters/AGENTS.md)   | Adapters: processes that bring an app whose code can't change into a hub. `@koopla/adapter-openapi` serves any API that publishes an OpenAPI document; `@koopla/adapter-shortcuts` serves the shortcuts on a Mac, after its owner agrees | `sdk-js`, `spec`                         |
| [`cli/`](cli/AGENTS.md)             | `koopla`, the CLI; `koopla init` reads Python apps with its scanner in `cli/python/`; `koopla dev` shows a throwaway hub, its apps, events and rules live in the terminal                                                                | `spec`                                   |
| [`dashboard/`](dashboard/AGENTS.md) | `@koopla/dashboard`: the hub's web UI, embedded in the binary                                                                                                                                                                            | `design` (tokens, BORG-403)              |
| [`examples/`](examples/AGENTS.md)   | The example apps that talk through Koopla, the FastAPI invoicer, the MCP mailer, the billing API with no Koopla code and its adapter, and the quickstart                                                                                 | `sdk-js`, `sdk-py`, `cli` (dev)          |
| [`site/`](site/AGENTS.md)           | `@koopla/site`: koopla.dev, one static Astro build: the landing page, the docs, the spec page and the changelog                                                                                                                          | `design`, `spec`, `cli` (its reference)  |
| [`release/`](release/AGENTS.md)     | `@koopla/release`: builds, smoke-tests and publishes the release artefacts, and drafts the release notes                                                                                                                                 | nothing; the rest as files and processes |
| [`e2e/`](e2e/AGENTS.md)             | `@koopla/e2e`: the quickstart, MCP apps, `koopla dev` and the OpenAPI adapter end to end, on the hub, the CLI and the examples (the MCP mailer too) as processes                                                                         | `spec` (types); the rest as processes    |

- **Dependencies point inward**, towards `spec` and `design`. Imports also follow the licences in [LICENSING.md](LICENSING.md): AGPL code (`hub`, `dashboard`) may use anything, and nothing imports AGPL code.
- **Contracts come from `spec/` only.** Go reads it through the `spec` package, TypeScript through `@koopla/spec` and Python through `koopla-spec` (`spec/python/`), never through a relative path or a copy. Documents are checked with the spec's checker (`spec/validate`, `@koopla/spec/validate`, `koopla_spec.validate`), and each package wraps its problems in its own typed errors ([ADR-0004 §4](docs/adr/0004-conformance-fixtures-checker-and-runner.md#4-one-checker-per-language-in-spec)).
- **The hub is layered:** `cmd/koopla-hub` wires adapters, adapters (store, transport, dashboard) implement the ports that `core` declares, and `domain` is pure. depguard enforces the import rules in [ADR-0001 §2](docs/adr/0001-monorepo-layout-and-toolchain.md#2-go-one-module-at-the-root).
- **The dashboard knows nothing about the hub's code.** The hub embeds its build output ([ADR-0001 §6](docs/adr/0001-monorepo-layout-and-toolchain.md#6-how-the-dashboard-is-embedded)).

The root `README.md` is not a package. It implements `design/artboards/site/github-readme.png` (`design/source/Repo.dc.html`) to [`design/specs/readme.md`](design/specs/readme.md). Its images in `.github/readme/` are generated: `design/` draws them from the tokens and the demo's transcript, which `e2e/readme/capture.ts` records from a real run (`make readme-demo`). `design`'s tests fail when they or the README's captured blocks are stale.

### Decisions live in ADRs

[`docs/adr/README.md`](docs/adr/README.md) indexes them. Before you add code at a boundary (hub core, storage, transport, the SDK's public API, the CLI's commands), find its ADR. If there is none, it is written first; ADR-0001's "Next ADRs" lists the ones due. Code that has to diverge from an ADR updates it in the same PR.

## Phases

Issue titles start with their phase, and work goes in phase order.

- **P0 Foundations:** monorepo, spec 0.1, shared fixtures, these files
- **P1 Two apps talking:** hub registry, routing and rules, JS SDK, CLI `init`, `pair` and `rules apply`, dashboard Overview and Events
- **P2 Trust:** contract checks, `koopla test`, auto-pause, replay, audit log, Rules and Contracts pages, MCP apps
- **P3 Public v0.1:** website, docs, README, release pipeline
- **P4 v0.2 Desktop:** WebSocket transport, local daemon, Python SDK, `koopla dev`
- **Later:** adapters, OS bridges, large-hub views, members and notifications

## Commands

Run from the repo root. [CONTRIBUTING.md](CONTRIBUTING.md) lists the tool versions and every `make` target; each package's `AGENTS.md` has the faster commands scoped to it.

```sh
make install      # after cloning and whenever pnpm-lock.yaml changes
make              # build, test and conformance
make e2e          # the quickstart, MCP apps, koopla dev and the OpenAPI adapter end to end: the hub, the CLI and the examples (ADR-0018, ADR-0025, ADR-0036, ADR-0037)
make check        # everything CI enforces: run it before you push
make fmt          # rewrite Go, TS, JSON and Markdown in their canonical format
```

- `make install` stops unless pnpm is 10 or later, and prints how to upgrade. Older pnpm can't switch to the version that `package.json` pins, and fails on the lockfile with `ERR_PNPM_BROKEN_LOCKFILE`.
- `make lint` stops unless `golangci-lint version --short` is exactly the version pinned in the `Makefile`, and prints the install command.
- The SDK and CLI conformance tests import `@koopla/spec` from its `dist/`. Run `make build-spec` before running them on their own, and again after changing `spec/src/`. Otherwise they fail with `Cannot find package '@koopla/spec/conformance'` or test the old checker. The CLI's `koopla init` tests also read `@koopla/sdk`'s types from `sdk-js/dist/`: `make build-sdk` builds it. The site's content tests read `koopla/reference` from `cli/dist/`: `make build-cli` builds it, and `make test` runs all three.

## Conventions

- **Tests first**, against `spec/fixtures` through the conformance runner. A package that gains its own code for a kind of document switches its conformance subject from the checker in the same PR ([ADR-0004 §5](docs/adr/0004-conformance-fixtures-checker-and-runner.md#5-who-runs-the-suite)).
- **Errors are typed.** Callers branch on `errors.Is`, `errors.As` or a TypeScript type, and messages are for people only.
- **Markers name an issue:** `TODO(BORG-123)` or `TODO(#123)`. `//nolint:<linter> // <reason>` and `// eslint-disable-next-line <rule> -- <reason>` name the rule and give a reason. `scripts/check-todos.sh` and the linters enforce this.
- **The designs in `design/` are the target** for layout, spacing, type, colour, copy and states. UI values come from `design/tokens.json` ([ADR-0002](docs/adr/0002-design-tokens.md)). When an artboard disagrees with the spec or an ADR, the spec or ADR wins: build to it, name the deviation in the PR and add it to "Known issues in the canvas" in [`design/README.md`](design/README.md).
- **PRs** follow [CONTRIBUTING.md](CONTRIBUTING.md#pull-requests): title `BORG-123: ...`, one capability or one artboard, `make check` green, and screenshots beside the artboard for UI. Every PR body ends with a `## Changelog` section: `none`, or a fenced `yaml` list of changes the release notes are drafted from ([ADR-0029 §11](docs/adr/0029-release-pipeline-artefacts-signing-dry-runs-and-notes.md#11-release-notes)). `gh pr create --body` skips templates, so write it yourself.
- **Never push a `v*` tag.** A release tag is a human step; the release workflow's dry run is how a PR tests the pipeline.
- **These files stay current.** A PR that changes a package's commands, boundaries or artboards updates its `AGENTS.md`. A new package gets an `AGENTS.md` and a `CLAUDE.md` that holds only `@AGENTS.md`: Claude Code reads `AGENTS.md` only when no `CLAUDE.md` sits in or above the working directory.

# cli/: guide for coding agents

`koopla`, the CLI package (named `@koopla/cli` until [ADR-0029 §10](../docs/adr/0029-release-pipeline-artefacts-signing-dry-runs-and-notes.md#10-npm-packages-and-the-clis-name)), the `koopla` command: it describes an app in a manifest, pairs it with a hub, applies rules from git and tests contracts. MIT, ESM only, published from P3. It has its output kit, router and help, `koopla init` ([ADR-0014](../docs/adr/0014-koopla-init-finders-schemas-and-re-runs.md)), `koopla pair` ([ADR-0016](../docs/adr/0016-koopla-pair-finding-the-hub-contract-check-and-the-token.md)), which with `--mcp <url>` pairs an MCP server instead, reading no `koopla.json` and writing no file ([ADR-0025 §7](../docs/adr/0025-mcp-servers-as-apps-lifecycles-tools-versions-and-pairing.md#7-pairing-an-mcp-server)), and gives the hub the server's bearer token when the server needs one: asked with a secret prompt only after the hub says so, or piped with `--bearer-stdin`, and never printed ([ADR-0030 §8](../docs/adr/0030-mcp-server-credentials-bearer-tokens-sealed-storage-and-revocation.md#8-the-cli-koopla-pair---mcp)), `koopla rules apply` and `rules rollback` ([ADR-0017](../docs/adr/0017-koopla-rules-apply-rollback-audit-and-last-ran.md)), `koopla rules pull`, which writes the drafts saved in the dashboard into their rule files, keeping each file's comments ([ADR-0026 §3](../docs/adr/0026-rules-page-drafts-preview-and-read-model.md#3-getting-a-draft-into-git)), `koopla test`, which checks this app's `koopla.json` against its live contract on the hub, in CI or on a laptop ([ADR-0021](../docs/adr/0021-koopla-test-the-check-endpoint-ci-tokens-and-output.md)), and `koopla audit verify`, which asks the hub to check its audit log's hash chain and names every broken entry ([ADR-0019 §5](../docs/adr/0019-audit-log-hash-chain-verify-export-and-webhook.md#5-verifying-get-apiv1auditverify-and-koopla-audit-verify)). [`README.md`](README.md) is the package's page for its users, with the GitHub workflow for contract tests in CI. It also has `koopla replay`, which plans a replay of failed calls, asks, starts it and waits for the result ([ADR-0024 §10](../docs/adr/0024-replay-runs-selection-rule-versions-and-audit.md#10-koopla-replay)), and `koopla daemon start`, `stop` and `status`, which run `koopla-hub --home` as the local daemon at every login through a LaunchAgent, a systemd user unit or the HKCU Run key; on the daemon, `pair` makes its own code and the operator's commands read its operator-token file ([ADR-0032](../docs/adr/0032-local-daemon-single-user-hub-autostart-and-discovery.md)).

## Commands

Run from the repo root.

```sh
make build-spec build-sdk                # first: the tests import @koopla/spec and the fixture apps @koopla/sdk from their dist/
pnpm exec tsc -b cli                     # typechecks and builds to cli/dist
node cli/dist/main.js --version          # runs the built CLI
pnpm --filter koopla test           # unit and snapshot tests; writes snapshot files that don't exist yet
pnpm --filter koopla test -u        # rewrites snapshots after an intended output change: review the diff
pnpm --filter koopla conformance    # runs against spec/fixtures
pnpm exec eslint --max-warnings 0 cli
pnpm exec prettier --check cli
make check                               # before you push
```

## Layout

[ADR-0006](../docs/adr/0006-cli-structure-output-kit-and-errors.md) sets it, and [`OUTPUT.md`](OUTPUT.md) holds the values: symbols, colours, modes, errors, prompts and long data.

```text
src/main.ts      the only file that touches process: builds the Host, signals, exit code
src/host.ts      Host: what main.ts hands to run(), and what tests fake; with the platform, the home directory, the uid, a detached spawn and kill for the daemon (ADR-0032 §6), and spawn, a child koopla waits for (the dev hub, an editor), and its own pid (ADR-0033 §2)
src/cli.ts       run(): global flags, modes, routing, the one place that catches
src/reference.ts koopla/reference: the registry, flags and codes as plain data for the docs site (ADR-0028 §6)
src/kit/         the output kit; other folders import only kit/index.ts
src/router/      defineCommand, routing, did-you-mean and generated help; the last argument may repeat, shown as [id...]
src/commands/    one defineCommand per file or folder, listed in commands/index.ts; commands/test/ is koopla test (ADR-0021 §4); commands/pair/ has an app's session in index.ts, an MCP server's in mcp.ts (bearer.ts checks its token against the spec's BearerToken), and the steps both share in connect.ts; commands/dev/rules.ts merges the rules folder into the dev hub's set by source, and builds t's preview request (ADR-0033 §7)
src/commands/shared/  what several commands say or do, defining no command: plan.ts words a change to koopla.json for init's plan and test's drift (ADR-0021 §11.4); pairing.ts is pairing an app with its koopla.json, step by step, for pair and dev, with its errors, its files and the .gitignore check in pairing-*.ts; rule-problems.ts is where a hub's rule problem points and what an unreadable rule file says, for rules and dev (ADR-0033 §4, §7)
src/manifest/    turns an app's code into koopla.json: finders, schemas, merge (ADR-0014 §1); offers.ts, what init offers and chooses by default; drift.ts, what init --yes would change, for koopla test (ADR-0021 §11)
src/hub/         the hub client: addresses, the probe, requests and the hub's problems as errors (ADR-0016 §1, ADR-0017 §1, ADR-0021 §4, ADR-0024 §10); an MCP server that wants authorization is ServerAuthorizationError, which pair words (ADR-0030 §8)
src/rules/       the rules folder: reads, parses and checks rule files, locates problems, asks git, diffs rules (ADR-0017 §1); pull.ts writes drafts into it, and edit.ts changes a file's document keeping every line the change doesn't touch (ADR-0026 §3)
src/locate.ts    a pointer → its line and column in a parsed YAML or JSON file, for rules/ and test (ADR-0021 §4)
src/env-file.ts  reads .env.local, for pair and the operator's commands; koopla dev's block: writes its values with a comment line saying what they replaced, puts them back, and writes the file atomically (ADR-0033 §4)
src/daemon/      the local daemon on this machine, with no Ui: its home, the hub binary, each OS's login entry (entries/), hub.json and the token file, and whether a hub address is the daemon (ADR-0032 §3–§5, §7); commands/daemon/ words it
src/devhub/      koopla dev's hub, with no Ui: owns one as a child in a throwaway home, or joins another koopla dev's through the pointer <Koopla home>/dev-hub.json, clears a stale pointer, stops it; DevHubStartError, which commands/dev words (ADR-0033 §2, §3)
src/operator.ts  the hub and the operator token for the rules, audit and replay commands: operatorOf, with the daemon's file as its last source, its errors, W-PLAIN-HTTP (ADR-0017 §2, ADR-0032 §7)
test/support/    the fake Host, its clock, its sleep, its random token and what's piped to its stdin, the screen replay, the five-mode snapshot helper (whose `secret` fails a run that writes it anywhere), fixture-app copies, a scripted hub (which also answers an MCP pairing), a rules hub that plans from the documents sent and lists and lands drafts, and a replay hub that answers each read in turn
test/support/machine.ts  a scripted machine for koopla daemon: a home at a fixed path, launchctl, systemctl, the hub binary, its processes and port 7400
test/support/dev-hub.ts  a scripted machine for devhub/: the Koopla home, the temp folder, the hub binary's children as FakeChilds that write hub.json and stop when their stdin closes, port 7400, and a clock its sleep moves
test/daemon/     daemon/'s unit tests; golden/ holds the plist, the unit and the PowerShell scripts for a home that needs every kind of quoting
test/fixtures/apps/  apps init and test's drift check run on, with real types from the dev dependencies; their line numbers are in snapshots. copyApp() can leave packages out of an app's node_modules, or give it none, as express-orders-js runs without @types/express
test/__snapshots__/  <name>.<mode>.txt: colour written as {g}✓{/}, like the artboard scripts
```

## Boundaries

- It may import `@koopla/spec` and npm libraries. `typescript` is loaded at run time only by `src/manifest/program.ts`; everything else imports its types (ESLint). It never imports AGPL code (`hub/`, `dashboard/`): it reaches a hub over the network only.
- Imports point inward: `main` → `cli` → `router` and `commands` → `hub`, `manifest`, `rules`, `locate` and `kit`. Command folders may import `commands/shared/`, and never each other. The kit knows nothing about commands or the hub, `hub` imports neither `commands`, `manifest` nor `rules`, and `rules` has no Ui, prompts or hub: it returns what it found, and `commands/rules` words it.
- The daemon commands reach the OS only through the Host: `ctx.exec` for `launchctl`, `systemctl` and PowerShell (always `-EncodedCommand`, since exec runs through cmd.exe on Windows), `ctx.spawnDetached` for a hub that outlives the CLI, and `ctx.kill`. Windows has no command-level snapshots, because the tests run on POSIX paths: `test/daemon/` covers its entry, and `.github/workflows/daemon.yml` runs it for real.
- Waiting goes through `ctx.sleep`, never a timer: `main.ts` gives it a real delay that Ctrl-C ends, and tests a clock they move (`koopla replay`'s wait).
- Only `main.ts` touches the network: it passes `fetch` in the `Host`, commands hand `ctx.fetch` to `HubClient`, and only `src/hub/` calls it (ESLint).
- **Every command follows ADR-0006 §9:** one `defineCommand` in `src/commands/`, registered in `src/commands/index.ts`; runs programs only through `ctx.exec`; prints only through `ctx.ui`'s blocks, saying what things are (`t.subject`, `t.detail`, `t.koopla`, `t.symbol`), never which colour or glyph; returns `done(result)` or `failed(result, failure)`; declares `formats` only for a machine format besides `--json`, such as test's `github`, and reports file-and-line findings with `ui.annotate`; throws a `CliError` subclass with a code from `src/kit/codes.ts` for every failure the user can act on, adding the code in the same PR; asks only through `ui.confirm`, `ui.input` and `ui.choose`, each answerable by a flag, or `ui.secret` for a secret, which no flag answers as a value: the command checks `ui.unaskable()` first and offers a pipe instead, read with `ctx.readStdin` (pair's `--bearer-stdin`); loads heavy libraries inside `run`.
- `koopla/reference` (`src/reference.ts`) is for the docs build only, not a stable API: the site's CLI reference and error pages read the registry, the flags and `codes.ts` from it, and its shape changes with what the site needs ([ADR-0028 §6](../docs/adr/0028-docs-spec-and-changelog-pages.md#6-the-cli-reference-and-the-error-pages)). It builds on the same functions help prints with (`usageOf`, `flagLabel`, `commandSlug`, `groupTitles`, `docsUrl`), and `test/reference.test.ts` compares every command with its `--help`. Importing it must stay free of side effects: it runs no command, touches no process and loads no `typescript`.
- Each command ships `pretty`, `no-color` and `json` snapshots in `test/__snapshots__/commands/<command>.<state>.<mode>.txt`, written with `snapshot()` from `test/support/modes.ts`. `test/router/registry.test.ts` fails without them. The Designer reviews the pretty ones against the artboard.
- ESLint enforces the rest in `src/`: no `console`, `process` only in `main.ts`, the kit only through `kit/index.js`, and no escape sequences or status glyphs outside `kit/`.
- `koopla pair` sets `transport.url` from `KOOPLA_APP_URL` for an `http` manifest only, as the SDK does, so both publish the same document. A `websocket` manifest has no URL and is sent as it is ([ADR-0031 §7](../docs/adr/0031-websocket-transport-sessions-offline-hold-and-sdk.md#7-the-js-sdk)).
- Manifests are checked with `@koopla/spec/validate`. `test/conformance/` runs the CLI against the shared fixtures: manifests through `manifest/file.ts`'s read path, rules through `rules/read.ts`, each fixture written to a folder as a file and read back ([ADR-0004 §5](../docs/adr/0004-conformance-fixtures-checker-and-runner.md#5-who-runs-the-suite)). A refused manifest becomes one error whose `details.problems` carries the checker's problems unchanged.
- Colour is 16-colour-safe ANSI names, such as `green` or `bright black`. `color.terminal.*` in `design/tokens.json` records which name stands for which design colour. The CLI hardcodes them in `src/kit/style.ts` and does not depend on `@koopla/design` at runtime; a unit test reads the tokens as a dev dependency so the two can't drift ([ADR-0002 §4](../docs/adr/0002-design-tokens.md#4-how-each-consumer-uses-the-tokens)).

## Designs

Each PNG shows its artboard's first state. The source's `Component` script lists every state and its copy.

| Artboard                 | Image                                      | Source                           |
| ------------------------ | ------------------------------------------ | -------------------------------- |
| CLI style guide          | `design/artboards/cli/style-guide.png`     | `design/source/CliStyle.dc.html` |
| koopla --help and errors | `design/artboards/cli/help-and-errors.png` | `design/source/CliHelp.dc.html`  |
| koopla init              | `design/artboards/cli/init.png`            | `design/source/CliInit.dc.html`  |
| koopla pair              | `design/artboards/cli/pair.png`            | `design/source/CliPair.dc.html`  |
| koopla rules apply       | `design/artboards/cli/rules-apply.png`     | `design/source/CliRules.dc.html` |
| koopla test              | `design/artboards/cli/test.png`            | `design/source/CliTest.dc.html`  |
| koopla dev (P4)          | `design/artboards/cli/dev.png`             | `design/source/CliDev.dc.html`   |

`koopla init`'s states beyond its board (later runs, the plan, `--dry-run`, errors, warnings and the AGENTS.md block) are in [`design/specs/cli-init.md`](../design/specs/cli-init.md). `koopla pair`'s (each place a hub is found, a paused rule, re-pairing, warnings and errors) are in [`design/specs/cli-pair.md`](../design/specs/cli-pair.md), and its §9 is the target for `pair --mcp`, which has no board (the app id, skipped tools and dropped patterns, `E-MCP-UNREACHABLE`, `E-APP-MANAGED`, the JSON, and in §9.7 the bearer token: the prompt, `--bearer-stdin`, `E-MCP-AUTHORIZATION` and the sentinel test, in `test/commands/pair-mcp-bearer.test.ts`). `koopla test`'s (the failing case, every outcome, a large manifest, errors, `--format github` and drift) are in [`design/specs/cli-test.md`](../design/specs/cli-test.md). `koopla rules apply`'s and `rules rollback`'s (how each change is worded, check failures with file and line, conflicts, the rollback session and errors) are in [`design/specs/cli-rules.md`](../design/specs/cli-rules.md). `koopla rules pull` has no board: [`design/specs/cli-rules-pull.md`](../design/specs/cli-rules-pull.md) is its target (each draft's outcome, nothing to pull, the exit codes, the errors and the JSON). `koopla audit verify` has no board: its copy (intact, empty, `E-AUDIT-CHAIN-BROKEN`) is §9 of [`design/specs/dashboard-audit.md`](../design/specs/dashboard-audit.md). `koopla daemon` has no board: ADR-0032 §6 is its target, `src/commands/daemon/copy.ts` holds its words, and the Designer reviews its snapshots. `koopla replay` has no board either: [`design/specs/cli-replay.md`](../design/specs/cli-replay.md) is its target (the plan, skips, the wait, every result and error, and the JSON), and `src/commands/replay/copy.ts` holds its words, including its own copy of the Events page's words for a failed call, which `test/commands/replay-words.test.ts` checks against the outcomes in `hub-api.schema.json`.

Known gaps between these artboards and the spec are listed under "Known issues in the canvas" in [`design/README.md`](../design/README.md).

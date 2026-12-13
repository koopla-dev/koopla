# adapters/shortcuts/: guide for coding agents

`@koopla/adapter-shortcuts`, the binary `koopla-shortcuts`: brings the shortcuts on a Mac into a hub, so a rule can run one. `generate` writes a normal `koopla.json` from a config that lists the shortcuts to expose. `run` joins the hub as a `websocket` SDK app and runs a shortcut for each call, **once the person at the Mac has agreed to that rule**. MIT, ESM only, Node 22 and later, macOS only at run time. [ADR-0039](../../docs/adr/0039-os-bridges-macos-shortcuts-first-scopes-and-local-consent.md) decides it; read it before you change anything here, and read [`../AGENTS.md`](../AGENTS.md) for what every adapter follows.

## Commands

Run from the repo root.

```sh
make build-sdk                                   # first: the tests import @koopla/sdk and @koopla/spec from their dist/
pnpm exec tsc -b adapters/shortcuts              # typechecks and builds to adapters/shortcuts/dist
pnpm --filter @koopla/adapter-shortcuts test     # on any OS: the Mac is behind fakes
pnpm exec eslint --max-warnings 0 adapters
pnpm exec prettier --check adapters
make check                                       # before you push
```

The real Shortcuts and the real dialog are checked by hand on a Mac: the walk-through in [`README.md`](README.md), run on [`examples/mac-bridge/`](../../examples/mac-bridge/AGENTS.md). GitHub's Linux runners have no Shortcuts, so CI never runs it.

## Layout

| File                     | Job                                                                                                                                                      |
| ------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `config.schema.json`     | The schema of `koopla-shortcuts.json` (ADR-0039 §3). Unknown fields are errors                                                                           |
| `src/bin.ts`             | The only file that touches `process`: argv, `.env.local` and the environment, the Koopla home, exit codes (0 done, 1 an error, 2 a usage error), signals |
| `src/generate.ts`        | `generate` and `generate --check`: the version rule, writing, the lines a person reads                                                                   |
| `src/run.ts`             | `run`: the checks at the start, the SDK app, one handler for each action. Wires everything                                                               |
| `src/handler.ts`         | One call: find the shortcut, ask the gate, queue, run it, read its output, or answer the right error (ADR-0039 §5.2, §6)                                 |
| `src/gate.ts`            | A call, the decisions and the dialog → run, pending or denied. One dialog for each key at a time. It never decides anything itself                       |
| `src/consent.ts`         | The key and the decision file (`<Koopla home>/bridges/consent.json`), through a `Files` port                                                             |
| `src/consent-command.ts` | `consent list`, `allow`, `deny` and `revoke`                                                                                                             |
| `src/prompt.ts`          | The `Prompter` port, and the real one: a fixed AppleScript run by `osascript`, with every value in `argv`                                                |
| `src/shortcuts.ts`       | The `Shortcuts` port, and the real one over `/usr/bin/shortcuts`                                                                                         |
| `src/exec.ts`            | Starts a program: an absolute path, no shell, SIGTERM then SIGKILL on abort. The only file that spawns                                                   |
| `src/scratch.ts`         | A fresh `0700` folder for each call's input and output, removed whatever happens                                                                         |
| `src/serial.ts`          | One shortcut at a time                                                                                                                                   |
| `src/source.ts`          | What both commands read and check: the config, `koopla.json`, the shortcuts and the platform                                                             |
| `src/manifest.ts`        | Config → manifest, and what differs from `koopla.json`. Pure                                                                                             |
| `src/files.ts`           | The `Files` port, a folder on disk, and a private one (`0600`, written to a temporary file and renamed)                                                  |
| `src/config.ts`          | Reads and checks the config with Ajv                                                                                                                     |
| `src/errors.ts`          | `BridgeError` with a closed union of codes, `BridgeErrors`, `UsageError`, and the `✕` lines                                                              |

## Boundaries

- It may import `@koopla/sdk`, `@koopla/spec` (`validate` only) and `ajv` at the version `@koopla/spec` pins. It never imports `cli/`, `hub/` or `dashboard/`.
- Ports for everything that touches the Mac: `Shortcuts`, `Prompter`, `Scratch`, `Files` and `Exec`. Only `shortcuts.ts`, `prompt.ts`, `scratch.ts`, `files.ts` and `exec.ts` hold the real ones, and they are thin. Everything else is tested with fakes (`test/support.ts`).
- **The four gates are the design** (ADR-0039 §4). Do not add a way round any of them: no flag, environment variable or config field that allows a rule, no decision stored in the bridge's folder or in git, and no shortcut name or identifier from a call's input.
- **Nothing a call carries reaches a command line, a script or a shortcut name.** The input is a JSON file; the dialog's script is one constant and its values are `argv`. A test pins both.
- A broken consent file is never "allowed": the call gets `consent_pending`.
- Logs carry the call id, the action, the rule and the outcome: never the input or the output.
- Errors are typed: callers branch on `BridgeError.code`. A new code goes into ADR-0039 §7 in the same PR.
- Only `bin.ts` reads `process`, and only `run.ts` imports the SDK's `koopla`.

## Tests

- Tests come first, on Linux and macOS alike. `gate.test.ts` is every row of ADR-0039 §5.2 and the key's parts; `handler.test.ts` is §6 (the input file, the output rules, the exit and deadline rows, one at a time); `prompt.test.ts` pins the constant script and the hostile rule id; `run.test.ts` and `generate.test.ts` are the commands; `exec.test.ts` runs real programs, with no shell.
- `examples/mac-bridge/test/contract.test.ts` checks that example's folder holds together.

## Designs

None on the canvas: it has no UI. The dialog's copy and the lines on stderr are reviewed by the Designer on the PR.

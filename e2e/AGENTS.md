# e2e/: guide for coding agents

`@koopla/e2e`: the quickstart in [`examples/README.md`](../examples/README.md), end to end, on real processes. It starts the hub, pairs both example apps with the `koopla` CLI, applies the rule, starts the apps, pays an order in the shop, checks the invoice and the hub's record of the event, stops the invoicer so a second order's call fails and replays it with `koopla replay` once it is back ([ADR-0024 §12](../docs/adr/0024-replay-runs-selection-rule-versions-and-audit.md#12-tests)), runs `koopla audit verify` on the audit log, which holds each step ([ADR-0019 §12](../docs/adr/0019-audit-log-hash-chain-verify-export-and-webhook.md#12-tests)), runs `koopla test` on the invoicer's copy, unchanged and then with a field the rule maps removed ([ADR-0021 §10](../docs/adr/0021-koopla-test-the-check-endpoint-ci-tokens-and-output.md#10-build-order-and-tests)), and runs it on a copy of the invoicer's code with a type changed, which `koopla test` reports as drift until `koopla init` runs ([ADR-0021 §11.8](../docs/adr/0021-koopla-test-the-check-endpoint-ci-tokens-and-output.md#118-build-order-and-tests)). A second run is BORG-408's "done when": the invoicer ships 2.0.0 without `currency`, the hub pauses the rule and holds two orders' events, and `koopla rules apply` with the fixed rule sends each once ([ADR-0022 §12](../docs/adr/0022-auto-pause-paused-queue-and-pinning.md#12-tests-and-the-done-when)). A third is BORG-414's: the hub runs `examples/mailer`, an MCP server, over stdio from its `--mcp-config`, `koopla pair --mcp` pairs a second one over streamable HTTP, and a rule to each sends a receipt for a shop event; then the HTTP mailer restarts without `send_receipt`, its sync publishes 2.0.0 and pauses that rule, and the stdio mailer still gets the next event ([ADR-0025 §9](../docs/adr/0025-mcp-servers-as-apps-lifecycles-tools-versions-and-pairing.md#9-the-reference-servers-and-tests)). A fourth is BORG-486's: the mailer demands a bearer token, `koopla pair --mcp` fails without one and pairs with `--bearer-stdin`, a rule's call carries it, a rotated token holds calls until the operator sets the new one, a revoke sends the server nothing, and neither token shows in any output ([ADR-0030 §11](../docs/adr/0030-mcp-server-credentials-bearer-tokens-sealed-storage-and-revocation.md#11-tests-and-the-done-when)). AGPL like the rest of the root's tooling, private and never published. [ADR-0018](../docs/adr/0018-example-apps-and-the-end-to-end-test.md) decides it; read §4 before you change a step.

## Commands

Run from the repo root.

```sh
make e2e                                 # builds the SDK, the CLI, the hub (no dashboard), the shop and the mailer, then runs the tests
pnpm --filter @koopla/e2e e2e            # only the tests, once those are built
pnpm exec eslint --max-warnings 0 e2e
pnpm exec prettier --check e2e
make check                               # before you push: includes make e2e
```

It has an `e2e` script and no `test` script, so `make test` (`pnpm -r test`) skips it. It runs on macOS and Linux. Windows isn't supported (ADR-0001 §5).

## Layout

| File                      | Job                                                                                                                                                                                                                                                                                          |
| ------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `test/quickstart.test.ts` | The steps, numbered as in ADR-0018 §4, each named after its quickstart step                                                                                                                                                                                                                  |
| `test/auto-pause.test.ts` | A breaking invoicer 2.0.0, run from a copy of `examples/invoicer` in the run's folder: the rule pauses, then resumes on the fix                                                                                                                                                              |
| `test/mcp-auth.test.ts`   | An MCP server that needs a bearer token, numbered as ADR-0030 §11's steps: pairing with one, a rotation, a revoke, and the tokens in no output                                                                                                                                               |
| `test/mcp.test.ts`        | MCP servers as apps, numbered as ADR-0025 §9's steps: the mailer over stdio and over HTTP, a call to each, then a removed tool that pauses its rule                                                                                                                                          |
| `readme/capture.ts`       | Not a test: records the README's demo from a real run into `.github/readme/demo.transcript.json`, with colour. `make readme-demo` runs it, never CI, because it writes into the repo ([`design/specs/readme.md`](../design/specs/readme.md) §4.3)                                            |
| `src/apps.ts`             | The example apps: where each serves calls, pairing one on a copy of its `koopla.json`, starting one and waiting until it answers                                                                                                                                                             |
| `src/run.ts`              | One run: its temporary folder, its processes, the failure report and the clean-up                                                                                                                                                                                                            |
| `src/child.ts`            | A long-running process in its own group: its output, and SIGTERM then SIGKILL after 5 s                                                                                                                                                                                                      |
| `src/hub.ts`              | Starts `bin/koopla-hub` with any extra flags, reads the operator token from stderr, and the API calls it needs: pairing codes, an app, publishing a manifest or an event as the operator, an MCP sync, reading an event, the rules' state, the audit log, the tokens and a server credential |
| `src/mailer.ts`           | `examples/mailer`: the hub's MCP config that runs it over stdio, starting it over HTTP with a bearer token, and reading its outbox and request log                                                                                                                                           |
| `src/cli.ts`              | Runs the `koopla` bin with `--json`, with input piped to its stdin when given                                                                                                                                                                                                                |
| `src/wait.ts`             | Polls every 100 ms until done, a timeout or a watched process exits                                                                                                                                                                                                                          |
| `src/env.ts`              | A child's environment: the test's own without `KOOPLA_*`, plus the variables given                                                                                                                                                                                                           |
| `src/ports.ts`            | A free loopback port                                                                                                                                                                                                                                                                         |
| `src/paths.ts`            | The repo, the hub binary and the `koopla` bin                                                                                                                                                                                                                                                |

## Boundaries

- It imports only `@koopla/spec/types` from the repo. It reaches the hub, the CLI and the examples as processes or over HTTP, never through their code or the hub's database.
- A run never writes into the repo, except `readme/capture.ts`'s transcript: the hub's database, the copies `koopla pair` writes to, the MCP config, the rules and the mailers' outboxes live in a temporary folder, removed when the run ends. It never touches a developer's `.env.local`, and uses free ports, so it can run beside a developer's own hub and apps.
- No step asks anything. Every answer is a flag, and `--json` fails a missing one with `E-NEEDS-ANSWER`.
- When a step fails, the later steps are skipped, and the log gets the last 100 lines of each process and the failed step's CLI result. The hub's operator token appears there: it belongs to a throwaway database.
- What it relies on in each example is listed in that example's `AGENTS.md`. `dashboard/e2e/run.ts` also starts a hub; if a third harness needs one, move it to one place through an update to ADR-0018.

## Designs

None.

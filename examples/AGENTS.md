# examples/: guide for coding agents

Example apps that talk to each other through Koopla, one folder per app, and the quickstart in [`README.md`](README.md). MIT, because they are meant to be copied. [ADR-0018](../docs/adr/0018-example-apps-and-the-end-to-end-test.md) decides how they sit in the workspace and what the end-to-end test relies on.

| Folder                                          | Job                                                                                                                                                              |
| ----------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [`shop/`](shop/AGENTS.md)                       | `@koopla-examples/shop`: Next.js, publishes `order.paid`                                                                                                         |
| [`invoicer/`](invoicer/AGENTS.md)               | `@koopla-examples/invoicer`: Express 5, serves `create_invoice`                                                                                                  |
| [`invoicer-py/`](invoicer-py/AGENTS.md)         | `koopla-examples-invoicer`: the invoicer in FastAPI, on the Python SDK                                                                                           |
| [`billing-api/`](billing-api/AGENTS.md)         | `koopla-examples-billing-api`: a FastAPI billing API with no Koopla code, which cannot join a hub on its own                                                     |
| [`billing-adapter/`](billing-adapter/AGENTS.md) | `@koopla-examples/billing-adapter`: `koopla-openapi` serving that API as the app `billing`, with its own rule (ADR-0037)                                         |
| [`mac-bridge/`](mac-bridge/AGENTS.md)           | `@koopla-examples/mac-bridge`: `koopla-shortcuts` serving one shortcut on a Mac as the app `mac`, with its own rule (ADR-0039); checked by hand on a Mac         |
| [`mailer/`](mailer/AGENTS.md)                   | `@koopla-examples/mailer`: an MCP server, `send_receipt` and `send_email`; with `MAILER_OAUTH`, its own OAuth authorization server, a test double (ADR-0034 §15) |
| [`notifier/`](notifier/AGENTS.md)               | `@koopla-examples/notifier`: Electron, over WebSocket, serves `show_notification`, with its own rule                                                             |
| `rules/invoice-on-order.yaml`                   | The rule between them, the spec README's. Not a package                                                                                                          |
| `README.md`                                     | The quickstart. [`e2e/`](../e2e/AGENTS.md) runs its steps in CI                                                                                                  |

## Commands

Run from the repo root. Each app's `AGENTS.md` has the commands to run in its folder.

```sh
make build                               # first: the apps import @koopla/sdk from its dist/, and pnpm koopla runs cli/dist
pnpm --filter "@koopla-examples/*" test  # each app's own unit tests
uv run pytest examples/invoicer-py/tests # the FastAPI invoicer's tests, on the root's .venv
uv run pytest examples/billing-api/tests # the billing API's tests
make e2e                                 # the quickstart end to end
pnpm exec eslint --max-warnings 0 examples
pnpm exec prettier --check examples
make check                               # before you push
```

## Adding an example

- Create `examples/<name>/` as a workspace package named `@koopla-examples/<name>`: `"private": true`, `"license": "MIT"`, `"type": "module"`, and a `test` script so `make test` runs it. `pnpm-workspace.yaml` already includes `examples/*`.
- Depend on `@koopla/sdk` and, as a dev dependency, `koopla` (the CLI), both `workspace:*`, so `pnpm koopla` works in its folder. Pin the versions other packages already use, so the lockfile gains no second copy.
- Add its `tsconfig.json` to the references in the root `tsconfig.json`, so `tsc -b` and `make lint` check it.
- Write its `koopla.json` with `pnpm koopla init`, commit it, and list `.env.local` in its own `.gitignore`.
- Give it an `AGENTS.md` with its commands, and a `CLAUDE.md` that holds only `@AGENTS.md`.
- A desktop app, like `notifier/`, has transport `websocket` and no URL. It passes `manifest` itself, because a packaged app's working directory isn't its folder, and keeps its rule in its own `rules/`, because the quickstart applies `examples/rules/` and would refuse a rule to an app it never pairs ([ADR-0031 §9](../docs/adr/0031-websocket-transport-sessions-offline-hold-and-sdk.md#9-the-electron-example-examplesnotifier)).
- A Python app, like `invoicer-py/`, is a member of the root's uv workspace instead: add it to `[tool.uv.workspace]` in the root `pyproject.toml`, depend on `koopla` (the workspace's `sdk-py/`), set `"Private :: Do Not Upload"`, and write its `koopla.json` with `npx koopla init` in its folder, with the root's `.venv` found above it ([ADR-0033 §13](../docs/adr/0033-python-sdk-api-schemas-transports-packaging-and-init.md#13-the-fastapi-invoicer-and-the-end-to-end-test)). Its `AGENTS.md` keeps init's koopla block, so `koopla init --dry-run` there reports no change, which the end-to-end test checks.
- An API that has no Koopla code, like `billing-api/`, is an ordinary app of its language and imports nothing from Koopla (import-linter checks the Python one). `billing-adapter/` is the folder `koopla-openapi` runs in: `koopla-openapi.json`, the generated `koopla.json` and its own `rules/`, as `notifier/` keeps its rule, because the quickstart applies `examples/rules/` and would refuse a rule to an app it never pairs ([ADR-0037 §9](../docs/adr/0037-adapters-openapi-first-an-sdk-app-per-upstream.md#9-tests-and-the-end-to-end-target)).
- An MCP server, like `mailer/`, is the exception to the SDK, CLI and `koopla.json` steps: the hub reads its tools, and `koopla pair --mcp` pairs it (ADR-0025).

## Boundaries

- An example uses Koopla the way an outside app would: through `@koopla/sdk` (as `workspace:*`) or the Python `koopla` (the uv workspace's), and the `koopla` CLI, or, as an MCP server, through MCP alone. It never imports AGPL code (`hub/`, `dashboard/`), nor `@koopla/design`, which an app outside the repo can't install.
- The quickstart and the end-to-end test follow each other step for step (ADR-0018 §6). A PR that changes a step in `README.md` changes `e2e/test/quickstart.test.ts`, and the other way round.
- What the end-to-end test relies on in each app is listed in that app's `AGENTS.md`. Changing one of those updates the test in the same PR.
- The rule's names are the spec's (`invoicer.create_invoice`), so P3's docs can show these files as they are.

## Designs

None on the canvas. The quickstart follows the five steps of the Docs artboard (`design/source/Docs.dc.html`), adapted to the repo, and the Designer reviews its copy and the shop's page from screenshots.

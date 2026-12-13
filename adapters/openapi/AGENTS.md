# adapters/openapi/: guide for coding agents

`@koopla/adapter-openapi`, the binary `koopla-openapi`: brings an API that publishes an OpenAPI 3 document into a hub, without changing the API. `generate` writes a normal `koopla.json` from the document and a config that lists the operations to expose. `run` joins the hub as a `websocket` SDK app and turns each call into an HTTP request to the upstream. MIT, ESM only, Node 22 and later. [ADR-0037](../../docs/adr/0037-adapters-openapi-first-an-sdk-app-per-upstream.md) decides it; read it before you change anything here, and read [`../AGENTS.md`](../AGENTS.md) for what every adapter follows.

## Commands

Run from the repo root.

```sh
make build-sdk                                  # first: the tests import @koopla/sdk and @koopla/spec from their dist/
pnpm exec tsc -b adapters/openapi               # typechecks and builds to adapters/openapi/dist
pnpm --filter @koopla/adapter-openapi test
pnpm exec eslint --max-warnings 0 adapters
pnpm exec prettier --check adapters
make e2e                                        # test/adapter-openapi.test.ts: the end-to-end "done when"
make check                                      # before you push
```

## Layout

| File                 | Job                                                                                                                                                   |
| -------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| `config.schema.json` | The schema of `koopla-openapi.json` (ADR-0037 §4). Unknown fields are errors                                                                          |
| `src/bin.ts`         | The only file that touches `process`: argv, `.env.local` and the environment, exit codes (0 done, 1 an error, 2 a usage error) and SIGINT and SIGTERM |
| `src/generate.ts`    | `generate` and `generate --check`: the version rule, writing, the lines a person reads                                                                |
| `src/run.ts`         | `run`: drift at the start and every 5 minutes, the SDK app, one handler for each action. Wires the pure modules                                       |
| `src/source.ts`      | What both commands read: the config, the document and `koopla.json`, through a `Files` interface so tests use a folder in memory                      |
| `src/translate.ts`   | Document and config → manifest, a route for each action and the patterns dropped. Pure; reports every error at once                                   |
| `src/schema.ts`      | One OpenAPI schema → the manifest's dialect (ADR-0037 §5.3). Pure                                                                                     |
| `src/request.ts`     | Route and input → the upstream request. Pure                                                                                                          |
| `src/response.ts`    | The upstream's answer, or its failure → a result or an `ActionError` (ADR-0037 §6's table). Pure                                                      |
| `src/drift.ts`       | What differs between a translation and `koopla.json`. Pure                                                                                            |
| `src/config.ts`      | Reads and checks the config with Ajv, and fills in `${NAME}` from the environment                                                                     |
| `src/document.ts`    | Reads the document, a file or a URL, JSON or YAML, and local references                                                                               |
| `src/errors.ts`      | `AdapterError` with a closed union of codes, `AdapterErrors`, `UsageError`, and the `✕` lines                                                         |

## Boundaries

- It may import `@koopla/sdk`, `@koopla/spec` (`validate` only), `ajv` at the version `@koopla/spec` pins, and `yaml` at the version the CLI pins. It never imports `cli/`, `hub/` or `dashboard/`, and uses no OpenAPI library: it needs local references and a dozen schema rules, not a validator for the whole format.
- Dependencies point inward: `bin` → `generate`, `run` → `source` → `translate` → `schema`, `document`; `run` → `request`, `response`. The pure modules (`translate`, `schema`, `request`, `response`, `drift`) import nothing with side effects. Only `bin.ts` reads `process`, and only `run.ts` imports the SDK's `koopla`.
- `generate` never reads a secret. `${NAME}` is read from the environment by `run` only, in `server` and `headers` values, and `koopla.json` never holds one. Logs carry the call id, the action, the method, the path template and the status: never a body, a header value or a URL's credentials.
- Errors are typed: callers branch on `AdapterError.code`. A new code goes into ADR-0037 §8 in the same PR.
- A translation rule is contract: people write rules against the action names and the shape of the input. Changing one updates ADR-0037 §5 and its case in `test/cases/` in the same PR.

## Tests

- Tests come first. `test/cases/<name>/` holds a document (`openapi.json` or `.yaml`), `koopla-openapi.json` and either the expected `koopla.json` or `errors.json` (`[{ action, code }]`); `test/translate.test.ts` runs them all, and checks that every expected `koopla.json` passes `checkManifest`. `petstore3/` is the public Swagger Petstore 3 document (Apache-2.0), unchanged.
- `request.test.ts` and `response.test.ts` are tables for ADR-0037 §6. `run.test.ts` runs the handlers with a fake `fetch` and fake timers (the "no answer" wait for a non-idempotent action), and `run` itself with a fake SDK app. `generate.test.ts` covers the version warning and `--check`.
- The real SDK, hub and upstream are `e2e/test/adapter-openapi.test.ts`'s job, on `examples/billing-api` and `examples/billing-adapter`.

## Designs

None: it has no UI. Its lines on stderr are reviewed by the Designer on the PR.

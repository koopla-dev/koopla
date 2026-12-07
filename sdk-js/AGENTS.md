# sdk-js/: guide for coding agents

`@koopla/sdk`: the library a JavaScript or TypeScript web app uses to publish its manifest, serve its actions and publish its events through a hub. MIT, ESM only, published from P3. [ADR-0011](../docs/adr/0011-js-sdk-public-api.md) decides its public API; read it before you change anything here.

## Commands

Run from the repo root.

```sh
make build-spec                          # first: the tests import @koopla/spec from its dist/
pnpm exec tsc -b sdk-js                  # typechecks and builds to sdk-js/dist
pnpm --filter @koopla/sdk test
pnpm --filter @koopla/sdk conformance    # runs against spec/fixtures
pnpm exec eslint --max-warnings 0 sdk-js
pnpm exec prettier --check sdk-js
make check                               # before you push
```

## Runtimes

- Node 22 and later (`engines`). CI runs the unit and conformance tests on Node 22 (`sdk-node-22`) as well as on `.nvmrc`'s version.
- `src/` uses only `fetch`, `Request`, `Response` and Web Crypto, except `manifest-file.ts` and `express.ts`. Keep it that way: `app.fetch` runs on edge runtimes.
- `#manifest-file` is a subpath import (`package.json` `imports`): `manifest-file.ts`, which reads `./koopla.json` with `node:fs`, under the `node` condition, and `manifest-file.default.ts` elsewhere. `vitest.config.ts` points it at the source for the tests.

## Layout

| File                | Job                                                                                       |
| ------------------- | ----------------------------------------------------------------------------------------- |
| `index.ts`          | The public API, re-exports only                                                           |
| `app.ts`            | `koopla()` and `App`: declarations, connecting, the heartbeat, publishing. Wires the rest |
| `config.ts`         | Options and environment → settings. Pure                                                  |
| `manifest.ts`       | Checks `koopla.json`, matches it with the declarations, applies `KOOPLA_APP_URL`          |
| `manifest-file*.ts` | `#manifest-file`                                                                          |
| `schema.ts`         | Standard Schema: parse, issues → problems                                                 |
| `hub.ts`            | The hub's API, and its problems → typed errors                                            |
| `serve.ts`          | The serving core behind `app.fetch` (ADR-0011 §5)                                         |
| `replay.ts`         | The replay cache                                                                          |
| `errors.ts`         | `KooplaError`, its subclasses, `ActionError`                                              |
| `express.ts`        | `@koopla/sdk/express`                                                                     |

## Boundaries

- It may import `@koopla/spec` and npm libraries. It never imports AGPL code (`hub/`, `dashboard/`): it reaches a hub over the network only.
- The public API is everything `src/index.ts` and `src/express.ts` export. A change to it updates ADR-0011 in the same PR.
- Only `app.ts` imports `hub.ts`, `serve.ts` and `manifest.ts`; `serve.ts` uses only the `Contract` type from `manifest.ts`. `express.ts` imports the `App` type, the body limit and `BodyConsumedError`.
- Runtime dependencies are `@koopla/spec` and `@standard-schema/spec` (types only). Don't add another without updating ADR-0011 §8.
- Contracts come from `@koopla/spec`: documents are checked with `@koopla/spec/validate`, calls verified with `@koopla/spec/callsig`, and hub bodies typed with `@koopla/spec/types`. Problems are wrapped in the SDK's own typed errors.
- `serve.ts`'s problems use only codes `@koopla/spec/problem-codes.json` lists for apps: `problem()` takes a `ProblemCode` from the file's type, and `test/problem-codes.test.ts` checks each status and that every code listed for apps is sent ([ADR-0028 §6](../docs/adr/0028-docs-spec-and-changelog-pages.md#6-the-cli-reference-and-the-error-pages)). The import is type-only, so nothing reads the file at run time.
- Logs never carry an input, a result or a payload: only call ids, action names and problems' `at` and `code` (ADR-0011 §5).

## Tests

- Tests come first (ADR-0011 §10). `test/support/hub.ts` is a fake hub on a free port with the four endpoints the SDK calls, and it signs calls as the hub does.
- `test/quickstart/` runs the Docs quickstart's sample as it is, with Zod schemas and a `koopla.json`.
- `test/conformance/` runs the SDK's own code against the shared fixtures. Response fixtures stay on the spec's checker, because the SDK writes responses and never reads them (ADR-0011 §9).
- Control time with Vitest's fake timers, faking only what the test needs (`Date`, `setInterval`, `setTimeout`) so the fake hub's sockets keep working.

## Designs

None. The TypeScript samples on two site artboards show how the SDK should feel to use; ADR-0011 reads them and names the deviations:

- `design/source/Docs.dc.html` (`design/artboards/site/docs.png`)
- `design/source/Repo.dc.html` (`design/artboards/site/github-readme.png`)

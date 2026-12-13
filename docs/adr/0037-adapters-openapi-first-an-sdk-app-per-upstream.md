# ADR-0037: Adapters: which come first, and the OpenAPI adapter as an SDK app with a generated `koopla.json`

- **Status:** Accepted
- **Date:** 2026-12-13
- **Issue:** BORG-424

## Context

BORG-424 brings in apps whose code we can't change: a SaaS API, a backend someone else runs, an app that will never import an SDK. Its scope lists generic adapters (OpenAPI for actions, incoming webhooks for events, a Postgres or Supabase change feed) and a few hand-written ones for common SaaS such as Stripe and GitHub. Adapters live in `adapters/`, under MIT, and produce a normal manifest.

It is done when a short design note says which adapters come first and why, and **one generic adapter works end to end**. This ADR is that note, and it decides the one adapter in enough detail to build.

**What is already fixed elsewhere:**

- **[ADR-0001 §7](0001-monorepo-layout-and-toolchain.md#7-licence-per-folder), [LICENSING.md](../../LICENSING.md):** `adapters/` is MIT, so it never imports `hub/` or `dashboard/`.
- **[ADR-0011](0011-js-sdk-public-api.md):** `koopla.json` is the contract, in git. The SDK takes it as `manifest`, checks every input and output against it, and never builds one from code. Each action takes a Standard Schema. A changed document under the same version is `409 version_conflict`.
- **[ADR-0031 §7](0031-websocket-transport-sessions-offline-hold-and-sdk.md#7-the-js-sdk):** a `websocket` app opens its connection to the hub, needs no public URL, reconnects with backoff, and the hub holds its calls while it is offline.
- **[ADR-0013 §3](0013-delivery-retries-idempotency-and-the-offline-queue.md#3-what-is-retried):** an answered error is retried unless it is -32700, -32600, -32601 or -32602. A `timeout` is "maybe ran" and is retried only when the action is `idempotent`.
- **[ADR-0025](0025-mcp-servers-as-apps-lifecycles-tools-versions-and-pairing.md):** the one app kind the hub reaches without an SDK. Its translation rules (§3: names, `$defs`, dropped patterns) are the model for this one.
- **[ADR-0014 §5](0014-koopla-init-finders-schemas-and-re-runs.md):** `koopla init` never bumps `version`; it warns when the contract changed and the version didn't.
- **[ADR-0016](0016-koopla-pair-finding-the-hub-contract-check-and-the-token.md), [ADR-0021](0021-koopla-test-the-check-endpoint-ci-tokens-and-output.md):** `koopla pair` and `koopla test` work on any folder with a `koopla.json`.

**Not decided here:** the webhook, change-feed and SaaS adapters' designs (each gets its own ADR when it starts), a hosted adapter runner, and anything in the hub, the spec or the dashboard. This ADR changes none of them.

## Decision

### 1. The order, and why

| #   | Adapter                      | Gives                      | Why this place                                                                                                                                                                                                                                                                                                                                                                      |
| --- | ---------------------------- | -------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | **OpenAPI** (this ADR)       | actions                    | The schemas already exist, so the contract check, Koopla's core promise, works from the first run. It needs no inbound network: it connects out to the hub. It reaches the most apps: FastAPI serves `/openapi.json` by default, and NestJS, Hono, ASP.NET and most SaaS publish one. Our SDK apps already publish events; what they can't do yet is call an app they can't change. |
| 2   | **Incoming webhooks**        | events                     | The other half of a rule. It needs a public URL the sender can reach and a signature check per sender, and most webhooks have no schema. It reuses this adapter's schema translation for OpenAPI 3.1's `webhooks` section. With Supabase's Database Webhooks it also gives Supabase apps their row changes, without a replication slot.                                             |
| 3   | **Postgres change feed**     | events                     | Logical replication needs a slot, a role with `REPLICATION` and someone to watch the slot's disk use. Webhooks cover Supabase first (row 2), so this waits until an app needs changes from a Postgres without triggers.                                                                                                                                                             |
| 4   | **Stripe, GitHub** (presets) | curated actions and events | Not new code paths: a config and, for webhooks, a signature check, on top of rows 1 and 2. Stripe's API takes form-encoded bodies, which row 1 adds then (§10).                                                                                                                                                                                                                     |

**The end-to-end target is the OpenAPI adapter,** `@koopla/adapter-openapi`, in the smallest slice that runs against a real FastAPI app (§9).

### 2. An adapter is an SDK app, one per upstream

An adapter is a process that joins the hub **as an ordinary app** through `@koopla/sdk`, with `"transport": { "kind": "websocket" }`, and turns each call it receives into an HTTP request to the upstream API.

```mermaid
flowchart LR
  shop["shop (SDK)"] -- "order.paid" --> hub["Hub"]
  hub -- "call billing.create_invoice (WebSocket)" --> ad["koopla-openapi run<br/>app: billing"]
  ad -- "POST /invoices (HTTPS)" --> up["Billing API<br/>(no Koopla code)"]
```

- **Nothing in the hub, the spec, the CLI or the dashboard changes.** The hub sees an app with a manifest. Pairing, rules, contract checks, auto-pause, replay, the audit log and `koopla test` work as they do for any app.
- **`websocket`, not `http`.** The adapter dials out, so it runs on a laptop beside the daemon, in a container or on a server, with no port open and no tunnel. While it's down, the hub holds its calls (ADR-0031 §4). `http` would add a server, a public URL and call signatures to an adapter that gains nothing from them.
- **One adapter process per upstream app,** with its own app id, token and folder. An app id names one contract, and one folder keeps `koopla pair`, `.env.local` and `rules/` working as they do elsewhere.
- **TypeScript,** on the JS SDK: it has both transports, the contract checks and the replay cache already.

### 3. The adapter's folder

```text
billing-adapter/
├── koopla-openapi.json   the config, written by a person, in git (§4)
├── koopla.json           the manifest, generated, in git (§5)
├── .env.local            KOOPLA_TOKEN from koopla pair, and the upstream's secrets; not in git
└── rules/                optional, as in any app's folder
```

Two commands, in the `koopla-openapi` binary:

| Command                           | Does                                                                                                                                                                                                                                    |
| --------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `koopla-openapi generate`         | Reads the config and the OpenAPI document, translates the listed operations (§5), checks the result with the spec's checker, writes `koopla.json`. It writes nothing when the file already says the same, so a formatter's changes stay |
| `koopla-openapi generate --check` | The same, but writes nothing, and exits 1 if `koopla.json` would change. For CI                                                                                                                                                         |
| `koopla-openapi run`              | Loads `.env.local` if present (variables already set win), checks for drift (§7), joins the hub and serves calls until SIGINT or SIGTERM                                                                                                |

Both take `--config <path>` for a config that isn't `./koopla-openapi.json`; the files beside it (`koopla.json`, `.env.local`) are read and written next to it. Then the usual steps: `npx koopla pair` in the folder, rules in git, `koopla rules apply`.

### 4. The config: `koopla-openapi.json`

```json
{
  "app": "billing",
  "group": "Finance",
  "openapi": "http://127.0.0.1:8000/openapi.json",
  "server": "${BILLING_URL}",
  "headers": { "Authorization": "Bearer ${BILLING_TOKEN}" },
  "actions": {
    "create_invoice": { "operation": "POST /invoices" },
    "get_invoice": { "operation": "getInvoice", "timeoutMs": 5000 }
  }
}
```

| Field     | Required | Meaning                                                                                                                                                                                                                                                                                                                                                                                                                          |
| --------- | -------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `app`     | yes      | The manifest's `app`                                                                                                                                                                                                                                                                                                                                                                                                             |
| `group`   | no       | The manifest's `group`                                                                                                                                                                                                                                                                                                                                                                                                           |
| `openapi` | yes      | A path relative to the config, or an `http(s)` URL. JSON or YAML                                                                                                                                                                                                                                                                                                                                                                 |
| `server`  | no       | The upstream's base URL, without a trailing slash. Default: the document's first `servers[].url` (variables at their defaults), resolved against the document's URL, or the document's origin when it names none. A document read from a file has no URL to resolve against: there a relative server, or none, fails `generate` and `run` with `server_missing`. `generate` only checks that a server exists; it never reads one |
| `headers` | no       | Sent with every upstream request. Values may hold `${NAME}`, read from the environment by `run` only                                                                                                                                                                                                                                                                                                                             |
| `actions` | yes      | Action name → `{ operation, idempotent?, timeoutMs?, description? }`. At least one                                                                                                                                                                                                                                                                                                                                               |

- **The action list is an allow-list, and the names are the person's.** Nothing is exposed by default. The adapter holds the upstream's credentials, so exposing every operation would hand any rule author every `DELETE`. Explicit names also keep rules stable when the upstream renames an `operationId`.
- **`operation`** is an `operationId`, or `METHOD /path` with the path template exactly as the document writes it.
- **`idempotent`** defaults to `true` for `GET` and `HEAD`, and `false` for everything else. RFC 9110 calls `PUT` and `DELETE` idempotent, but the hub retries on that word, so it's the person's call (ADR-0013 §3).
- **`${NAME}`** is allowed in `server` and `headers` values only. `generate` never reads secrets, and `koopla.json` never holds one. A name missing from the environment fails `run` with `env_missing`, naming it.
- **The config is checked** against `adapters/openapi/config.schema.json` with Ajv, which is already in the lockfile through `@koopla/spec`. Unknown fields are errors, and an empty `actions` is allowed so that `actions_missing` can answer it (below).
- **No config, no actions:** `generate` with an empty `actions` fails with `actions_missing` and lists the document's operations with an action name for each, written by ADR-0025 §3.1's rule. That replaces a separate `list` command.

### 5. The translation: operation → action

`translate(document, config)` is pure and deterministic. It returns the manifest, a route for each action (method, path template, the path and query parameters with whether each is a list, whether there is a body, `idempotent` and `timeoutMs`), the upstream's base URL as the config or the document gives it, and the dropped patterns, or every error at once. A route holds no response kind: `run` reads any 2xx body as JSON, or as no content (§6). `generate` writes the manifest; `run` uses the routes.

**Documents.** OpenAPI 3.0.x and 3.1.x. Swagger 2.0 fails with `openapi_unsupported` (convert it first). Only local references (`#/components/…`) are read. Any other `$ref` fails with `ref_unsupported`.

**5.1 The input** is always this object, so rules see one shape:

```json
{
  "type": "object",
  "required": ["id", "body"],
  "properties": {
    "id": { "type": "string" },
    "expand": { "type": "array", "items": { "type": "string" } },
    "body": { "$ref": "#/schemas/InvoiceCreate" }
  },
  "additionalProperties": false
}
```

- **Path and query parameters** are top-level properties, under their own names, with their `schema`. Path parameters are always required; query parameters when `required: true`.
- **The JSON request body** is the property `body`, required when `requestBody.required` is.
- **Why `body` isn't flattened:** flattening would give two shapes, and an upstream that adds its first query parameter would then break every rule. A `body` property is the same shape every time.
- **`additionalProperties: false`,** so a rule that maps a misspelt field fails the apply-time check instead of reaching the upstream.

Supported in this slice: `path` and `query` parameters whose schema is a primitive or an array of primitives, in the default style (`simple` for path, `form` with `explode` for query); request bodies of `application/json` (or `+json`). Anything else on a listed operation fails `generate`:

| Code                    | When                                                                                                                                                                                                                                                     |
| ----------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `parameter_unsupported` | A required `header` or `cookie` parameter; a `content` parameter; an object, or a list of non-primitives; a `style` other than `simple` (path) or `form` (query); a query list with `explode: false`. Optional header and cookie parameters are left out |
| `content_unsupported`   | A request body with no JSON media type (form, multipart), or a 2xx response that has content but no JSON                                                                                                                                                 |
| `name_collision`        | Two parameters with one name (`id` in path and query), or a parameter named `body`                                                                                                                                                                       |

**5.2 The output** is the schema of the 2xx responses:

- each 2xx response (`200` to `299`, and `2XX`) gives its JSON schema, or `{ "type": "null" }` when it has no content
- one distinct schema is the output as it is; several become `anyOf`
- no 2xx response fails with `response_unsupported`

**5.3 Schemas.** Each schema the actions reach is rewritten to the manifest's dialect, JSON Schema 2020-12 within spec §5:

- **References.** `#/components/schemas/<Name>` becomes `#/schemas/<Name>`, with each character outside `[A-Za-z0-9_]` written as `_`. Only schemas the actions reach are copied, transitively. A name that's empty, starts with a non-letter, is over 64 characters or is taken by another component fails with `schema_name_invalid`. Parameters, request bodies and responses under `components` are resolved in place.
- **OpenAPI 3.0's dialect:** `nullable: true` adds `"null"` to `type`, and to `enum` when there is one. A boolean `exclusiveMinimum` or `exclusiveMaximum` becomes the 2020-12 number form. Siblings of a `$ref` are dropped, as 3.0 ignores them.
- **OpenAPI 3.1:** a `jsonSchemaDialect` or `$schema` other than 2020-12 fails with `dialect_unsupported`.
- **Keywords are kept from an allow-list:** the 2020-12 applicator, validation, unevaluated, format-annotation, content and meta-data vocabularies, plus `$ref`. Everything else is dropped, including `example`, `discriminator`, `xml`, `externalDocs` and every `x-*`. They mean nothing to a 2020-12 validator, and keeping them would put the upstream's vendor data in the contract, so an edit to an `x-*` field would count as drift (§7).
- **Patterns** the spec's checker refuses are dropped and reported, and a refused `patternProperties` key fails with `pattern_not_portable`, both as ADR-0025 §3.3 decides and for the same reason: the upstream still checks its own pattern. A `$schema` on a schema other than 2020-12 fails with `dialect_unsupported`, as the document's `jsonSchemaDialect` does.
- **`readOnly` and `writeOnly` stay as annotations.** A required `readOnly` property in a request schema makes the input stricter than the upstream; it's rare in generated specs and is a later change (§10).

**5.4 The action:**

| Manifest field | From                                                                                                            |
| -------------- | --------------------------------------------------------------------------------------------------------------- |
| `description`  | the config's `description`, else the operation's `summary`, else its `description`. Left out when all are empty |
| `input`        | §5.1                                                                                                            |
| `output`       | §5.2                                                                                                            |
| `idempotent`   | the config's, else §4's default. Written only when `true`                                                       |
| `timeoutMs`    | the config's. Left out for the hub's default, 10 seconds                                                        |

**5.5 The manifest:** `koopla` `"0.1"`, the config's `app` and `group`, `"transport": { "kind": "websocket" }`, the actions and the schemas, with members sorted, as JSON with two-space indents and a final newline. It is checked with `checkManifest` from `@koopla/spec/validate`; a problem there other than a pattern is a bug in the translation, and fails `generate` with `manifest_invalid` and the checker's problems. Members are in alphabetical order inside each action and schema, so the same document always gives the same text.

**5.6 The version.** `generate` owns every field of `koopla.json` except `version`. The first run writes `0.1.0`, as `koopla init` does. Later runs keep the file's version, and when the contract changed and the version didn't, print ADR-0014's warning: bump it, by a major version for a breaking change. `koopla test` says which kind it is. There is no comparator in TypeScript, and guessing would publish breaking changes as minor ones.

### 6. Serving a call

`run` declares each action with the SDK, with a pass-through Standard Schema (`validate: (value) => ({ value })`): the SDK has already checked the input against `koopla.json`, which is the only schema there is. The handler builds the request from the route and the input, sends it with `fetch`, and maps the answer.

**The request:**

- **URL:** `server` + the path template, each path parameter percent-encoded with `encodeURIComponent`. A path parameter of `.` or `..` is answered with -32602, before anything is sent: the URL parser would resolve it as a dot segment and reach another path on the upstream.
- **Query:** each query parameter present in the input, arrays as repeated keys.
- **Body:** `JSON.stringify(input.body)` with `Content-Type: application/json`, when the action has one.
- **Headers:** the config's `headers`, resolved once when `run` starts, and `Accept: application/json`.
- **`redirect: "manual"`.** A redirect would carry the config's headers to wherever it points. A 3xx is answered as any other non-2xx.
- **No retries in the adapter.** Retrying is the hub's job, with the rule's policy and the call's `id` (ADR-0013).

**The answer:**

| Upstream                                                    | Adapter answers                                                                                                            | Hub then (ADR-0013 §3)                                          |
| ----------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------- |
| 2xx                                                         | the JSON body, or `null` with no content. The SDK checks it against `output`. A body that isn't JSON is `ActionError(502)` | `ok`, or `output_invalid`; the 502 is retried                   |
| 400 or 422                                                  | `ActionError(-32602)`: the upstream refused the input                                                                      | never retried                                                   |
| any other status, 3xx included                              | `ActionError(status)`                                                                                                      | retried                                                         |
| not reached: DNS, connection refused, TLS                   | `ActionError(502)`                                                                                                         | retried                                                         |
| sent, but no answer: a reset or the upstream deadline below | idempotent: `ActionError(504)`. Otherwise **no answer** (below)                                                            | idempotent: retried. Otherwise the hub's `timeout`: not retried |

- **Which failures are "not reached":** a `fetch` error whose code (or its cause's) is one of `ENOTFOUND`, `EAI_AGAIN`, `ECONNREFUSED`, `EHOSTUNREACH`, `ENETUNREACH`, `UND_ERR_CONNECT_TIMEOUT`, or a certificate or TLS-version failure before the request is sent. Everything else, including a code the list doesn't know, counts as "sent, but no answer": the cautious reading, since the other would retry something that ran.
- **Every `ActionError` carries `data: { status, body }`:** the upstream's status (`null` when not reached) and its body, parsed as JSON when it is, else text, cut to 4 KiB. The message names the operation and the status, never a header.
- **Why no answer for an unknown outcome.** The upstream may have run a non-idempotent action. Any answered error except the four final codes is retried, which could create a second invoice. Not answering lets the hub record `timeout`, its own "maybe", which ADR-0013 retries only for idempotent actions, and a person can replay it. So the handler waits until the call's deadline (the action's `timeoutMs`, or 10 seconds) and the hub's timeout has passed, then returns. By then the hub has recorded the outcome, and the answer changes nothing.
- **The upstream deadline** is the action's timeout plus one second, or `call.signal`, whichever comes first. The hub gives up first, so a slow upstream is a `timeout` on the Events page, not an adapter error.
- **Logs** are lines on stderr with the call id, the action, the method, the path template and the status, never a body, a header value or a URL's credentials (ADR-0011 §5): `✓ create_invoice  POST /invoices  201  call_1` (action names padded to the widest, so a run's log reads as a table), with `✕` for an error and `!` for a call that is waiting out an unknown outcome.

### 7. Drift: the upstream changed

The contract in `koopla.json` must match what the upstream does now, or a changed app silently breaks the others. So:

- **`run` starts by translating again** from the document and the config, and compares the result with `koopla.json`, without `version`, as canonical JSON. A difference exits 1 with `koopla_json_stale`, with `✕ koopla.json is out of date with <document>: get_invoice, schema Item changed. Run koopla-openapi generate, then start run again. (koopla_json_stale)`: it names the actions and schemas that changed, and says what to run. A document that can't be read fails start the same way: the contract can't be confirmed. The comparison is by name: an action's name, `schema <name>`, then any other member, so the message says what moved.
- **When `openapi` is a URL, `run` reads it again every 5 minutes.** Drift logs the same error, closes the app and exits 1, so the hub holds its calls rather than send them to an upstream whose contract changed. A read that fails logs a warning and keeps serving. Only the listed operations count: an upstream that adds an endpoint isn't drift.
- **Then the usual path:** `generate`, bump the version as `koopla test` advises, and `run`. The SDK publishes the new version, and the hub's compatibility check pauses the rules a breaking change affects (ADR-0022).
- **Between reads,** the SDK checks every output against `koopla.json`, and the hub records a mismatch as `output_invalid` against the version.

### 8. The package

```text
adapters/
├── AGENTS.md                 what every adapter follows (below)
├── CLAUDE.md                 @AGENTS.md
└── openapi/                  @koopla/adapter-openapi, MIT, bin koopla-openapi
    ├── AGENTS.md, CLAUDE.md, LICENSE, README.md, package.json, tsconfig*.json
    ├── config.schema.json    the config's schema (§4)
    ├── src/
    │   ├── bin.ts            the only file that touches process: argv, env, exit codes, signals
    │   ├── config.ts         reads and checks koopla-openapi.json; resolves ${NAME}
    │   ├── document.ts       reads the document: file or URL, JSON or YAML; local $refs
    │   ├── source.ts         what both commands read: the config, the document and koopla.json, through a Files interface
    │   ├── translate.ts      document + config → manifest, routes, dropped patterns, or errors. Pure
    │   ├── schema.ts         one OpenAPI schema → the manifest's dialect (§5.3). Pure
    │   ├── request.ts        route + input → Request. Pure
    │   ├── response.ts       Response → result or ActionError (§6). Pure
    │   ├── drift.ts          what differs between a translation and koopla.json (§7). Pure
    │   ├── generate.ts       the generate command: version, write or --check
    │   ├── run.ts            the run command: drift, the SDK app, the handlers, the 5-minute read
    │   └── errors.ts         AdapterError with a closed union of codes, AdapterErrors, UsageError
    └── test/
```

- **Dependencies point inward:** `bin` → `generate`, `run` → `source` → `translate` → `schema`, `document`; `run` → `request`, `response`, `drift`. The package builds with `rootDir` at its folder, so `config.schema.json` is imported as JSON and the bin is `dist/src/bin.js`. The pure modules import nothing with side effects.
- **Runtime dependencies:** `@koopla/sdk` and `@koopla/spec` (`workspace:*`), `ajv` at the version `@koopla/spec` pins, and `yaml` (ISC) at the version the CLI pins, for YAML documents. No OpenAPI library: we need local references and a dozen schema rules, not a validator for the whole format.
- **Errors are typed:** `AdapterError` with `code` from a closed union (`config_invalid`, `env_missing`, `server_missing`, `actions_missing`, `operation_not_found`, `openapi_unsupported`, `dialect_unsupported`, `ref_unsupported`, `parameter_unsupported`, `content_unsupported`, `response_unsupported`, `name_collision`, `schema_name_invalid`, `pattern_not_portable`, `manifest_invalid`, `document_unreadable`, `koopla_json_stale`), each with the action and the document location it concerns. A translation reports all its errors at once, as `AdapterErrors`; `UsageError` is a bad command line. The SDK's own errors pass through as they are.
- **Output** is plain lines on stderr, one per finding, with the CLI's glyphs (`✓`, `!`, `✕`) and no colour; `generate` ends with one summary line (`Wrote koopla.json: billing 0.1.0, 2 actions from openapi.json`) and a line per action (`create_invoice  POST /invoices`). The version warning is `! koopla.json changed but version is still 0.1.0. If a hub already has 0.1.0, bump it (major if callers break; koopla test tells you).` It doesn't use the CLI's kit: MIT may import MIT, but an adapter that pulls in the CLI and its pinned TypeScript would be ten times its size. A failure is one `✕` line for each error with its code at the end, such as `✕ upload: the request body is multipart/form-data, and only JSON is read (content_unsupported)`, and `✕ nope: operation doesNotExist is not in the document (operation_not_found)`; a dropped pattern is a `!` line. `run` prints `✓ billing 0.1.0 serves 2 actions of https://api.example.com` once it is joined. The Designer reviews the wording on the PR.
- **Exit codes:** 0 done, 1 an `AdapterError` or an SDK error, 2 a usage error.
- **Node 22 and later,** ESM only, as the SDK.

**`adapters/AGENTS.md`** sets what every later adapter follows: it is an SDK app with a normal manifest, generated into a committed `koopla.json`; it changes nothing in the hub or the spec; it exposes only what its config lists; secrets come only from the environment; and it never imports `hub/`, `dashboard/` or `cli/`.

**Workspace changes** in the same PR: `adapters/*` in `pnpm-workspace.yaml`, the root `tsconfig.json`'s references, `make build`, `make test` and `make e2e`; the packages table in the root `AGENTS.md` (and out of "Not built yet"); `LICENSING.md` without "(later)"; this ADR's row in `README.md`. The PR's changelog item uses area `sdk`: the changelog's areas are `hub`, `cli`, `sdk` and `spec` (`site/src/releases/format.ts`), and a new one would add a filter chip to the changelog page, which is a design change for its own issue.

### 9. Tests, and the end-to-end target

**Unit tests (Vitest), written first:**

- **Translation cases** in `adapters/openapi/test/cases/<name>/`: `openapi.json` or `.yaml`, `koopla-openapi.json`, and either the expected `koopla.json` or `errors.json` (`[{ action, code }]`). Every expected `koopla.json` must pass `checkManifest`. The cases cover each row of §5's tables: path, query and array parameters, `body` required and not, no body, `nullable`, boolean exclusive bounds, `$ref` siblings in 3.0, a 3.1 `anyOf` with `null`, several 2xx responses, 204, each failure code, a dropped pattern, YAML, and two real documents: the Swagger Petstore 3 (3.0, Apache-2.0) and the FastAPI billing app's own (3.1).
- **Requests and answers:** a table for `request.ts` (encoding, `.` and `..`, arrays) and one for `response.ts` with every row of §6's table, including "no answer" for a non-idempotent action with fake timers.
- **Drift and generate:** a stale `koopla.json` fails `run`; `--check`; the version warning.

**The end-to-end test,** `e2e/test/adapter-openapi.test.ts`, run by `make e2e`, on two new examples:

- **`examples/billing-api/`:** a FastAPI app with **no Koopla code**, a uv workspace member like `invoicer-py/`. It serves `POST /invoices` and `GET /invoices/{id}`, FastAPI's own `/openapi.json`, and records what it receives.
- **`examples/billing-adapter/`:** the adapter's folder (§3) for it, as `@koopla-examples/billing-adapter`, with `koopla-openapi.json`, the generated `koopla.json` and `rules/invoice-in-billing.yaml` (`shop.order.paid` → `billing.create_invoice`, mapping the order into `body`). FastAPI writes its `operationId`s from the function and the path (`get_invoice_invoices__invoice_id__get`), so the config names `get_invoice` as `GET /invoices/{invoice_id}`. The API sends back what it took on `GET /received`, which isn't in its document, and wants `X-Api-Key` from `BILLING_API_KEY`, which the config's `headers` read.

The test starts the hub, the shop, the billing API and the adapter as processes; runs `koopla-openapi generate --check` (the committed `koopla.json` matches FastAPI's live document); checks that `run` refuses a copy whose `koopla.json` has fallen behind it (§7); runs `koopla pair` and `koopla rules apply` in the adapter's folder, with the adapter reading `KOOPLA_HUB` and `KOOPLA_TOKEN` from the `.env.local` that `pair` wrote; places an order; and checks that the billing API received the mapped invoice, and that the delivery is `delivered` with an `ok` call. **That is the "done when".** The PR also records one manual run of `generate` against the public Petstore 3 URL.

### 10. What later issues add

- Form-encoded request bodies, for Stripe (§1 row 4); header and cookie parameters; object query parameters (`deepObject`).
- An `Idempotency-Key` header carrying the call's `id`, for upstreams that support one.
- Input copies without `readOnly` properties (§5.3).
- OAuth client credentials for upstreams that need them, if `headers` with a static token isn't enough.
- A dashboard label for adapters: the command palette calls every `websocket` app a "desktop app" today. `group` is the workaround.

## Options considered

- **Webhooks first.** Rejected for second place: they need a public URL and a signature scheme per sender, and most have no schema, so the first adapter couldn't show a contract check. OpenAPI's schema translation is also what webhooks reuse.
- **The hub hosts adapters, as it does MCP servers (a new `transport.kind`).** Rejected. It changes the spec, puts every upstream's credentials and HTTP mapping in the AGPL hub, and breaks "adapters live in `adapters/` and produce a normal manifest". The MCP precedent exists because MCP is a protocol the hub can speak once for every server; "any HTTP API" isn't one.
- **`http` transport for the adapter.** Rejected for this slice: it needs a public URL and call signatures, and gives an outbound-only adapter nothing. It can be added later with `KOOPLA_APP_URL` if someone needs it.
- **Generate the manifest in memory at `run`, with no `koopla.json`.** Rejected: the contract would live nowhere in git, `koopla pair` and `koopla test` couldn't read it, and every upstream redeploy would publish a new document under the same version, which is `version_conflict`.
- **Publish a new version automatically on drift, as MCP syncs do.** Rejected: that needs a comparator to pick the version, which exists only in Go and in the hub. Stopping and asking a person keeps breaking changes visible, and `koopla test` tells them which kind it is.
- **Expose every operation by default, filtered by tag.** Rejected for an explicit allow-list (§4): credentials and destructive endpoints.
- **Flatten the body into the input when there are no parameters.** Rejected (§5.1): two shapes, and a new query parameter would break rules.
- **An OpenAPI library** (`@apidevtools/swagger-parser`, `openapi-types`, schema converters). Rejected: validators for the whole format and external references we refuse anyway, for a dozen rules we need to own and test.
- **Answer every upstream failure with an `ActionError`.** Rejected for unknown outcomes on non-idempotent actions (§6): the hub would retry an action the upstream may have run.

## Consequences

- Any app with an OpenAPI 3 document joins a hub without its owner changing a line, and keeps Koopla's contract checks: a breaking upstream change stops the adapter until a person regenerates, and then pauses the rules it breaks.
- The hub, spec, CLI and dashboard stay as they are. Adapters ride on the SDK, so SDK fixes reach them for free, and their limits are the SDK's.
- An adapter is one more process for the user to run and keep alive. A hosted runner is a later product question.
- Rules see upstream fields under `body`, which is one level deeper than an SDK app's input.
- The webhook adapter (row 2) gets its own ADR, and reuses §5.3's schema translation and §8's package shape.

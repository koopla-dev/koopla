# ADR-0011: The JS SDK: the app object, schemas, serving calls, connecting and errors

- **Status:** Accepted
- **Date:** 2026-12-06
- **Issue:** BORG-398

## Context

BORG-398 builds `@koopla/sdk`, the library a JavaScript or TypeScript web app uses to join a hub. Its scope:

- a `koopla({ name })` app object with `app.action(name, schema, handler)`, `app.event(name, schema)`, `app.publish(event, payload)` and `app.connect()`
- `KOOPLA_TOKEN` and `KOOPLA_HUB` read from the environment
- actions served over HTTP, with adapters for Next.js route handlers and Express
- schemas inferred from TypeScript types where possible, and the manifest published on connect

It is done when the example shop app from the quickstart works using only the SDK, and the conformance suite passes.

[ADR-0001](0001-monorepo-layout-and-toolchain.md#next-adrs) asks for this ADR before any code: the SDK's public API, and the Node versions it supports. `sdk-js/AGENTS.md` says the public API is everything `src/index.ts` exports.

**What is already fixed elsewhere:**

- **Spec §2 to §7** fix the manifest, the call messages, how calls travel over HTTPS and how apps check the hub's signature. The manifest file is `koopla.json`.
- **[ADR-0005](0005-hub-core-storage-and-registry-api.md)** §2 and §7:
  - `POST /api/v1/manifests` publishes a manifest. Publishing the same version again with the same digest succeeds and changes nothing, "because the SDK publishes on every connect". The same version with a different document is a `409 version_conflict`.
  - SDKs send a heartbeat every 30 seconds, and an app is offline after 90 seconds without one.
- **[ADR-0007](0007-hub-authentication-pairing-tokens-and-scopes.md)**:
  - `koopla pair` (BORG-401) publishes the manifest and saves the token to `.env.local` as `KOOPLA_TOKEN`. Nothing else goes in that file, except `KOOPLA_HUB` when the hub isn't the default `http://localhost:7400` ([ADR-0016 §5](0016-koopla-pair-finding-the-hub-contract-check-and-the-token.md#5-envlocal)).
  - §12 says the SDK sends `Authorization: Bearer $KOOPLA_TOKEN` and branches on `unauthenticated` and `forbidden`.
- **[ADR-0009](0009-hub-calls-to-apps.md)**:
  - §4 is the HTTPS contract the SDK serves: a `POST` to `transport.url`, answered with `200` and at most 1 MiB.
  - §8 (built in BORG-444) is how the SDK checks that a call came from the hub. It fetches the hub's public keys in `connect()`, and verifies with `@koopla/spec/callsig`.
- **[ADR-0004 §5](0004-conformance-fixtures-checker-and-runner.md#5-who-runs-the-suite)** has this issue switch the SDK's conformance subjects from the spec's checker to the SDK's own code.

**What the artboards show.** The "Add the SDK" step of the Docs quickstart (`design/source/Docs.dc.html`):

```ts
import { koopla } from "@koopla/sdk";
import { OrderPaid, RefundInput } from "./schemas";

const app = koopla({ name: "shop" });

// events this app publishes
app.event("order.paid", OrderPaid);

// actions other apps can call
app.action("refund_order", RefundInput, async (input) => {
  return refunds.create(input);
});

await app.connect(); // uses KOOPLA_TOKEN
```

- **`koopla init`** ("koopla init" session on the CLI page) runs first. It is "Building schemas from your TypeScript types", and writes them into `koopla.json`.
- **`koopla pair`** ("koopla pair" session) publishes the manifest ("Published shop@2.4.1 · 3 actions · 2 events") before the app ever runs. It ends with "The SDK connects when your app starts".

So two things constrain this ADR. First, `koopla pair` and `app.connect()` both publish the manifest, and one version must mean one document (ADR-0005). Second, TypeScript types are erased at run time: the SDK can't see them.

**Not decided here:**

- the hub's event intake API (BORG-396, ADR-0010)
- retries and the offline queue (BORG-397, in the hub)
- how `koopla init` builds schemas from types (BORG-400)
- the WebSocket transport (P4)
- publishing to npm (P3)

## Decision

### 1. The API at a glance

The quickstart works as the artboard shows it. Serving the hub's calls takes one more line, which the artboard leaves out (§5):

```ts
// lib/koopla.ts
import { koopla } from "@koopla/sdk";
import { OrderPaid, RefundInput } from "./schemas"; // Zod, Valibot, ArkType…

export const app = koopla({ name: "shop" });
export const orderPaid = app.event("order.paid", OrderPaid);
app.action("refund_order", RefundInput, async (input, call) => {
  return refunds.create(input, { idempotencyKey: call.id });
});

// Next.js: app/api/koopla/route.ts
export const POST = app.fetch;

// Express
server.post("/koopla", expressHandler(app)); // from "@koopla/sdk/express"
await app.connect();

// anywhere
await orderPaid.publish({ order, paidAt }); // typed
await app.publish("order.paid", { order, paidAt }); // checked at run time
```

**What `@koopla/sdk` exports** (`src/index.ts`, and nothing else):

```ts
export function koopla(options: KooplaOptions): App;

export interface KooplaOptions {
  readonly name: string; // the app id: koopla.json's "app"
  readonly manifest?: unknown; // the parsed koopla.json. Default: read ./koopla.json (§3)
  readonly hub?: string; // default: KOOPLA_HUB, then http://localhost:7400
  readonly token?: string; // default: KOOPLA_TOKEN
  readonly url?: string; // default: KOOPLA_APP_URL. Replaces transport.url (§3)
  readonly logger?: Logger; // default: console
}

export interface App {
  readonly name: string;
  action<S extends StandardSchemaV1>(
    name: string,
    input: S,
    handler: (input: StandardSchemaV1.InferOutput<S>, call: Call) => unknown,
  ): void;
  event<S extends StandardSchemaV1>(name: string, payload: S): Event<S>;
  publish(event: string, payload: unknown): Promise<EventReceipt>;
  connect(): Promise<void>;
  readonly fetch: (request: Request) => Promise<Response>; // bound, so it can be passed around
  close(): void;
}

export interface Event<S extends StandardSchemaV1> {
  readonly name: string;
  publish(payload: StandardSchemaV1.InferInput<S>): Promise<EventReceipt>;
}

export interface Call {
  readonly id: string; // the same on every attempt (spec §7)
  readonly attempt: number;
  readonly rule: string | undefined;
  readonly event: string | undefined;
  readonly signal: AbortSignal; // aborts when the hub hangs up
}

export interface Logger {
  warn(message: string, details?: object): void;
  error(message: string, details?: object): void;
}

export class ActionError extends Error {} // (code, message, data?): §7
export abstract class KooplaError extends Error {} // and its subclasses: §7
export type { KooplaErrorCode, Mismatch, Problem, EventReceipt };
export const VERSION: string;
```

`@koopla/sdk/express` exports `expressHandler(app)` (§5).

`Json` and `JsonObject` are not exported: nothing in the API takes or returns one. A handler returns `unknown`, which is sent as JSON, and `ActionError`'s `data` is `unknown` for the same reason.

- **Handlers may return a value or a promise.** The result is sent as JSON, and `undefined` becomes `null`.
- **`app.event` returns an `Event` handle,** so publishing is typed by the event's schema. `app.publish(name, payload)` is the untyped form the issue names. Both run the same code. TypeScript can't type `app.publish` by name, because `app.event(...)` is a statement, not a chain, and assertion signatures would make every app annotate `const app: App`.
- **Everything is declared before `connect()` starts.** Declaring later, or twice, throws a `DeclarationError` (§7).
- **`koopla()` never throws for a missing environment variable.** Modules that build the app are imported at build time too, for example by `next build`, so the check waits for `connect()`.

> [ADR-0031](0031-websocket-transport-sessions-offline-hold-and-sdk.md) §7 adds `app.connection`, `app.onConnection()` and the `ConnectionState` type. A `websocket` app takes its calls on the connection it opens, and never mounts `app.fetch`.

> The Python SDK, `koopla`, has this API in Python's shape: a `Koopla` with `@app.action`, `app.event`, `publish` and `apublish`, and mounts for FastAPI and Flask ([ADR-0033 §2](0033-python-sdk-api-schemas-transports-packaging-and-init.md#2-the-api-at-a-glance)).

### 2. Schemas: types at build time, the contract in `koopla.json`, parsers in code

There are three jobs, and each has one home:

| Job                               | Where                                                  | When       |
| --------------------------------- | ------------------------------------------------------ | ---------- |
| TypeScript types → JSON Schema    | `koopla init` (BORG-400), with the TypeScript compiler | build time |
| The contract other apps rely on   | `koopla.json`, in git                                  | always     |
| Typing and parsing values in code | the schema passed to `app.action` and `app.event`      | run time   |

**`koopla.json` is the contract.** `koopla pair` publishes it, and the SDK publishes the same document on connect (§4). The hub checks calls against it, and `koopla test` checks it against the live contract in CI ([ADR-0021](0021-koopla-test-the-check-endpoint-ci-tokens-and-output.md)). The SDK never builds a manifest from code.

**Inferring schemas from TypeScript types is the CLI's job.** `koopla init` reads the app's types (its routes and server actions, and once the SDK is in, the input and return types of each handler and the type each event is published with) and writes JSON Schemas into `koopla.json`. That includes output schemas, which no run-time code can see. BORG-400 decides how. It warns about any type it can't infer, as its artboard shows. The SDK never runs the TypeScript compiler: types don't exist at run time, and the compiler is too large for server and edge bundles.

**In code, each action and event takes a [Standard Schema](https://standardschema.dev) v1.** That covers Zod (3.24 and later), Valibot 1, ArkType 2, Effect Schema and others, with no dependency on any of them. The schema does two things:

- it types the handler's `input` and the event's payload, through `StandardSchemaV1.InferOutput` and `InferInput`
- it parses the value with `~standard.validate`, so defaults and transforms apply

A value without `~standard` throws a `DeclarationError`.

**Every value is checked against `koopla.json` too,** with `@koopla/spec/validate`. `checkManifest` compiles the schemas once, on connect, and `CheckedManifest.check` checks against them.

| Value         | Order                                                          | When the contract check fails                                      | When the code's schema fails                                                         |
| ------------- | -------------------------------------------------------------- | ------------------------------------------------------------------ | ------------------------------------------------------------------------------------ |
| action input  | contract, then code. The handler gets the code schema's output | `-32602`, with the problems                                        | `-32602`, with the problems, and a warning that the code disagrees with the contract |
| action output | contract only: no output schema in code                        | sent anyway, and a warning. The hub records it as `output_invalid` | n/a                                                                                  |
| event payload | code, then contract. The hub gets the code schema's output     | `PayloadInvalidError`, and nothing is sent                         | `PayloadInvalidError`, and nothing is sent                                           |

- **A bad output is still sent.** The hub records it as a contract failure that names the version, which is what the Events page shows (ADR-0009 §2). Hiding it behind a `-32603` would lose that.
- **Problems** have the spec's shape, `{ code, at, message }`. An issue from the code's schema becomes code `schema`, with a JSON Pointer built from its `path`.

**Names must agree.** On connect, the action names declared in code must equal the actions in `koopla.json`, and the same for events. Otherwise `connect()` fails with a `ManifestMismatchError` that lists each missing or extra name. An action in `koopla.json` without a handler would answer every call with `-32601`. An action in code but not in `koopla.json` would never be called.

**Schemas are not compared.** The code's schema and `koopla.json`'s schema for the same action are not checked for equality. Drift between them can't break another app silently, because the contract is checked on every value: a stricter code schema shows up as a `-32602` with a warning, and an event that breaks the contract is never sent. `koopla init`'s diff (BORG-400) catches drift before a deploy, and `koopla test` reports it in CI as a warning ([ADR-0021 §11](0021-koopla-test-the-check-endpoint-ci-tokens-and-output.md#11-drift-kooplajson-behind-the-code-borg-481)).

### 3. Configuration

| Setting    | Option     | Environment      | Default                         | Checked                                                        |
| ---------- | ---------- | ---------------- | ------------------------------- | -------------------------------------------------------------- |
| App id     | `name`     | none             | required                        | on connect: equals `koopla.json`'s `app`                       |
| Manifest   | `manifest` | none             | `koopla.json` in the cwd        | on connect: the spec's checker, and `transport.kind` is `http` |
| Hub        | `hub`      | `KOOPLA_HUB`     | `http://localhost:7400`         | on connect: an absolute `http:` or `https:` URL                |
| Token      | `token`    | `KOOPLA_TOKEN`   | none                            | on connect: present. The hub decides whether it is valid       |
| Public URL | `url`      | `KOOPLA_APP_URL` | `koopla.json`'s `transport.url` | on connect: an absolute `http:` or `https:` URL                |
| Logger     | `logger`   | none             | `console`                       | none                                                           |

- **Precedence:** option, then environment, then default. Options are for tests and for runtimes without `process.env`.
- **The environment is read once,** in `koopla()`, from `globalThis.process?.env`.
- **The SDK never reads `.env` files.** Next.js loads `.env.local` itself. A plain Node app runs with `node --env-file=.env.local`. Loading files would be a side effect of importing a library.
- **The hub's default** is the address the Docs and "koopla pair" artboards use. In production, a missing `KOOPLA_HUB` fails as `HubUnreachableError`, and its message names `KOOPLA_HUB`.
- **`KOOPLA_APP_URL`** is where the hub calls this app. That differs between a laptop and production, but `koopla.json` holds one URL. When it's set, the SDK publishes `koopla.json` with `transport.url` replaced, and nothing else changed. `koopla pair` (BORG-401) must apply it the same way, or `connect()` publishes a different document under the same version and gets `version_conflict`.
- **Reading `koopla.json`.** Without the `manifest` option, the SDK reads `koopla.json` from `process.cwd()` on connect, with `node:fs`. That code sits behind a subpath import, `#manifest-file`:
  - the `node` condition reads the file
  - the `default` condition throws a `ConfigError` that says to pass `manifest`

  So bundles for edge runtimes never contain `node:fs`. An app there passes `manifest`, for example `import manifest from "../koopla.json" with { type: "json" }`.

- **`koopla.yaml` is not read.** The spec lets authors keep YAML, and tools convert it before publishing. A YAML parser is a dependency the SDK doesn't need yet. If only `koopla.yaml` exists, the `ConfigError` says so.

### 4. Connecting

`connect()` runs these steps:

1. **Lock** the declarations.
2. **Load** `koopla.json` (§3) and check it with `checkManifest`. Problems fail with `ManifestInvalidError`. A `transport.kind` other than `http` fails with `ConfigError`.
3. **Match** `app` against `name`, and the action and event names against the declarations (§2). A difference fails with `ManifestMismatchError`.
4. **Publish** the document, with `transport.url` replaced when `url` is set: `POST /api/v1/manifests` with the token. `201` and `200` both succeed.
5. **Fetch the keys** with `GET /api/v1/call-keys`.
6. **Start the heartbeat:** `POST /api/v1/apps/{app}/heartbeat` every 30 seconds, on a timer that is `unref()`'d, so it never keeps a process alive.

The rules:

- **It is single-flight and idempotent.** A call while an attempt runs returns that attempt's promise, and a call after success resolves at once.
- **It makes one attempt.** On failure it rejects with a typed error and leaves the app disconnected. The next `connect()`, served call or `publish` tries again. Steps 1 to 3 are local, so their result is kept after they first pass.
- **It doesn't retry or wait for the hub.** An app that must start while its hub is down writes `app.connect().catch(log)`, and the SDK connects on the first call or publish.
- **`fetch` and `publish` connect lazily** when the app isn't connected. A Next.js app therefore needs no `connect()` call. It can connect early in `instrumentation.ts`'s `register()`. A top-level `await app.connect()` would run during `next build`.
- **Every request to the hub times out after 10 seconds,** as `HubUnreachableError`.
- **A heartbeat failure is logged, never thrown.**
  - A `401` stops the heartbeat and logs that the token was revoked and `koopla pair` must run again.
  - A `404 app_not_found` marks the app disconnected, so the next attempt publishes again.
  - Anything else is a warning, and the next beat tries again.
- **`close()`** stops the heartbeat and marks the app disconnected. Calls in progress finish.
- **On serverless hosts** timers don't run between requests, so heartbeats stop while the function sleeps. Answered calls still count towards presence (ADR-0009 §2).

> [ADR-0031](0031-websocket-transport-sessions-offline-hold-and-sdk.md) §7: for a `websocket` app, `connect()` publishes the manifest, then opens the session, and keeps it open with backoff until `close()`. It sends no heartbeat: the session's `ping` replaces it.

### 5. Serving calls: the core and the adapters

**The core is `app.fetch(request): Promise<Response>`,** a Fetch API handler. It uses only `Request`, `Response` and Web Crypto, so it runs unchanged on Node, Bun, Deno and edge runtimes. Each request goes through these steps, and the first that fails answers:

| Step | Check                                                                                   | Failure answer                                                           |
| ---- | --------------------------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| 1    | The method is `POST`                                                                    | `405`, with `Allow: POST`                                                |
| 2    | The app is connected, or connects now (§4)                                              | `503`, problem `not_connected`                                           |
| 3    | The body is at most 1 MiB. It is read as bytes                                          | `413`                                                                    |
| 4    | The signature verifies with `callsig.verify`, with the app id as the endpoint (spec §7) | `401`, problem `signature_invalid`, with the `VerifyCode` as `reason`    |
| 5    | The body is JSON                                                                        | `200`, JSON-RPC `-32700` with `"id": null`                               |
| 6    | `checkCall` finds no problems, and the message is a request                             | `200`, `-32600` with `data.problems`, and the `id` if it is a string     |
| 7    | `(id, meta.attempt)` hasn't run before in this process                                  | `409`, problem `call_replayed`                                           |
| 8    | The action is declared                                                                  | `200`, `-32601`                                                          |
| 9    | The input passes the contract, then the code's schema (§2)                              | `200`, `-32602` with `data.problems`                                     |
| 10   | The handler runs with the parsed input and a `Call`                                     | `ActionError`: its `code`, `message` and `data`. Anything else: `-32603` |
| 11   | The result is JSON of at most 1 MiB, and is checked against the output schema (§2)      | `-32603` when it can't be serialised or is too large                     |

The answer is `200` with `Content-Type: application/json`, or one of the statuses above.

- **The signature is checked before the body is parsed,** as spec §7 requires.
- **Keys are fetched again** when no key verifies, at most once a minute, and the check runs once more (spec §7).
- **Statuses other than `200` mean the action didn't run.** The hub records them as `unreachable` with the status (ADR-0009 §2). Error problems are RFC 9457 objects like the hub's own, with `code` and, for step 4, `reason`. They carry nothing secret.
- **The replay cache** is in memory, per process. It keeps `(id, attempt)` for 10 minutes, twice the signature tolerance, and at most 10,000 entries, dropping the oldest. Several instances don't share it, so this is best effort, as the spec's SHOULD allows. An entry is added just before the handler runs.
- **`-32603` never carries the thrown error's message,** which may hold internals. The SDK logs the error with the call id, the action and the attempt.
- **Logs never contain a body.** An input or a result can hold personal data (ADR-0009 §6). Warnings carry the call id, the action and the problems' `at` and `code`.

**Next.js needs no adapter.** An App Router route handler is a Fetch handler, so `export const POST = app.fetch` in `app/api/koopla/route.ts` is the whole integration. It works in the Node and Edge runtimes; the Edge runtime needs the `manifest` option (§3). A `@koopla/sdk/next` entry point would be a function that returns `app.fetch`, so there is none.

**Express gets `@koopla/sdk/express`:**

```ts
export function expressHandler(
  app: App,
): (
  req: IncomingMessage,
  res: ServerResponse,
  next?: (error?: unknown) => void,
) => void;
```

- It reads the raw body itself, stopping after 1 MiB and one byte, because the signature covers the exact bytes. It builds a `Request` whose `signal` aborts when the response closes, calls `app.fetch`, and writes the `Response` back.
- **It must see the unread body.** If a body parser such as `express.json()` ran first (`req.body` is set, or the stream has ended), it calls `next(new BodyConsumedError())`, or answers `500` without `next`. The error's message says to mount the handler before `express.json()`.
- **It is typed with `node:http`'s types.** Express's `req` and `res` extend them, so the SDK depends on neither `express` nor `@types/express`. The same handler works with `http.createServer`.
- Other frameworks use `app.fetch` (Hono, Bun, Deno) or the Node handler. No more adapters come in P1.

### 6. Publishing events

`app.publish(event, payload)` and `Event.publish(payload)` run the same steps:

1. The event is declared with `app.event`. Otherwise `DeclarationError`.
2. The app is connected, or connects now (§4).
3. The payload passes the code's schema, then the contract (§2). Otherwise `PayloadInvalidError`, and nothing is sent.
4. The SDK sends `POST /api/v1/apps/{app}/events` with the token and `{ "event", "payload" }`, and resolves with the hub's `202` body, an `EventReceipt` (`id`, `receivedAt`). That endpoint is [ADR-0010 §2](0010-events-and-rules.md#2-publishing-an-event)'s (BORG-396, PR #18).

- **The event name is the short one,** `order.paid`. The hub adds the app id.
- **One attempt, no queue in the SDK.** A hub that's down gives `HubUnreachableError`, and the app decides what to do. An in-process queue would lose events on restart and send duplicates after a timeout. Once the hub has accepted an event, delivering it is the hub's job (BORG-397).
- **The hub checks the event again,** against the version it holds. Its `422 event_invalid` becomes a `PayloadInvalidError` with the hub's problems and the event's `id`, because the hub recorded the event. That happens when the hub has a different version of the manifest than the running code, for example during a deploy.
- **`EventReceipt` comes from `@koopla/spec/types`,** which BORG-396 generates from `hub-api.schema.json`, and the SDK re-exports it.

### 7. Errors

**Every error the SDK throws is a `KooplaError`,** with a `code` from a closed union. Callers branch with `instanceof` or on `error.code`, and messages are for people (as `CliError` does, [ADR-0006 §5](0006-cli-structure-output-kit-and-errors.md#5-errors-error-codes-and-exit-codes)).

| Class                   | `code`                | Thrown by                    | When                                                                                                              | Carries                                            |
| ----------------------- | --------------------- | ---------------------------- | ----------------------------------------------------------------------------------------------------------------- | -------------------------------------------------- |
| `ConfigError`           | `config_invalid`      | `connect`                    | No token; a URL that isn't absolute `http(s)`; no readable `koopla.json`; not an `http` transport                 | `setting`                                          |
| `DeclarationError`      | `declaration_invalid` | `action`, `event`, `publish` | A duplicate name; declaring after `connect` started; publishing an undeclared event; a schema without `~standard` | `declared`, the action's or event's name           |
| `ManifestInvalidError`  | `manifest_invalid`    | `connect`                    | `koopla.json` fails the spec's checker, locally or as the hub's `422`                                             | `problems`                                         |
| `ManifestMismatchError` | `manifest_mismatch`   | `connect`                    | `name` isn't `koopla.json`'s `app`, or the declared names differ (§2)                                             | `mismatches: { kind, name, missingFrom }[]`        |
| `VersionConflictError`  | `version_conflict`    | `connect`                    | The hub's `409`: this version was published with a different document. The message says to bump `version`         | `app`, `version`                                   |
| `UnauthenticatedError`  | `unauthenticated`     | `connect`, `publish`         | The hub's `401`. The message says to run `koopla pair`                                                            | none                                               |
| `ForbiddenError`        | `forbidden`           | `connect`, `publish`         | The hub's `403`                                                                                                   | `scope`, when the hub names one                    |
| `HubUnreachableError`   | `hub_unreachable`     | `connect`, `publish`         | No connection, a timeout, a `5xx`, or an answer that isn't the expected JSON                                      | `hub`, `status`; `cause`                           |
| `HubError`              | `hub_error`           | `connect`, `publish`         | Any other problem from the hub, including codes added later                                                       | `status`, `problem`                                |
| `PayloadInvalidError`   | `payload_invalid`     | `publish`                    | The payload fails the code's schema or the contract, here or as the hub's `422 event_invalid` (§6)                | `event`, `problems`; `id` when the hub recorded it |
| `BodyConsumedError`     | `body_consumed`       | `expressHandler`             | A body parser read the body first (§5)                                                                            | none                                               |

- **The hub's problems map by their `code`,** never by status alone or by text. An unknown code is a `HubError`, so a new hub code never breaks an older SDK.
- **`DeclarationError` carries `declared`, not `name`,** because `name` is every `Error`'s class name, which callers and loggers read.
- **`ActionError` is not a `KooplaError`.** Handlers throw it to answer with a JSON-RPC error: `throw new ActionError(4090, "Order already refunded", { orderId })`. Its constructor throws a `RangeError` for a code that isn't an integer, or that sits in -32768 to -32000 and isn't one of the five codes spec §7 lists.
- **Problems** are `@koopla/spec`'s `Problem` type: the checker's problems as they are, and the code schema's issues as code `schema` (§2).

### 8. Package layout, dependencies and runtimes

```text
sdk-js/src/
├── index.ts            the public API, and nothing else
├── app.ts              koopla() and App: declarations, the connection, publish. Wires the rest
├── config.ts           options and environment → Config. Pure
├── manifest.ts         checks koopla.json, applies the URL, matches the declarations (§2, §4)
├── manifest-file.ts    #manifest-file under "node": reads ./koopla.json
├── manifest-file.default.ts   #manifest-file elsewhere: throws ConfigError
├── schema.ts           Standard Schema: parse, issues → problems
├── hub.ts              the hub's API: manifests, call keys, heartbeat, events; problems → errors
├── serve.ts            the serving core behind app.fetch (§5)
├── replay.ts           the replay cache
├── errors.ts           KooplaError, its subclasses, ActionError
└── express.ts          @koopla/sdk/express
```

- **Dependencies point inward.** Only `app.ts` imports `hub.ts`, `serve.ts` and `manifest.ts`, and they don't import each other's internals; `serve.ts` uses only the `Contract` type from `manifest.ts`. `express.ts` imports the `App` type, the body limit from `serve.ts` and `BodyConsumedError`. `index.ts` re-exports and holds no logic.
- **Runtime dependencies:**
  - `@koopla/spec`, for `validate`, `callsig` and `types`. It moves from `devDependencies` to `dependencies`.
  - `@standard-schema/spec`, types only, MIT.

  Nothing else. Dev dependencies add `zod`, for one interoperability test, and `express` with `@types/express`, for the adapter's tests.

- **ESM only,** as [ADR-0001 §3](0001-monorepo-layout-and-toolchain.md#3-typescript-one-pnpm-workspace) sets. CommonJS apps on Node 22.12 and later load it with `require()`.
- **Node 22 and later** (`"engines": { "node": ">=22" }`). Node 20 reached end of life on 2026-04-30, and Node 22 has every Web API the SDK uses, including Web Crypto's Ed25519. CI runs the SDK's unit and conformance tests on Node 22 as well as on `.nvmrc`'s 24, as one more matrix entry for `sdk-js` only. Other runtimes work when they have `fetch`, `Request`, `Response` and Web Crypto Ed25519, and pass `manifest`.
- **Tests control time with Vitest's fake timers.** There is no clock option.

### 9. Conformance

The build PR switches the SDK's subjects to its own code, and the `TODO(BORG-398)` in `sdk-js/test/conformance/conformance.test.ts` goes (ADR-0004 §5):

- **Manifests.** The subject is `manifest.ts`'s check, the step `connect()` runs on `koopla.json`. A valid fixture with a `websocket` or `mcp` transport is valid under the spec, so the SDK's `http` requirement is a later step, outside the subject.
- **Payloads.** The subject checks values with the function that serving and publishing use, on the case's manifest.
- **Calls.**
  - A fixture with a `method` member is a request. It is signed with a test key and sent through `app.fetch`, against a fake hub that serves the key. The subject returns the `data.problems` of a `-32600`, and none otherwise. The test app declares one action with a schema that accepts anything, so only steps 5 and 6 of §5 can refuse.
  - A fixture without `method` is a response. The SDK writes responses and never reads them, so these stay on the checker for good, with no marker, as the hub's requests do (ADR-0009 §9). The SDK's unit tests rebuild each valid response fixture from its fields and compare what `app.fetch` sends.
- **Event messages** (ADR-0010 §10). The SDK writes the `{ event, payload }` message itself in `publish` and never reads one, so, like responses, the `event` subject stays on the checker with no marker. The SDK's own checks on publishing are the declared event and its payload, which the payload subject covers.
- **Signatures.** The `verify` subject builds a `Request` from the case, with the case's keys and its clock under fake timers, and sends it through `app.fetch`. A `401` returns `{ ok: false, code: reason }`, and any other answer `{ ok: true }`.

### 10. Tests

Tests come first, as in ADR-0005 §9. Integration tests run against a fake hub in `test/support/hub.ts`. It is an HTTP server on a free port, with the four endpoints the SDK calls. It types its bodies with `@koopla/spec/types`, and signs its calls with `@koopla/spec/callsig`.

| File          | Tests                                                                                                                                                                                                                                                                                                                                                                                                              |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `config`      | Each setting: option over environment over default. No `process`. A bad URL. A missing token fails on connect, not in `koopla()`                                                                                                                                                                                                                                                                                   |
| `manifest`    | The manifest fixtures. A missing file; a `koopla.yaml` only; a non-`http` transport. `name` against `app`. Each kind of name mismatch. `url` replaces `transport.url` and changes nothing else                                                                                                                                                                                                                     |
| `schema`      | A minimal hand-written Standard Schema, sync and async. Issues with nested and numeric paths become pointers. A real Zod 4 schema: types (with `expectTypeOf`) and a transform                                                                                                                                                                                                                                     |
| `replay`      | The 10-minute window and the capacity, dropping the oldest                                                                                                                                                                                                                                                                                                                                                         |
| `serve`       | Every row of §5, including the `Allow` header, a body of exactly 1 MiB and one byte more, each `VerifyCode`, a refetch on an unknown key (and not twice within a minute), a replay, and an expired replay entry. `ActionError` codes, including a `RangeError` for reserved ones. A thrown `Error` whose message isn't sent. `undefined` → `null`. An invalid output sent with one warning, and no body in any log |
| `hub`         | Each problem code → its class. An unknown code → `HubError`. A timeout, a refused connection, a `502` with HTML                                                                                                                                                                                                                                                                                                    |
| `app`         | `connect()`: the steps in order, single flight, idempotent, a failed attempt retried by the next call, lazy connection from `fetch` and `publish`. The heartbeat every 30 s, and on `401` and `404`. `close()`. `DeclarationError` for each case. `publish`: both checks, nothing sent on failure, the answer returned                                                                                             |
| `express`     | A real Express app and `http.createServer`: a signed call end to end. `express.json()` mounted first → `BodyConsumedError`. 1 MiB. The client hangs up → `call.signal` aborts                                                                                                                                                                                                                                      |
| `quickstart`  | The artboard's sample, as it is, with Zod schemas and a `koopla.json` for it. The fake hub sees the manifest published as `koopla.json`, sends a signed `refund_order` call that the handler answers, and takes in `order.paid`. This is the first "done when". The end-to-end test with the real hub and two example apps is BORG-406                                                                             |
| `conformance` | §9: the second "done when"                                                                                                                                                                                                                                                                                                                                                                                         |

## Options considered

**Where schemas come from**

- **The SDK builds the manifest from code.** `koopla({ name })` has no version or transport, and `app.action` has no output schema. `koopla pair` publishes before the app runs, so it needs a file. Two documents for one version end in `version_conflict`. Rejected: `koopla.json` is the one contract.
- **Inferring JSON Schema from TypeScript types at run time,** with the compiler API or a compiler plugin. Types are erased; the compiler would ship in every server and edge bundle; a plugin ties the SDK to one bundler. Rejected: the CLI does it at build time.
- **Plain JSON Schema objects in code.** Typing the handler would need a large type-level JSON Schema parser, and code would hold a second copy of `koopla.json`'s schemas. Rejected for P1. Accepting them later is additive.
- **Comparing the code's schema with `koopla.json`'s on connect,** through Standard JSON Schema. Different generators write equivalent schemas differently (`additionalProperties`, integer bounds, `anyOf` against type arrays), and no sound check for equivalence exists, so apps would refuse to start over harmless differences. Rejected: the contract is checked on every value, and BORG-400 and BORG-481 catch drift before a deploy.
- **Depending on Zod.** It would tie every app to one library and its major version. Rejected for Standard Schema.

**Serving**

- **A `@koopla/sdk/next` entry point.** It would return `app.fetch`. Rejected.
- **`connect()` starting its own HTTP server.** That is a second port next to the app's own server, and its URL still has to be configured. Rejected.
- **Reading the body `express.json()` parsed.** The signature covers the exact bytes, and parsed JSON can't give them back. Rejected.

**Connecting and publishing**

- **`connect()` retrying until the hub answers.** An `await app.connect()` before `server.listen()` would hang the app's start while the hub is down. Rejected: one attempt, and lazy retries.
- **A queue for events in the SDK.** Rejected (§6).
- **A heartbeat that keeps the process alive.** Rejected: the timer is `unref()`'d.

**Configuration**

- **Loading `.env.local` in the SDK.** That's a side effect of an import, and frameworks already do it. Rejected.
- **Requiring `KOOPLA_HUB`.** The quickstart never sets it. Rejected for the artboards' `http://localhost:7400`.
- **`transport.url` only in `koopla.json`.** One file can't name a laptop and a production host. Rejected for `KOOPLA_APP_URL`.

**Errors**

- **Returning results instead of throwing,** as `callsig.verify` does. That suits a pure check. `connect()` and `publish()` are operations apps `await`, where a typed rejection is the convention. Rejected.

## Consequences

- **Every app keeps `koopla.json` in git,** and it is the only contract. `koopla pair` and `connect()` publish the same document, so republishing is idempotent.
- **BORG-401 (`koopla pair`) applies `KOOPLA_APP_URL`** as §3 says.
- **A new URL on the same hub needs a new version,** because the digest covers `transport` (ADR-0005 §2). Preview deployments that share a hub with production need their own app id or hub. If that hurts, ADR-0005 can leave `transport` out of a version's identity. That would be a hub change, not an SDK one.
- **BORG-400 (`koopla init`) builds every schema in `koopla.json` from types,** including outputs from each handler's return type.
- **Apps need a Standard Schema library,** such as Zod.
- **The SDK supports Node 22 and later.** The Docs artboard says "Node 20+", and its sample leaves out the line that serves calls. Both are added to "Known issues in the canvas" in `design/README.md`; the docs page (P3) shows the mount line for each framework.
- **Replay protection is per process.**
- **`publish` needs the hub's event intake** from BORG-396 (ADR-0010 §2). BORG-398's build can do everything else first; its `publish` lands against that endpoint, so it merges after BORG-396.
- **Spec 0.1 doesn't change.**
- **ADR-0001's "Next ADRs" points here.** The build PR updates `sdk-js/AGENTS.md`: the public API, the Node versions and the Node 22 CI entry.

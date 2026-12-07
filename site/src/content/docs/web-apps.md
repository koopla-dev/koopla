---
title: Web apps
description: Add Koopla to a JavaScript or TypeScript web app with `@koopla/sdk`. Describe the app, declare its actions and events, serve the hub's calls and publish events.
---

`@koopla/sdk` runs on Node 22 or later, and the `koopla` CLI that this page runs needs Node 24 or later. The SDK serves calls with the Fetch API only, so it also runs on Bun, Deno and edge runtimes. The examples on this page come from the shop (Next.js) and the invoicer (Express) in the repo's `examples/` folder.

## Describe the app

In the app's folder, install the SDK and run `koopla init`:

```console title="npm"
$ npm install @koopla/sdk
$ npx koopla init
```

```console title="pnpm"
$ pnpm add @koopla/sdk
$ pnpm dlx koopla init
```

Init reads the app's code with the TypeScript compiler and writes `koopla.json`, the app's contract. It finds:

- Next.js (app router) route handlers in `app/**/route.ts`, and server actions
- Express routes on an app or a router
- Drizzle inserts, updates and deletes, as candidate events
- every `app.action` and `app.event` you have already declared with the SDK

It asks which actions other apps may call and which events the app publishes, then builds a JSON Schema for each from your types. A type it can't read becomes `{}` and a `W-SCHEMA-ANY` warning: type it in code, or set the schema in `koopla.json`. Init also adds a marked block to `AGENTS.md` that tells your coding tool to keep the manifest current, and adds `@koopla/sdk` when it is missing.

`transport.url` is where the hub sends calls. Init sets it to `http://localhost:<port>/api/koopla` for Next.js, or `http://localhost:<port>/koopla` for Express, with the port from the `dev` script or `listen()`. In production, set `KOOPLA_APP_URL` instead of editing it ([Configuration](#configuration)).

Run init again whenever the code changes. It shows a plan of what changes in `koopla.json` and asks before it writes. It never changes `version`: bump it yourself when the contract changes, by a major version for a breaking change ([Contracts](/docs/contracts/)). [`koopla init`](/docs/cli/init/) lists its flags, such as `--dry-run`. For another framework, write `koopla.json` by hand ([Manifest](/docs/manifest/)).

## Declare actions and events

`koopla({ name })` makes the app object. `name` is the app id, `koopla.json`'s `app`. Each action and event takes a [Standard Schema](https://standardschema.dev), such as a Zod, Valibot or ArkType schema. It types the handler's input and the event's payload, and parses each value at run time.

```ts title="invoicer/src/koopla.ts" file="examples/invoicer/src/koopla.ts"
// The invoicer joins the hub here: it serves one action, create_invoice.
import { koopla } from "@koopla/sdk";
import { CreateInvoiceInput, Invoices, type Invoice } from "./invoices.ts";

export const invoices = new Invoices();

export const app = koopla({ name: "invoicer" });

// actions other apps can call
app.action("create_invoice", CreateInvoiceInput, (input, call): Invoice =>
  invoices.create(input, call.id),
);
```

```ts title="shop/src/koopla.ts" file="examples/shop/src/koopla.ts"
// The shop joins the hub here: it publishes one event, order.paid.
import { koopla } from "@koopla/sdk";
import { OrderPaid } from "./schemas";

export const app = koopla({ name: "shop" });

// events this app publishes
export const orderPaid = app.event("order.paid", OrderPaid);
```

- **`koopla.json` is the contract, and code follows it.** The SDK never builds a manifest from code. When it connects, the names declared in code must equal the actions and events in `koopla.json`, or `connect()` fails with a `ManifestMismatchError` that lists each difference.
- **Every value is checked twice:** against `koopla.json` and against the code's schema. An input that fails either is answered with JSON-RPC `-32602`, and the handler doesn't run. An event payload that fails either is never sent.
- **Declare everything before the app connects.** Declaring later, or twice, throws a `DeclarationError`.

## Serve calls

A handler gets the parsed input and a `call`. It returns the result, or a promise of it, which is sent as JSON and checked against the action's `output` schema.

- `call.id` is the same on every attempt of one call, so use it as the idempotency key. The invoicer does: a retried `create_invoice` returns the invoice it already made.
- `call.attempt` is 1 on the first try. `call.rule` and `call.event` say which rule and event made the call. `call.signal` aborts when the hub hangs up.
- To answer with an error of your own, throw an `ActionError`: `throw new ActionError(4090, "Order already refunded", { orderId })`. Its code is one of the five JSON-RPC codes in [spec §7](/spec/0.1/#7-transport), or any integer outside -32768 to -32000. Any other thrown error answers `-32603`, without its message, and the SDK logs it.

The hub sends each call as a signed `POST`. `app.fetch` checks the signature, the body and the input, runs the handler and answers. Mount it at the path of `transport.url`:

```ts title="app/api/koopla/route.ts" file="examples/shop/app/api/koopla/route.ts"
// The hub's calls to the shop. The shop serves no actions yet, but its
// koopla.json names this address, so the hub can reach it once it does.
import { app } from "../../../src/koopla";

export const POST = app.fetch;
```

```ts title="src/server.ts"
import { expressHandler } from "@koopla/sdk/express";

// Before any body parser: the SDK checks the hub's signature on the raw body.
server.post("/koopla", expressHandler(app));
```

- **Next.js** needs no adapter: a route handler is a Fetch handler. On the Edge runtime, pass the manifest as an option, because the SDK can't read files there.
- **Express** uses `expressHandler` from `@koopla/sdk/express`. Mount it before `express.json()`: the signature covers the exact bytes of the body. If a body parser read it first, the handler fails with a `BodyConsumedError`.
- **Hono, Bun, Deno** and other Fetch-based servers pass requests to `app.fetch`. `expressHandler` also works with Node's `http.createServer`.

Calls over HTTP are signed with the hub's Ed25519 keys ([Security](/docs/security/#signed-calls)). The SDK fetches the keys when it connects and refuses a call that fails the check with `401`.

## Publish events

Publish through the handle `app.event` returned, which types the payload, or by name:

```ts
const receipt = await orderPaid.publish(payload); // typed
await app.publish("order.paid", payload); // checked at run time
```

`receipt` holds the event's `id` and `receivedAt`. The hub has then stored the event and the calls its rules make. It doesn't wait for the calls.

The SDK makes one attempt and keeps no queue. When the hub can't be reached, `publish` rejects with a `HubUnreachableError`, and your app decides what to do: the shop leaves the order unpaid and says why. Once the hub has accepted an event, delivering it is the hub's job, with retries.

## Connect

`app.connect()` checks `koopla.json` against the spec and the declarations, publishes it to the hub, fetches the hub's call keys, and starts a heartbeat every 30 seconds. The hub shows the app online while heartbeats arrive.

- **It makes one attempt.** On failure it rejects with a typed error, and the next `connect()`, call or `publish` tries again. So an app can start while its hub is down: `app.connect().catch(log)`.
- **Calls and `publish` connect on their own** when the app isn't connected yet.
- **Next.js:** connect in `instrumentation.ts`, not at the top level of a module, which would run during `next build`:

```ts title="instrumentation.ts" file="examples/shop/instrumentation.ts"
// Runs once when the server starts: publishes koopla.json, so the dashboard
// shows the shop online before the first order is paid.
export async function register(): Promise<void> {
  if (process.env["NEXT_RUNTIME"] !== "nodejs") {
    return;
  }
  const { app } = await import("./src/koopla");
  try {
    await app.connect(); // uses KOOPLA_TOKEN
    console.log("shop connected to the hub");
  } catch (error) {
    // Paying an order connects again, and says what's wrong on the page.
    console.error(`shop isn't connected: ${String(error)}`);
  }
}
```

- **Express:** call `await app.connect()` after `server.listen()`, as the invoicer does.

## Configuration

Each setting is an option of `koopla()`, then an environment variable, then a default. The environment is read once, when `koopla()` runs.

| Setting    | Option     | Environment      | Default                         |
| ---------- | ---------- | ---------------- | ------------------------------- |
| App id     | `name`     | none             | required                        |
| Manifest   | `manifest` | none             | `koopla.json` in the cwd        |
| Hub        | `hub`      | `KOOPLA_HUB`     | `http://localhost:7400`         |
| Token      | `token`    | `KOOPLA_TOKEN`   | none: required to connect       |
| Public URL | `url`      | `KOOPLA_APP_URL` | `koopla.json`'s `transport.url` |
| Logger     | `logger`   | none             | `console`                       |

`KOOPLA_APP_URL` is where the hub calls the app, which differs between a laptop and production. When it is set, the SDK publishes `koopla.json` with `transport.url` replaced and nothing else changed. Set it where you run `koopla pair` too, in the environment or in `.env.local`, so both publish the same document. Otherwise the hub refuses the second one as a `version_conflict`.

The hub calls `https://` addresses anywhere, and `http://` addresses only on `localhost` unless it runs with `--allow-http-apps` ([Self-hosting](/docs/self-hosting/)).

## Tokens and .env.local

[`koopla pair`](/docs/cli/pair/) saves the app's token in `.env.local`, beside `koopla.json`, as `KOOPLA_TOKEN`. It adds `KOOPLA_HUB` when the hub isn't `http://localhost:7400`.

- It creates the file readable by you only, and adds it to `.gitignore`. If git already tracks `.env.local`, it stops with [`E-ENV-FILE-TRACKED`](/docs/errors/env-file-tracked/) and spends nothing.
- **The SDK never reads `.env` files.** Next.js loads `.env.local` itself. A plain Node app runs with `node --env-file=.env.local`, as the invoicer's `dev` script does with `--env-file-if-exists`.
- **The environment wins over the file,** in Next.js and in Node. If your shell already sets `KOOPLA_TOKEN`, the app won't use what `pair` wrote, and `pair` warns with [`W-ENV-SHADOWED`](/docs/errors/env-shadowed/).
- **In production,** set `KOOPLA_TOKEN`, `KOOPLA_HUB` and `KOOPLA_APP_URL` in your host's environment or secrets.
- A token works until the operator revokes it in **Settings › Pairing and tokens**. Pairing again makes a new token and leaves the old one valid until it is revoked.

## Errors

Every error the SDK throws is a `KooplaError` with a `code`. Branch with `instanceof` or on `error.code`. Messages are for people.

| Class                   | `code`                | When                                                                                |
| ----------------------- | --------------------- | ----------------------------------------------------------------------------------- |
| `ConfigError`           | `config_invalid`      | No token, a hub or app URL that isn't absolute, or no readable `koopla.json`        |
| `DeclarationError`      | `declaration_invalid` | A duplicate name, a declaration after connecting, or publishing an undeclared event |
| `ManifestInvalidError`  | `manifest_invalid`    | `koopla.json` fails the spec's checks, here or at the hub                           |
| `ManifestMismatchError` | `manifest_mismatch`   | `name` or the declared names differ from `koopla.json`                              |
| `VersionConflictError`  | `version_conflict`    | The hub has this version with a different document. Bump `version`                  |
| `UnauthenticatedError`  | `unauthenticated`     | The hub refused the token. Run `koopla pair` again                                  |
| `ForbiddenError`        | `forbidden`           | The token lacks a scope                                                             |
| `HubUnreachableError`   | `hub_unreachable`     | No connection, a timeout after 10 seconds, or a `5xx`                               |
| `HubError`              | `hub_error`           | Any other problem from the hub                                                      |
| `PayloadInvalidError`   | `payload_invalid`     | An event payload fails the code's schema or the contract. Nothing is sent           |
| `BodyConsumedError`     | `body_consumed`       | A body parser read the request before `expressHandler`                              |

The hub's own problem codes each have a page under [Errors](/docs/errors/).

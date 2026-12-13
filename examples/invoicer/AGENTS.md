# examples/invoicer: guide for coding agents

`@koopla-examples/invoicer`: an Express 5 server that creates invoices when another app calls its `create_invoice` action through Koopla. It is half of the quickstart in [`../README.md`](../README.md) and of the end-to-end test in [`e2e/`](../../e2e/AGENTS.md) ([ADR-0018](../../docs/adr/0018-example-apps-and-the-end-to-end-test.md)). MIT, so it can be copied out of the repo.

## Commands

Run from this folder. `make build` (or `make build-sdk` and `pnpm exec tsc -b cli`) from the repo root comes first, because the app imports `@koopla/sdk` from its `dist/` and `pnpm koopla` runs `cli/dist`.

```sh
pnpm dev                                 # the quickstart: http://localhost:3001, restarts on change
pnpm start                               # what the end-to-end test runs; PORT sets the port
pnpm test                                # Vitest on the invoices
pnpm koopla init --dry-run --yes         # must show no change: koopla.json matches the code
```

Node 24 runs `src/` as it is, with no build step. So `src/` uses only TypeScript that Node can strip (`erasableSyntaxOnly`), and imports name their `.ts` files.

## Layout

| File              | Job                                                                           |
| ----------------- | ----------------------------------------------------------------------------- |
| `koopla.json`     | The contract, written by `koopla init` and committed                          |
| `src/invoices.ts` | `create_invoice`'s input schema and the invoices, in memory, keyed by call id |
| `src/koopla.ts`   | The app and its `create_invoice` action                                       |
| `src/server.ts`   | `POST /koopla` for the hub's calls, `GET /invoices`, and connecting on start  |

## Contracts the end-to-end test relies on

Change one of these and update `e2e/test/quickstart.test.ts` in the same PR (ADR-0018 §3):

- `create_invoice` takes `{ billTo, amount, currency }` and returns `{ id, status, billTo, amount, currency }`. It is `idempotent`: a retried call id returns the first invoice.
- `GET /invoices` answers `200` with `{ "invoices": [...] }`, newest first, once the server is ready.
- `e2e/test/dev.test.ts` and `e2e/scripts/dev-load.ts` run a copy of `.gitignore`, `src`, `package.json`, `tsconfig.json` and `koopla.json` with `pnpm start`, on this folder's `node_modules`, with `KOOPLA_*` only in its `.env.local`. They wait for the line `invoicer connected to the hub` (or `invoicer isn't connected: …`) that `src/server.ts` prints.
- `e2e/test/auto-pause.test.ts` builds the invoicer's 2.0.0 from a copy of this folder: it deletes the line `  currency: z.string().regex(/^[A-Z]{3}$/),` from `src/invoices.ts`, and `currency` from `koopla.json`'s `create_invoice` input and `Invoice` schema. It runs `src/server.ts` with Node on this folder's `node_modules`.
- `e2e/readme/capture.ts`, which records the README's demo, deletes the same `currency` line from a copy of `src/invoices.ts` in git, then runs `koopla init` and `koopla test` there. Its `git diff` is in the demo.
- Step 11 of `e2e/test/quickstart.test.ts` copies `src/`, `package.json`, `tsconfig.json` and `koopla.json`, adds a field under the line `export interface Invoice {` in `src/invoices.ts`, and expects `koopla test` to report the schema `Invoice` as behind the code until `koopla init` runs ([ADR-0021 §11.8](../../docs/adr/0021-koopla-test-the-check-endpoint-ci-tokens-and-output.md#118-build-order-and-tests)). The committed `koopla.json` must stay what `koopla init` writes from the code.

## Boundaries

- It uses Koopla as an outside app would: `@koopla/sdk` and the `koopla` CLI only. It never imports AGPL code (`hub/`, `dashboard/`).
- `koopla.json` is the contract. After changing the action's types, run `pnpm koopla init` and bump `version` when the contract changes.

## Designs

None: it has no UI. `GET /invoices` answers JSON.

<!-- koopla:begin -->

## Koopla

This app works with other apps through a [Koopla](https://koopla.dev/docs) hub. `koopla.json` is its contract: other apps rely on every action and event in it, so keep it true. `npx koopla init` writes this section; edit outside the markers.

### Serve the contract with `@koopla/sdk`

Declare every action and event in `koopla.json` in code, with the same name. The app can't connect while the two disagree.

    // lib/koopla.ts
    import { koopla } from "@koopla/sdk";

    export const app = koopla({ name: "<the app in koopla.json>" });
    app.action("refund_order", RefundInput, async (input, call) => { … });
    export const orderPaid = app.event("order.paid", OrderPaid);

- Give each one a schema (Zod, Valibot, ArkType or any Standard Schema) that matches its TypeScript types.
- Publish an event after the change it reports is saved: `await orderPaid.publish(payload)`, or `await app.publish("order.paid", payload)`.
- Hub calls arrive through `server.post("/koopla", expressHandler(app))`, from `@koopla/sdk/express`, mounted before `express.json()`. Call `await app.connect()` at startup. (Express)

### When you change the code

- After adding an endpoint or changing the types a handler takes or returns, declare it with the SDK, then run `npx koopla init --yes`. It updates `koopla.json` and keeps what was edited there by hand.
- Fix a `W-SCHEMA-ANY` warning by giving the value a real type in code, or by setting its schema in `koopla.json`.
- Bump `version` in `koopla.json` whenever the contract changes. Removing or renaming an action, event or field, or making an input stricter, breaks other apps: bump the major version.

<!-- koopla:end -->

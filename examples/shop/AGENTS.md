# examples/shop: guide for coding agents

`@koopla-examples/shop`: a Next.js shop that publishes `order.paid` through Koopla when one of its test orders is paid. It is half of the quickstart in [`../README.md`](../README.md) and of the end-to-end test in [`e2e/`](../../e2e/AGENTS.md) ([ADR-0018](../../docs/adr/0018-example-apps-and-the-end-to-end-test.md)). MIT, so it can be copied out of the repo.

## Commands

Run from this folder. `make build` (or `make build-sdk` and `pnpm exec tsc -b cli`) from the repo root comes first, because the app imports `@koopla/sdk` from its `dist/` and `pnpm koopla` runs `cli/dist`.

```sh
pnpm dev                                 # the quickstart: http://localhost:3000
pnpm build && pnpm start                 # what the end-to-end test runs; PORT sets the port
pnpm test                                # Vitest on the orders and the payload
pnpm koopla init --dry-run --yes         # must show no change: koopla.json matches the code
```

## Layout

| File                           | Job                                                                      |
| ------------------------------ | ------------------------------------------------------------------------ |
| `koopla.json`                  | The contract, written by `koopla init` and committed                     |
| `src/koopla.ts`                | The app and its `order.paid` event                                       |
| `src/schemas.ts`               | The event's Zod schema                                                   |
| `src/orders.ts`                | The test orders, in memory, and the `order.paid` payload of one          |
| `app/page.tsx`                 | The orders, each with a Pay button that is a plain form, and the outcome |
| `app/orders/[id]/pay/route.ts` | `POST`: publishes `order.paid`, then answers `303` back to `/`           |
| `app/api/koopla/route.ts`      | `export const POST = app.fetch`, the address in `koopla.json`            |
| `instrumentation.ts`           | Connects when the server starts, so the dashboard shows the shop online  |
| `app/styles.css`               | Every style, from the custom properties at its top                       |

## Contracts the end-to-end test relies on

Change one of these and update `e2e/test/quickstart.test.ts` in the same PR (ADR-0018 §3):

- The first order's id is `FIRST_ORDER` (`ord_1001`), and it starts unpaid. So does `ord_1002`, which the replay step pays.
- `POST /orders/{id}/pay` answers `303` with `Location: /?paid=<order>&event=<evt id>` when the hub took the event, and `/?failed=<order>&reason=<KooplaErrorCode>` when it didn't. An unknown order is `404`. A paid order, or one whose Pay is still publishing (a double-click), publishes nothing and goes back to `/`, so each order sends one event.
- `GET /` answers `200` once the server is ready.
- The payload holds `customer.email`, `total` and `currency`, which `../rules/invoice-on-order.yaml` maps.
- `e2e/test/dev.test.ts` and `e2e/scripts/dev-load.ts` run a copy of `.gitignore`, `.next`, `app`, `src`, `instrumentation.ts`, `next.config.ts`, `package.json`, `tsconfig.json` and `koopla.json` with `pnpm start`, on this folder's `node_modules`, with `KOOPLA_*` only in its `.env.local`. They wait for the line `shop connected to the hub` (or `shop isn't connected: …`) that `instrumentation.ts` prints.

## Boundaries

- It uses Koopla as an outside app would: `@koopla/sdk` and the `koopla` CLI only. It never imports AGPL code (`hub/`, `dashboard/`) and doesn't use `@koopla/design`, which an app outside the repo can't install.
- `koopla.json` is the contract. After changing the event's type, run `pnpm koopla init` and bump `version` when the contract changes.
- Its styles are the custom properties at the top of `app/styles.css`. No other colour, size or spacing values.

## Designs

None on the canvas: the shop stands in for someone else's app. The Designer reviews it from screenshots in its PR.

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
- Hub calls arrive in `app/api/koopla/route.ts`, which holds one line: `export const POST = app.fetch;` (Next.js)

### When you change the code

- After adding an endpoint or changing the types a handler takes or returns, declare it with the SDK, then run `npx koopla init --yes`. It updates `koopla.json` and keeps what was edited there by hand.
- Fix a `W-SCHEMA-ANY` warning by giving the value a real type in code, or by setting its schema in `koopla.json`.
- Bump `version` in `koopla.json` whenever the contract changes. Removing or renaming an action, event or field, or making an input stricter, breaks other apps: bump the major version.

<!-- koopla:end -->

<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

<!-- BEGIN:nextjs-agent-upgrade -->

## Next.js upgrade reminders

Upgrade reminders emitted by this project's installed Next.js CLI during `next dev` or `next build` are part of the `experimental.agentUpgrade` workflow. Follow these reminders' instructions while respecting user instructions declining upgrades.

<!-- END:nextjs-agent-upgrade -->

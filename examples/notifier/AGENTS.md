# examples/notifier: guide for coding agents

`@koopla-examples/notifier`: an Electron app that shows a desktop notification for each order paid in the shop. It is a `websocket` app: it opens its connection to the hub and takes calls on it, so it needs no URL of its own, and the hub holds its calls while it is closed ([ADR-0031 §9](../../docs/adr/0031-websocket-transport-sessions-offline-hold-and-sdk.md#9-the-electron-example-examplesnotifier)). The end-to-end test in [`e2e/`](../../e2e/AGENTS.md) runs it. MIT, so it can be copied out of the repo.

## Commands

Run from this folder. `make build` (or `make build-sdk` and `pnpm exec tsc -b cli`) from the repo root comes first, because the app imports `@koopla/sdk` from its `dist/` and `pnpm koopla` runs `cli/dist`.

```sh
pnpm koopla pair --code KPL-…            # writes KOOPLA_TOKEN and KOOPLA_HUB to .env.local
pnpm build                               # tsc into dist/: Electron runs dist/main.js
pnpm exec install-electron               # downloads Electron's binary now; otherwise the first start does
pnpm start                               # the window; closing it quits, and the hub holds the calls
pnpm test                                # Vitest on the notifications, without Electron
pnpm koopla init --dry-run --yes         # must show no change: koopla.json matches the code
```

Then apply the rule from the repo root, with the shop paired too: `pnpm koopla rules apply examples/notifier/rules`.

## Layout

| File                            | Job                                                                                                            |
| ------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| `koopla.json`                   | The contract: `notifier@1.0.0`, transport `websocket`, `show_notification`                                     |
| `rules/notify-on-order.yaml`    | `shop.order.paid` → `notifier.show_notification`. Here, not in `examples/rules/`, which the quickstart applies |
| `src/env.ts`                    | Loads `.env.local` before anything reads the environment; variables already set win                            |
| `src/koopla.ts`                 | The app and its action, the notifications de-duplicated by call id, and the outbox. Imports no Electron        |
| `src/main.ts`                   | Electron's main process: the window, the desktop notification, connecting, and quitting                        |
| `src/preload.cts`, `index.html` | The window: the connection's state and the notifications received. The page runs no script                     |
| `test/koopla.test.ts`           | The notifications and the outbox, on Node                                                                      |

- `src/main.ts` must not await at the top level: Electron emits `ready` only after the entry module has finished evaluating.
- The preload is CommonJS (`.cts`, its own `tsconfig.preload.json` with the DOM types), as a sandboxed preload must be. The window has `contextIsolation`, `sandbox` and no `nodeIntegration`; it never sees the token.

## Contracts the end-to-end test relies on

Change one of these and update `e2e/test/desktop.test.ts` and `e2e/src/notifier.ts` in the same PR:

- `show_notification` takes `{ title, body }` and returns `{ shown: true }`. It is `idempotent`: a call id that arrives again shows nothing more.
- With `NOTIFIER_OUTBOX` set, every call that arrives is appended to that file as one JSON line, `{ "id", "attempt", "input" }`, repeats included.
- `KOOPLA_HUB` and `KOOPLA_TOKEN` in the environment win over `.env.local`.
- SIGTERM quits it, closing its connection with `1000`, so the hub shows it offline at once.
- The rule maps `shop.order.paid` to the title `Order <id> paid` and the body `<email> paid <total> <currency>`.
- `pnpm build` writes `dist/main.js`, and `node_modules/electron/cli.js` runs this folder.

## Boundaries

- It uses Koopla as an outside app would: `@koopla/sdk` and the `koopla` CLI only. It never imports AGPL code (`hub/`, `dashboard/`), nor `@koopla/design`: the window's CSS is its own.
- `koopla.json` is the contract. After changing the action's types, run `pnpm koopla init` and bump `version` when the contract changes.

## Designs

None on the canvas. The Designer reviews the window from a screenshot, as for the shop's page.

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
- Pass `app.fetch` to your server as the handler for POST requests at `transport.url`'s path.

### When you change the code

- After adding an endpoint or changing the types a handler takes or returns, declare it with the SDK, then run `npx koopla init --yes`. It updates `koopla.json` and keeps what was edited there by hand.
- Fix a `W-SCHEMA-ANY` warning by giving the value a real type in code, or by setting its schema in `koopla.json`.
- Bump `version` in `koopla.json` whenever the contract changes. Removing or renaming an action, event or field, or making an input stricter, breaks other apps: bump the major version.

<!-- koopla:end -->

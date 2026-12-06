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

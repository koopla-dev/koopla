# examples/billing-adapter: guide for coding agents

`@koopla-examples/billing-adapter`: the folder [`koopla-openapi`](../../adapters/openapi/AGENTS.md) runs in to bring [`../billing-api/`](../billing-api/AGENTS.md) into a hub as the app `billing`. It is the adapter's folder as [ADR-0037 §3](../../docs/adr/0037-adapters-openapi-first-an-sdk-app-per-upstream.md#3-the-adapters-folder) lays it out, and `e2e/test/adapter-openapi.test.ts` runs it. MIT, so it can be copied out of the repo.

## Commands

Run from the repo root. `pnpm exec tsc -b adapters/openapi` (or `make e2e`) comes first, because `koopla-openapi` runs from the adapter's `dist/`.

```sh
pnpm --filter @koopla-examples/billing-adapter test   # koopla.json is valid and matches the config
```

To use it, with the billing API running on port 8000 (see its `AGENTS.md`), from this folder:

```sh
pnpm generate                  # koopla-openapi generate: rewrites koopla.json from the live document
pnpm koopla pair               # saves KOOPLA_TOKEN to .env.local
pnpm koopla rules apply rules
echo BILLING_API_KEY=secret >> .env.local
pnpm start                     # koopla-openapi run
```

## Layout

| File                            | Job                                                                                                        |
| ------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| `koopla-openapi.json`           | The config, written by a person: the document's URL, the key header and the two operations it exposes      |
| `koopla.json`                   | The contract, written by `koopla-openapi generate` and committed                                           |
| `rules/invoice-in-billing.yaml` | `shop.order.paid` → `billing.create_invoice`, building the request's `body`. Kept here, not in `../rules/` |
| `test/contract.test.ts`         | The folder holds together, without a hub or the API                                                        |

## Contracts the end-to-end test relies on

Change one of these and update `e2e/test/adapter-openapi.test.ts` in the same PR:

- The app is `billing` at version `0.1.0`, with the actions `create_invoice` and `get_invoice`, and the key header `X-Api-Key` from `BILLING_API_KEY`.
- The test copies `koopla-openapi.json` with `openapi` pointed at its own billing API's port, and `koopla.json` and `rules/`, and runs `generate --check` there: the committed `koopla.json` must equal what the live FastAPI document gives. The URL in the committed config is only the address a person runs the API on.
- The rule's id is `invoice-in-billing`.

## Boundaries

- It uses Koopla as an outside app would: the `koopla` CLI and `@koopla/adapter-openapi`'s bin. It never imports AGPL code.
- `koopla.json` is generated: change the config or the API, and run `generate`. Bump `version` when the contract changes, as `koopla test` advises.

## Designs

None: it has no UI.

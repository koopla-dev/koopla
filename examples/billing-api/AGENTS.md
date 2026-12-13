# examples/billing-api: guide for coding agents

`koopla-examples-billing-api`: a FastAPI billing API with **no Koopla code**, the app [`koopla-openapi`](../../adapters/openapi/AGENTS.md) brings into a hub in `e2e/test/adapter-openapi.test.ts` ([ADR-0037 §9](../../docs/adr/0037-adapters-openapi-first-an-sdk-app-per-upstream.md#9-tests-and-the-end-to-end-target)). It stands for an app whose code can't change. MIT, so it can be copied out of the repo.

## Commands

It is a member of the root's uv workspace, so `make install` installs it into the root's `.venv`. Run from the repo root:

```sh
uv run pytest examples/billing-api/tests            # the routes, and the OpenAPI document
uv run ruff check examples/billing-api && uv run mypy examples/billing-api
```

To run it, from this folder:

```sh
BILLING_API_KEY=secret ../../.venv/bin/python -m uvicorn billing_api.main:api --port 8000
```

Without `BILLING_API_KEY` it takes any request. With it, every route but `/openapi.json` and the docs wants it in `X-Api-Key`.

## Layout

| File                      | Job                                                                                          |
| ------------------------- | -------------------------------------------------------------------------------------------- |
| `billing_api/invoices.py` | The invoice models and the invoices, in memory. Posting the same thing twice makes two       |
| `billing_api/main.py`     | The routes, the key check and `GET /received`, which lists what `/invoices` took, for a test |

## Contracts the end-to-end test relies on

Change one of these and update `e2e/test/adapter-openapi.test.ts` and `../billing-adapter/` in the same PR:

- `POST /invoices` takes `{ billTo, amount, currency }`, answers `201` with `{ id, status, billTo, amount, currency }`, and is not idempotent.
- `GET /invoices/{invoice_id}` answers `200` with the same, or `404`. `GET /invoices` answers `{ "invoices": [...] }`, newest first.
- `GET /received` (not in the OpenAPI document) answers the requests `/invoices` took, oldest first, as `{ method, path, apiKey, body }`.
- FastAPI's own `/openapi.json` is the document the adapter reads. `../billing-adapter/koopla.json` must equal what `koopla-openapi generate` writes from it: after changing a route or a model, run `generate` there.

## Boundaries

- It imports nothing from Koopla, and import-linter enforces it (the contract "The billing API imports no Koopla code"). Don't add the SDK, a manifest or a `/koopla` route: the point is an app that has none.
- It never imports AGPL code.

## Designs

None: it has no UI.

# examples/invoicer-py: guide for coding agents

`koopla-examples-invoicer`: the invoicer of [`../invoicer/`](../invoicer/AGENTS.md) again, in Python: a FastAPI app that creates invoices when another app calls its `create_invoice` action through Koopla. It uses the Python SDK in [`sdk-py/`](../../sdk-py/AGENTS.md), and `e2e/test/python.test.ts` runs it with the shop end to end ([ADR-0033 §13](../../docs/adr/0033-python-sdk-api-schemas-transports-packaging-and-init.md)). It has the same app id, contract and version as the Express invoicer, so the quickstart's rule reaches either. MIT, so it can be copied out of the repo.

## Commands

It is a member of the root's uv workspace, so `make install` installs it, with `koopla` from `sdk-py/`, into the root's `.venv`. Run from the repo root:

```sh
uv run pytest examples/invoicer-py/tests            # the invoices, the action, and koopla.json against the code
uv run ruff check examples/invoicer-py && uv run mypy examples/invoicer-py
```

To run it, from this folder, with `KOOPLA_HUB` and `KOOPLA_TOKEN` (or `.env.local`, which `koopla pair` writes) set:

```sh
../../.venv/bin/python -m uvicorn invoicer.main:api --port 8000
```

## Layout

| File                   | Job                                                                                           |
| ---------------------- | --------------------------------------------------------------------------------------------- |
| `koopla.json`          | The contract, committed. The same as `../invoicer/koopla.json` but for the transport's URL    |
| `invoicer/invoices.py` | `create_invoice`'s input and output models and the invoices, in memory, keyed by call id      |
| `invoicer/actions.py`  | The app and its `create_invoice` action                                                       |
| `invoicer/main.py`     | The FastAPI app: `POST /koopla` for the hub's calls, `GET /invoices`, and connecting on start |

## Contracts the end-to-end test relies on

Change one of these and update `e2e/test/python.test.ts` in the same PR (ADR-0018 §3):

- The app is `invoicer@1.2.0`. `create_invoice` takes `{ billTo, amount, currency }` and returns `{ id, status, billTo, amount, currency }`. It is `idempotent`: a retried call id returns the first invoice.
- `GET /invoices` answers `200` with `{ "invoices": [...] }`, newest first, once the server is ready.
- `uvicorn invoicer.main:api`, run from this folder with the root's `.venv/bin/python`, serves it. `KOOPLA_APP_URL` sets where the hub calls it.

## Boundaries

- It uses Koopla as an outside app would: the public `koopla` package only, which import-linter checks. It never imports AGPL code (`hub/`, `dashboard/`).
- `koopla.json` is the contract, and the tests check that it matches the declarations. Bump `version` when the contract changes.

## Designs

None: it has no UI. `GET /invoices` answers JSON.

<!-- koopla:begin -->

## Koopla

This app works with other apps through a [Koopla](https://koopla.dev/docs) hub. `koopla.json` is its contract: other apps rely on every action and event in it, so keep it true. `npx koopla init` writes this section; edit outside the markers.

### Serve the contract with `koopla`

Declare every action and event in `koopla.json` in code, with the same name. The app can't connect while the two disagree.

    # app/koopla.py
    from koopla import Call, Koopla

    app = Koopla(name="<the app in koopla.json>")

    @app.action("refund_order")
    def refund_order(input: RefundInput, call: Call) -> Refund: …

    order_paid = app.event("order.paid", OrderPaid)

- Type each input, output and payload with a Pydantic model, a dataclass or a `TypedDict`. `koopla init` builds the schemas in `koopla.json` from these types.
- Publish an event after the change it reports is saved: `order_paid.publish(payload)`, or `await order_paid.apublish(payload)` in async code.
- Hub calls arrive through `api.include_router(router(app))`, from `koopla.fastapi`. Call `app.connect()` in the app's lifespan and `app.close()` when it ends.
- The SDK reads `KOOPLA_HUB` and `KOOPLA_TOKEN` from the environment, never from `.env` files: load `.env.local` when you start the app.

### When you change the code

- After adding an endpoint or changing the types a handler takes or returns, declare it with the SDK, then run `npx koopla init --yes`. It imports the app to read its types, so run it with the app's virtual environment active. It updates `koopla.json` and keeps what was edited there by hand.
- Fix a `W-SCHEMA-ANY` warning by giving the value a real type in code, or by setting its schema in `koopla.json`.
- Bump `version` in `koopla.json` whenever the contract changes. Removing or renaming an action, event or field, or making an input stricter, breaks other apps: bump the major version.

<!-- koopla:end -->

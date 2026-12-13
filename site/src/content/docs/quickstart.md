---
title: Quickstart
description: "Wire two apps together: run a hub, add the SDK to both apps, pair them and write one rule. No AI runs anywhere in this setup."
---

:::note[Before you start]
Docker or the `koopla-hub` binary for the hub. Node 24 or later to run the `koopla` CLI, in Python apps too. In your apps, Node 22 or later for `@koopla/sdk`, or Python 3.11 or later for `koopla`.
:::

The apps on this page are the examples in the repo: a Next.js shop that publishes `order.paid`, and an invoicer whose `create_invoice` action bills the customer, in Express or in FastAPI. Neither knows about the other. One rule connects them.

::::steps

## Run the hub

The hub is a single binary. It keeps apps, rules and events in one SQLite file, so in Docker keep that file on a volume.

```console title="Docker"
$ docker run -d --name koopla-hub \
    -p 127.0.0.1:7400:7400 \
    -v koopla-data:/data \
    ghcr.io/koopla-dev/hub:0.1
$ docker logs koopla-hub
```

```console title="Binary"
$ curl -fsSL https://koopla.dev/install.sh | sh
$ koopla-hub
```

At its first start the hub prints an operator token. Keep it: it is shown only once, and it can change everything on the hub. Then open `http://localhost:7400` and sign in to the dashboard with it.

The hub calls your apps at the address in their `koopla.json`, here `localhost`. A hub in Docker can't reach `localhost` on your machine without more setup, which [Self-hosting](/docs/self-hosting/#calling-apps-on-the-docker-host) describes. The binary needs none.

## Add the SDK

In each app's folder, run `koopla init`. It reads your routes, writes `koopla.json` and adds an `AGENTS.md` so your coding tool keeps the manifest current. It reads Next.js (app router), Express, FastAPI and Flask apps.

```console title="npm"
$ npm install @koopla/sdk
$ npx koopla init
```

```console title="pnpm"
$ pnpm add @koopla/sdk
$ pnpm dlx koopla init
```

```console title="pip"
$ pip install koopla
$ npx koopla init
```

```console title="uv"
$ uv add koopla
$ npx koopla init
```

In a Python app, run init with the app's virtual environment active. It imports the app to read its routes and type hints, as uvicorn does, so the app's packages need to be installed. With pip, also add `koopla` to `requirements.txt`: pip doesn't record it.

Then declare what the app can do. Each action and event gets a schema, which becomes the app's contract. The shop publishes an event:

```ts title="shop/src/koopla.ts" file="examples/shop/src/koopla.ts"
// The shop joins the hub here: it publishes one event, order.paid.
import { koopla } from "@koopla/sdk";
import { OrderPaid } from "./schemas";

export const app = koopla({ name: "shop" });

// events this app publishes
export const orderPaid = app.event("order.paid", OrderPaid);
```

The invoicer serves an action. The repo has it twice, with one contract: in TypeScript for Express, and in Python for FastAPI, where init builds the schema from the type hints:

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

```py title="invoicer/actions.py" file="examples/invoicer-py/invoicer/actions.py"
"""The invoicer joins the hub here: it serves one action, create_invoice."""

from koopla import Call, Koopla

from .invoices import CreateInvoiceInput, Invoice, invoices

app = Koopla(name="invoicer")


# actions other apps can call
@app.action("create_invoice")
def create_invoice(input: CreateInvoiceInput, call: Call) -> Invoice:
    """Create an invoice, or return the one this call already created."""
    return invoices.create(input, call.id)
```

The hub sends calls to the path in `koopla.json`'s `transport.url`, so one line serves them: a route file in Next.js, a handler mounted before `express.json()` in Express, a router in FastAPI and a blueprint in Flask:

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

```py title="invoicer/main.py"
from koopla.fastapi import router

api.include_router(router(app))  # POST /koopla
```

```py title="app.py"
from koopla.flask import blueprint

flask_app.register_blueprint(blueprint(app))  # POST /koopla
```

The shop publishes the event when an order is paid, with `await orderPaid.publish(payload)`. In Python it's `order_paid.publish(payload)`, or `await order_paid.apublish(payload)` in async code. [Web apps](/docs/web-apps/) covers connecting, publishing and errors.

## Pair the app

Create a pairing code in the dashboard under **Settings › Pairing and tokens**, then run this in the app's folder:

```console
$ npx koopla pair
  Pair shop with a hub

› Hub address (found one running on localhost:7400) http://localhost:7400
› Pairing code (Settings › Pairing in the dashboard) KPL-7Q4-M2X
✓ Code accepted · single use, now spent
✓ Published shop@2.4.1  0 actions · 1 event
✓ No rules use shop yet

✓ token saved to .env.local as KOOPLA_TOKEN · already in .gitignore

  ✓ shop is paired with koopla-hub
    scopes      actions:serve · contracts:publish · events:publish
    dashboard   http://localhost:7400/apps/shop

The SDK connects when your app starts, so restart it if it's running.
```

`koopla-hub` is the hub's name in Docker. The binary is named after your machine instead, and `--name` or `KOOPLA_HUB_NAME` sets another ([Self-hosting](/docs/self-hosting/#flags)).

Each code works once, so create a second one and pair the invoicer the same way.

:::tip
Pairing writes the app's token to `.env.local` and adds that file to `.gitignore`. Keep it out of git: the token lets anyone publish as your app.
:::

## Write a rule

Rules live in your repo. This one creates an invoice whenever the shop gets paid:

```yaml title="rules/invoice-on-order.yaml" file="examples/rules/invoice-on-order.yaml"
# When the shop takes a payment, the invoicer bills the customer (ADR-0018 §1).
rule: invoice-on-order
on: shop.order.paid
call: invoicer.create_invoice
map:
  billTo: $.customer.email
  amount: $.total
  currency: $.currency
retry:
  attempts: 5
```

Apply it with the operator token from step 1. The hub checks every mapped field against both apps' schemas before it accepts the rule.

```console
$ export KOOPLA_OPERATOR_TOKEN=kpl_op_…
$ npx koopla rules apply rules/
✓ Read 1 rule file from rules/
✓ Every mapping matches · 2 apps checked

  Plan for koopla-hub · main@4f2a91c

  + invoice-on-order    shop.order.paid → invoicer.create_invoice

  1 to add

› Apply to koopla-hub? (y/N) yes

✓ Applied in <0.1s · no events dropped
  ✓ invoice-on-order    live

Logged in the audit log as the operator · undo with npx koopla rules rollback
```

## Watch it run

Start both apps. The Python SDK doesn't read `.env.local`, so start the FastAPI invoicer with it loaded: `uvicorn invoicer.main:api --env-file .env.local`. Then pay for a test order in the shop. In the dashboard under **Events** you'll see it arrive and the invoice call go out:

::event{time="11:42:07" on="shop.order.paid" call="invoicer.create_invoice" status="ok" ms="18"}

If the shop says the order wasn't paid, it also says why: the hub isn't running, or the shop isn't paired yet. Fix that and pay again.

::::

## Next steps

:::cards

- [Manifest spec](/spec/) Every field an app can declare.
- [Desktop apps](/docs/desktop-apps/) Connect apps that dial out.
- [Contract tests](/docs/contracts/) Catch breaking changes in CI.

:::

---
title: Rule doesn't use this app
---

## Why it happens

A pin holds a rule to an earlier version of one app's contract, while the app still serves it. It only makes sense for an app the rule uses: the app whose event it waits for (`on`) or the app whose action it calls (`call`). `PUT /api/v1/rules/{rule}/pins/{app}` named another app, so the hub answered `422` with `pin_app_unused`, and the `rule` and `app`:

```json
{
  "type": "https://koopla.dev/docs/errors/pin-app-unused",
  "title": "The rule doesn't use this app",
  "status": 422,
  "detail": "invoice-on-order neither waits for an event of budget nor calls it, so it can't be pinned to it.",
  "code": "pin_app_unused",
  "app": "budget",
  "rule": "invoice-on-order"
}
```

Nothing was changed. The dashboard says "This rule doesn't use budget."

## What to try

Pin the rule to the app it uses. For `invoice-on-order`, with `on: shop.order.paid` and `call: invoicer.create_invoice`, that is `shop` or `invoicer`:

```console
$ curl -X PUT http://localhost:7400/api/v1/rules/invoice-on-order/pins/invoicer \
    -H "Authorization: Bearer $KOOPLA_OPERATOR_TOKEN" \
    -H "Content-Type: application/json" \
    -d '{"version": "1.1.0"}'
```

The app id is the part before the dot in `on` or `call`. See [contracts](/docs/contracts/).

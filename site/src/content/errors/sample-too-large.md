---
title: Event schema is too large to sample
---

## Why it happens

`POST /api/v1/rules/preview` can run a rule on a sample payload instead of a recorded event, with `"sample": "one"`, `"two"` or `"least"`. The hub builds the sample from the event's JSON Schema in the app's manifest. Building it would read more of the schema than the hub allows, so it answered `422` with `sample_too_large`. This keeps a preview fast on very large or deeply nested schemas.

Routing isn't affected: the rule still runs on real events.

The dashboard's Mapping tab says the schema is too large to sample and asks you to pick a recorded event.

## What to try

Preview on a recorded event of the rule's `on` instead. Send its id as `event` in place of `sample`:

```json
{
  "rule": {
    "rule": "invoice-on-order",
    "on": "shop.order.paid",
    "call": "invoicer.create_invoice",
    "map": { "billTo": "$.customer.email" }
  },
  "event": "evt_01M95W1M3YKGZ538QGFD6HHSN1"
}
```

If the app hasn't sent one yet, make it send one, for example by running the flow that publishes it, then pick it in the dashboard. Events are kept for 7 days.

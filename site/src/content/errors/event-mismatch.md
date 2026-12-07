---
title: Event doesn't fit the rule
---

## Why it happens

`POST /api/v1/rules/preview` runs a rule's mapping on a recorded event, given as `event` in the body. A rule runs on one event, its `on`, such as `shop.order.paid`. The event you picked is another one, so the preview would map a payload the rule never sees. The hub answers `422` with `event_mismatch` and the `rule`:

```json
{
  "type": "https://koopla.dev/docs/errors/event-mismatch",
  "title": "The event isn't the rule's",
  "status": 422,
  "detail": "evt_01M95Z7FRKFJFT2DPM84ZTC5SP is a shop.order.paid event, and a runs on shop.order.shipped. Pick one of its own events.",
  "code": "event_mismatch",
  "rule": "a"
}
```

In the dashboard this is rare: it happens when `on` changes in the editor while a preview of the old event is on its way, and the next preview replaces it.

## What to try

Pick an event of the rule's own `on`. `GET /api/v1/events?on=shop.order.paid&limit=10` lists the newest ones. When there are none, preview on a sample instead: send `"sample": "one"` in place of `event`, or `two` or `least`.

If you changed `on` on purpose, pick a new event after the change.

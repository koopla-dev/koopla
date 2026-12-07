---
title: Event not found
---

## Why it happens

The hub has no event with the id you asked for. Two requests send `404` with `event_not_found`:

- `GET /api/v1/events/{id}`, which reads one event with its payload and every attempt. The dashboard's Events page uses it when you open an event.
- `POST /api/v1/rules/preview` with an `event` id, which runs a rule's map on a recorded event. The Rules page uses it to preview a rule on a real event.

The hub keeps events for 7 days, so the event may have expired. The id may also be mistyped, or come from another hub.

## What to try

- Check the id: event ids look like `evt_01KC2D4F6H8J0K2M4N6P8Q0001`.
- Check that the request goes to the hub that received the event.
- For a rule preview, pick a newer event of the rule's `on` event on the Events page, or preview on a sample instead of a recorded event.

See [Rules](/docs/rules/).

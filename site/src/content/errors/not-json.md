---
title: The request body isn't JSON
---

## Why it happens

The endpoint takes one JSON document, and the body isn't one, or isn't of the shape the endpoint takes. The hub answers `400` with the code `not_json` and nothing changes. It reads the body before it checks the content, so a body cut short, a trailing comma, two documents in a row or a number where an object belongs all end here.

Endpoints that read a JSON body send it: publishing a manifest or an event, pairing, planning and applying rules, rule drafts and previews, replays, tokens and the audit webhook.

The CLI and the SDK always send JSON. A client of your own, a script or a `curl` command is the usual cause.

## What to try

- Check the body with a JSON parser, such as `jq . body.json`.
- With `curl`, send a file with `--data-binary @body.json`, so the body is sent byte for byte. `-d` drops newlines.
- Check the shape against the endpoint's request in `hub-api.schema.json` in the [spec](/spec/).
- Send `Content-Type: application/json`, or the hub answers [`unsupported_media_type`](/docs/errors/unsupported-media-type/) first.

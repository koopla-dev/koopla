---
title: The body isn't sent as JSON
---

## Why it happens

Every hub endpoint that takes a body reads JSON only. When the request's `Content-Type` is missing or isn't `application/json`, the hub answers `415` with the code `unsupported_media_type` before it reads the body, and nothing changes. A parameter such as `; charset=utf-8` is fine.

Common causes:

- `curl -d` sends `application/x-www-form-urlencoded` unless you set the header.
- A `fetch` call with a string body and no headers sends `text/plain`.
- A proxy in front of the hub rewrites or drops the header.

The CLI and the SDK always send the header.

## What to try

Set the header on the request:

```console
$ curl -X POST https://hub.example.com/api/v1/manifests \
    -H "Authorization: Bearer $KOOPLA_TOKEN" \
    -H "Content-Type: application/json" \
    --data-binary @koopla.json
```

If your client sets it and the hub still answers `415`, check what the proxy forwards.

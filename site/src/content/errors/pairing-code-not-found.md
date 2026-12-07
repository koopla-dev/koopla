---
title: No pairing code has that id
---

## Why it happens

`GET /api/v1/pairing-codes/{id}` reads one pairing code's state: active, used or expired. The hub has no code with that id, so it answers `404`.

The id is what `POST /api/v1/pairing-codes` returns, and what its `Location` header points at. It isn't the code people type, such as `KPL-7Q4-M2X`.

The hub deletes a code a day after it expires, so an old id stops working. It may also come from another hub.

## What to try

- Take the id from the response that created the code, or from its `Location` header.
- If the code is old, create a new one: in the dashboard under Settings › Pairing, or with `POST /api/v1/pairing-codes`.
- Check that the request goes to the hub that created the code.

Someone running `koopla pair` never sees this one. A code they type that the hub doesn't have is [pairing code invalid](/docs/errors/pairing-code-invalid/).

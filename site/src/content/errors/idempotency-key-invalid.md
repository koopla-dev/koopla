---
title: The Idempotency-Key is not valid
---

## Why it happens

An `Idempotency-Key` header is 1 to 128 visible ASCII characters, with no spaces. This one was empty, too long, or had other characters. The hub answers `400` with the code `idempotency_key_invalid`, and the event wasn't recorded.

## What to try

Send a key that fits, such as a UUID or your own event id, or send no header at all: the key is optional.

---
title: The Idempotency-Key was used for another event
---

## Why it happens

A publisher may send an `Idempotency-Key` header with an event, naming that one event. The hub records the event once: the same key with the same body again answers `202` with the first event's receipt, so a publish retried after a lost answer doesn't run the rules twice.

This publish sent a key the app had already used, with another body. The hub answers `409` with the code `idempotency_key_reused`, and the problem's `id` is the first event's. Nothing was recorded.

A linked local hub sends its own event id as the key, so this means two different events came with one id: a bug, not a retry.

## What to try

Send a new key for each new event: a random UUID, or the id your app gives the event. Reuse a key only to retry the same publish.

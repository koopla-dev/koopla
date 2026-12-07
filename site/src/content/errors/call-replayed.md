---
title: This call already ran
---

## Why it happens

Each call the hub sends has an id, and each attempt at it a number. The hub never sends the same id and attempt twice: a retry is a new attempt. An app on the SDK remembers the attempts it has run for 10 minutes, twice the signature's 5-minute tolerance. When the same id and attempt arrive again, it answers `409` with the code `call_replayed` and the detail `Attempt 2 of the call call_… has already run.` The action doesn't run a second time.

So a repeated attempt didn't come from the hub's retries. It comes from:

- a proxy, load balancer or platform that retried a request after the app answered slowly
- someone sending a captured request again

The hub records the `409` as `unreachable` and, when the rule's `retry` allows, sends a new attempt.

:::note
The memory is per process. Several instances of an app don't share it, so a repeated request that reaches another instance runs again.
:::

## What to try

- Turn off retries of `POST` requests in the proxy or platform in front of the app. The hub retries on its own.
- Make actions with side effects idempotent: pass `call.id` as the idempotency key to the service they call. Then a repeat that reaches another instance is harmless too. See [concepts](/docs/concepts/).

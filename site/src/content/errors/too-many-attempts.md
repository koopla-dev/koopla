---
title: Too many failed pairing codes
---

## Why it happens

The hub limits failed pairing codes so nobody can guess one. It allows 10 failures, and earns back one every 6 seconds. A code that is unknown, expired or used counts as a failure. A refused manifest or a version conflict doesn't. The limit is for the whole hub, not for one app or address, so someone else's failures count too.

Once the budget is spent, the hub refuses every code until it refills, without looking at it. `koopla pair` says how long to wait, such as `The hub is refusing codes for 42s`, and `--json` gives the seconds in `error.retry_after`.

An API client calling `POST /api/v1/pairings` gets `429` with the code `too_many_attempts` and a `Retry-After` header in whole seconds.

## What to try

Your code isn't spent. Wait the time the error names, then run the same command again:

```console
$ npx koopla pair --code KPL-7Q4-M2X
```

If you didn't cause the failures, someone else is sending wrong codes to the hub. Check who can reach it, and see [security](/docs/security/).

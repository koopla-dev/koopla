---
title: Replayed calls failed again
---

## Why it happens

`koopla replay` sent the calls again and waited for them, and some failed again. Usually the cause isn't fixed yet: the app still returns an error, its output still breaks its contract, or it still times out.

The error lists up to 10 of the calls that failed again, newest first, each with its action, its event and why it failed, then `… and N more`. Calls that were delivered stay delivered. Each failed call is kept, with every attempt, and the exit code is 1. With `--json`, `failures` lists them, each with `reason`, `outcome` and `message`.

## What to try

1. Open the error's "see why" link. It goes to the event, or to the Events page filtered to the failed calls, where each attempt shows what the app answered.
2. Fix the cause. If the app was wrong, deploy the fix. If the rule's map was wrong, fix the rule, apply it with [`koopla rules apply`](/docs/cli/rules-apply/), and replay with `--against current`.
3. Run the same command again. Only calls that are still failed are replayed, so the delivered ones are never sent twice.

```console
$ npx koopla replay --app budget
```

See [`koopla replay`](/docs/cli/replay/).

---
title: Too many calls to replay
---

## Why it happens

A replay takes at most 1000 failed calls, so you can check the plan before anything runs. When more failed calls match, the hub refuses the plan and the start alike, and nothing is replayed.

With `koopla replay` you see `More than 1000 failed calls match`, exit code 1. Its tries add the filters you didn't use to the ones you did.

An API client gets `422` with `replay_too_large` from `POST /api/v1/replays/plan` or `POST /api/v1/replays`.

## What to try

Narrow the selection, then run it again. Filters combine:

```console
$ npx koopla replay --app budget --rule invoice-to-budget
$ npx koopla replay --app budget --since 3h --until 2h
```

`--since` and `--until` take a time such as `2026-12-07T10:00:00Z`, or a duration back from now: `30m`, `2h` or `3d`. To replay more than 1000 calls, replay one time window after another.

An API client narrows the request's `select` with `app`, `rule`, `since` or `until`:

```json
{
  "select": { "app": "budget", "since": "2026-12-07T09:00:00Z" },
  "against": "original"
}
```

See [`koopla replay`](/docs/cli/replay/).

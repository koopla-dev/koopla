---
title: Replay request is invalid
---

## Why it happens

The hub answers `422` with `replay_invalid` when the body of `POST /api/v1/replays/plan` or `POST /api/v1/replays` breaks `ReplayRequest` in the hub's API schema. A request takes exactly two members: a `select` and an `against`, which is `original` or `current`. The API has no default for `against`, so a client can never replay against the wrong rule version by leaving it out. Nothing was replayed.

The problem's `problems` list says what is wrong, each with a `code`, an `at` pointer into the body and a `message`.

`koopla replay` and the dashboard build valid requests, so you meet this code only from your own client.

## What to try

Send both members. `select` combines `ids` (1 to 100 event or call ids), `app`, `rule`, `q`, `since` and `until`. An empty `select` takes every failed call.

```json
{
  "select": { "app": "budget", "since": "2026-12-07T09:00:00Z" },
  "against": "original"
}
```

Read each item of `problems` and fix the member its `at` points to. To replay from a terminal, use [`koopla replay`](/docs/cli/replay/), which checks its arguments before it sends anything.

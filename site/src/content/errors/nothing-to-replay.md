---
title: Nothing to replay
---

## Why it happens

The hub answers `409` with `nothing_to_replay` when `POST /api/v1/replays` finds no failed call it can move. Either nothing matched, every match was skipped, or every match changed first, for example because another replay took it. The start selects again, so this can happen even when a plan a moment before listed calls. Nothing was replayed and nothing was logged.

`koopla replay` doesn't show it as an error. When the start finds nothing, it prints `Nothing to replay` and exits 0. The dashboard says the same.

## What to try

- Ask for the plan first, with the same body, at `POST /api/v1/replays/plan`. Each call in `calls` has a `skip` that says why it can't be replayed, and `missing` lists ids that matched no failed call.
- Check the Events page. A call that is already delivered, or is pending again because someone replayed it, isn't failed any more.
- If every call was skipped as `no_input`, replay with `"against": "current"` once the rule's map is fixed. See [Some calls can't be replayed](/docs/errors/replay-skipped/).

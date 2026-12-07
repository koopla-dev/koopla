---
title: Replay not found
---

## Why it happens

The hub answers `404` with `replay_not_found` to `GET /api/v1/replays/{id}` when it has no replay with that id. The id may be mistyped, or come from another hub.

`koopla replay` reads only the replay it just started, so you meet this code from your own client, or from a link to a replay in the dashboard.

## What to try

- Use the id the start returned. `POST /api/v1/replays` answers `201` with the replay in `replay.id`, and its address in the `Location` header, such as `/api/v1/replays/rpl_01KC2D4F6H8J0K2M4N6P8Q0R2S`.
- Check that the request goes to the hub that started the replay.
- Find past replays in the dashboard's Audit page: each one is logged as a `replay` entry.

See [`koopla replay`](/docs/cli/replay/).

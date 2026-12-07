---
title: Replay is still running
---

## Why it happens

After it starts a replay, `koopla replay` reads the replay's progress every half second for up to 30 seconds. This warning means it stopped waiting before every call had settled. The replay goes on in the hub without the command, and the exit code stays 0.

There are two cases:

- **Calls are still pending or sending after 30 seconds.** A call to an app that is offline waits in the hub's queue until the app is back. When every call goes to one app and that app is offline, the warning says so. A call that failed once also waits before its next attempt.
- **Lost touch with the hub.** Three reads of the replay failed in a row, so the command can't tell how it ended.

## What to try

- Follow the calls on the Events page: the warning links to it, filtered to the replay's calls.
- If the app is offline, start it. Its queued calls go out when it's back. You don't need to replay them again.
- If you never want to wait, pass `--no-wait`: the command exits once the replay has started.

```console
$ npx koopla replay --app budget --no-wait
```

With `--json`, the warning carries `running`, `lost` and `offline`. See [`koopla replay`](/docs/cli/replay/).

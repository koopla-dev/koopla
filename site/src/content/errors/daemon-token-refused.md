---
title: The local hub didn't accept its operator-token file
---

## Why it happens

On the [local daemon](/docs/local-daemon/), `koopla pair` makes the pairing code itself with the operator token in the daemon's `operator-token` file. The hub refused that token, so `pair` asks for a code instead. The file holds an older token, usually because the operator token was reset with `koopla-hub --reset-operator-token` while the daemon kept the old file.

```console
› Hub address (found the local hub on localhost:7400) http://localhost:7400
! The local hub didn't accept its operator-token file
    Run koopla daemon start to renew it, or enter a code from the dashboard
› Pairing code (Settings › Pairing in the dashboard)
```

With `--yes` and no `--code`, nothing can be asked, so the command then stops with [`E-NEEDS-ANSWER`](/docs/errors/needs-answer/). A warning never changes the exit code on its own.

## What to try

Renew the file, then pair again. `koopla daemon start` restarts the local hub, which writes the current token to the file:

```console
$ koopla daemon start
$ npx koopla pair
```

Or pair now with a code from the dashboard, under Settings › Pairing:

```console
$ npx koopla pair --code KPL-7Q4-M2X
```

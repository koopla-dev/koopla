---
title: The local hub didn't start
---

## Why it happens

`koopla daemon start` wrote the login entry and started the hub, then waited for it. Either a step of the OS refused, such as `launchctl bootstrap`, `systemctl --user enable` or PowerShell writing the Run key, and the error shows what it said, or the hub didn't answer on `localhost:7400` within 15 seconds, and the error shows the last lines of its log. With `--json`, the error's `step` names the step and `output` holds those lines.

The usual causes are in the log: a database the hub can't open, a home folder it can't write, or another hub already holding the same home.

## What to try

Read the log. On macOS and Linux:

```console
$ tail -n 50 "$HOME/Library/Application Support/Koopla/hub.log"
```

On Windows:

```console
> Get-Content -Tail 50 "$env:LOCALAPPDATA\Koopla\hub.log"
```

`koopla daemon status` prints the log's path. Fix what it says, then run `koopla daemon start` again. To see the hub fail in front of you, run it in a terminal with the same flags as the login entry:

```console
$ koopla-hub --home "$HOME/Library/Application Support/Koopla" --listen 127.0.0.1:7400
```

---
title: The local hub won't start at the next login
---

## Why it happens

On Linux, the local hub starts at login as a systemd user unit, and this session has no systemd user manager to install it with: `systemctl --user` doesn't answer. That is usual in containers, in WSL without systemd and over some SSH sessions. `koopla daemon start` started the hub anyway, so it runs now, but nothing will start it again after you sign out or restart. A warning never changes the exit code.

## What to try

Run `koopla daemon start` again after you sign in. To have it start on its own, turn on systemd for your user, then run `koopla daemon start` once more:

```console
$ loginctl enable-linger "$USER"
$ koopla daemon start
```

In WSL, set `systemd=true` under `[boot]` in `/etc/wsl.conf` and restart WSL first.

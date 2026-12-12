---
title: The local hub doesn't run on this OS yet
---

## Why it happens

`koopla daemon start`, `stop` and `status` start the hub at login through the OS: a LaunchAgent on macOS, a systemd user unit on Linux and the Run key on Windows. On any other OS, such as FreeBSD, there is no login entry to write, so the commands stop before they change anything.

```console
  ✕ The local hub doesn't run on freebsd yet
    koopla daemon starts it at login on macOS, Linux and Windows.
```

## What to try

Run a hub yourself, in a container or as your OS's service, and point the CLI and your apps at it:

```console
$ docker run -p 127.0.0.1:7400:7400 koopla/hub
```

[Self-hosting](/docs/self-hosting/) covers the flags and where the hub keeps its data.

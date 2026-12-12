---
title: The file found isn't a Koopla hub
---

## Why it happens

Before it writes a login entry, `koopla daemon start` runs the file it found with `--version`, which a hub answers with one line: `koopla-hub` and its version. This one didn't:

- it exited with an error, as a program that doesn't know `--version` does,
- it printed something else, as another program named `koopla-hub` would,
- or it didn't answer within 5 seconds.

The error shows the last lines it printed.

```console
  ✕ /usr/local/bin/koopla-hub isn't a Koopla hub
    koopla-hub --version exited with 2.
    usage: koopla-hub [flags]
```

## What to try

Point at the right binary, or install it again:

```console
$ koopla daemon start --bin ~/.local/bin/koopla-hub
$ curl -fsSL https://koopla.dev/install.sh | sh
```

A `koopla-hub` older than the local daemon doesn't know `--home` either: install the version that matches `koopla --version`.

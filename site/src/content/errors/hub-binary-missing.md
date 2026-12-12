---
title: Can't find koopla-hub
---

## Why it happens

The local hub is the `koopla-hub` binary, which the CLI doesn't ship. `koopla daemon start` looks for it in this order and found none:

1. `--bin`
2. `KOOPLA_HUB_BIN`
3. `koopla-hub` in each folder of the `PATH`, with each extension in `PATHEXT` on Windows
4. `~/.local/bin/koopla-hub`, where the install script puts it

With `--json`, `details.searched` lists every path it tried.

## What to try

Install it with the install script, on macOS or Linux:

```console
$ curl -fsSL https://koopla.dev/install.sh | sh
```

On Windows, download `koopla-hub` from the [releases](https://github.com/koopla-dev/koopla/releases) and put it on your `Path`.

Or say where it is:

```console
$ koopla daemon start --bin ~/src/koopla/bin/koopla-hub
```

---
title: A variable in your shell overrides .env.local
---

## Why it happens

`koopla pair` wrote `KOOPLA_TOKEN`, and sometimes `KOOPLA_HUB`, to `.env.local`. The same variable is also set in your shell's environment, and the environment wins over `.env.local`. So when the app starts from this shell, it won't use what `pair` just wrote.

There are two cases:

- `KOOPLA_TOKEN is also set in the environment, and wins over .env.local`. The app will send the old token, not the new one.
- `KOOPLA_HUB in the environment points at` another address. The app will connect to that hub, not to the one you just paired with. This doesn't warn when both name the same hub.

The pairing itself succeeded, and the exit code is 0.

## What to try

Unset the variable in this shell, then start the app:

```console
$ unset KOOPLA_TOKEN
$ unset KOOPLA_HUB
```

If it comes back in new shells, remove it from your shell's profile, your process manager or your container's settings. If you meant to use the hub in the environment, run `koopla pair` again with `--hub` set to it.

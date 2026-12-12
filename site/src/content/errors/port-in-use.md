---
title: Something else serves localhost:7400
---

## Why it happens

The local hub serves `http://localhost:7400`, the address every SDK and the CLI try first, and it can't share it. When the local hub isn't running, `koopla daemon start` checks the port first and stops when something already answers there:

- another Koopla hub, such as one you run in Docker or with `koopla-hub` in a terminal,
- or a program that isn't a hub at all.

## What to try

If another hub runs there, you may not need the local daemon: `koopla pair` already finds that hub.

```console
$ koopla pair
```

To use the daemon instead, stop the other hub, then start it. To see what listens on the port:

```console
$ lsof -nP -iTCP:7400 -sTCP:LISTEN
```

On Windows:

```console
> netstat -ano | findstr :7400
```

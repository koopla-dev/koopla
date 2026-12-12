---
title: The login entry runs a koopla-hub that no longer exists
---

## Why it happens

The local hub's login entry names the `koopla-hub` it runs by its path, and there is no file there any more, often because it was uninstalled or moved by an upgrade. At the next login, the hub won't start. `koopla daemon status` warns; it never changes the entry itself.

## What to try

Run `koopla daemon start`: it finds the `koopla-hub` installed now and writes the entry again.

```console
$ koopla daemon start
```

If it isn't installed any more, [`E-HUB-BINARY-MISSING`](/docs/errors/hub-binary-missing/) says how to install it.

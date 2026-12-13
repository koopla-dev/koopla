---
title: koopla dev couldn't start a hub
---

## Why it happens

`koopla dev` started `koopla-hub` in a throwaway home and waited for it, or waited for the hub another `koopla dev` started. The hub exited before it was ready, didn't answer within 15 seconds, or couldn't be run at all. The error's why is the hub's last logged error when it wrote one, such as a port or a folder it couldn't use. With `--json`, `failure` names which: `exited` (with `exit_code`), `timeout`, `spawn` or `pointer`.

`pointer` means `dev-hub.json` in the Koopla home stayed taken by a `koopla dev` that isn't running, after the stale one was cleared once.

## What to try

Run it again:

```console
$ npx koopla dev
```

If it fails the same way, check that `koopla-hub --version` runs and prints the CLI's version. For `pointer`, delete the file the error names, then run `koopla dev` again.

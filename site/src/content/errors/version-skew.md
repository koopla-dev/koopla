---
title: koopla-hub and koopla are different versions
---

## Why it happens

`koopla daemon start` or `koopla dev` found a `koopla-hub` whose version isn't the CLI's. They ship together, and a CLI talks best to the hub of its own release. The command carries on with the hub it found. A warning never changes the exit code.

Local builds, versioned `dev` or `0.0.0`, never warn.

## What to try

Install the hub of the CLI's version. `koopla --version` prints it, and the install script takes it as `KOOPLA_VERSION`:

```console
$ curl -fsSL https://koopla.dev/install.sh | KOOPLA_VERSION=0.2.0 sh
```

Then run `koopla daemon start` again: it restarts the hub on the new binary. `koopla dev` uses it the next time it starts. Or run the CLI of the hub's version instead, such as `npx koopla@0.2.0`.

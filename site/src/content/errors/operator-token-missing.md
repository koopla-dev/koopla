---
title: No operator token
---

## Why it happens

Some commands act for the hub's operator: `koopla rules apply`, `rules rollback` and `rules pull`, `koopla replay` and `koopla audit verify`. They read the operator token from `KOOPLA_OPERATOR_TOKEN`, first in the environment and then in `.env.local` in the current folder. On the [local daemon](/docs/local-daemon/), they then read its `operator-token` file. There is no flag for it, and nothing is asked. No place has it, so the command stops before it contacts the hub.

```console
  ✕ No operator token
    Only the operator can change a hub's rules. Set KOOPLA_OPERATOR_TOKEN in the
    environment or in .env.local.
```

## What to try

On the local daemon, run `koopla daemon start`: it writes the `operator-token` file again when it is missing.

On any other hub, the hub prints the operator token once, the first time it starts, as `Operator token (shown once, keep it somewhere safe):` and a value that starts with `kpl_op_`. Set it and run the command again:

```console
$ export KOOPLA_OPERATOR_TOKEN=kpl_op_…
$ npx koopla rules apply rules/
```

If you lost it, make a new one. It works while the hub runs, and the old token and every dashboard session stop working:

```console
$ koopla-hub --reset-operator-token
```

Pass the same `--db` the hub runs with when it isn't the default.

In CI, store it as a secret named `KOOPLA_OPERATOR_TOKEN` and expose it to the job's environment.

:::warning
The operator token can change every rule on the hub. Keep it out of app code, out of git and out of jobs that run on pull requests. See [security](/docs/security/).
:::

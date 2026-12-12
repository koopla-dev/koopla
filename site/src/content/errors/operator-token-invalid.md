---
title: Operator token isn't accepted
---

## Why it happens

`KOOPLA_OPERATOR_TOKEN` is set, but it can't act as the operator. There are two cases.

**It isn't an operator token.** Operator tokens are `kpl_op_` and 64 hex characters. The CLI checks the shape before sending anything, so an app token (`kpl_live_`), a CI token or a typo stops here:

```console
  ✕ KOOPLA_OPERATOR_TOKEN isn't an operator token
    The one in .env.local looks like an app's token (kpl_live_). Operator tokens
    start with kpl_op_.
```

**The hub refused it.** It has the right shape, but the hub answered `401`. The usual reason is that the token was reset with `koopla-hub --reset-operator-token`, or that it belongs to another hub.

The error says whether the token came from the environment, from `.env.local` or from the [local daemon](/docs/local-daemon/)'s `operator-token` file, in that order. On the daemon, a refused file holds an older token, such as one from before `koopla-hub --reset-operator-token`. It can come from `koopla rules apply`, `rules rollback`, `rules pull`, `koopla replay` or `koopla audit verify`.

## What to try

- On the local daemon, run `koopla daemon start`: it restarts the hub, which writes the current token to the file.
- Set `KOOPLA_OPERATOR_TOKEN` to the token the hub printed when it first started, or the one it printed when it was last reset.
- If an old value in your shell hides the one in `.env.local`, `unset KOOPLA_OPERATOR_TOKEN`.
- Check that `--hub` or `KOOPLA_HUB` points at the hub the token belongs to.
- If nobody has the current token, make a new one on the hub's machine. Every dashboard session ends too:

```console
$ koopla-hub --reset-operator-token
```

App tokens are for the SDK and CI tokens for [`koopla test`](/docs/cli/test/). Neither can change rules.

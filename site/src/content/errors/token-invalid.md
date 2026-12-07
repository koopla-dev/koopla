---
title: Token isn't accepted
---

## Why it happens

`koopla test` checks with `KOOPLA_TOKEN`, from the environment or `.env.local`. It takes two kinds of token: the app's own token, `kpl_live_` and 64 hex characters, which `koopla pair` saves, or a CI token, `kpl_ci_` and 64 hex characters. The error says which case you hit, and where the token came from.

- **It doesn't look like either.** `koopla test` checks the format before it sends anything. A common case is the operator token, `kpl_op_`, which `koopla test` never uses.
- **The hub refused it.** The hub answered `401 unauthenticated`: the token was revoked, or it belongs to another hub.

## What to try

- On your laptop, pair the app again. It saves a new app token in `.env.local`:

  ```console
  $ npx koopla pair
  ```

- In CI, create a new CI token for the app in the dashboard, under **Settings › Pairing and tokens**, and update the secret that sets `KOOPLA_TOKEN`.
- If `KOOPLA_TOKEN` is set in your shell, it wins over `.env.local`. Unset it, or set it to the right token.
- Check that `KOOPLA_HUB` or `--hub` names the hub the token came from.

:::warning
Never use the operator token in CI. It can change everything on the hub.
:::

See [`koopla test`](/docs/cli/test/).

---
title: No token for koopla test
---

## Why it happens

`koopla test` sends this app's `koopla.json` to the hub, and the hub only checks it for a token of that app. The command reads `KOOPLA_TOKEN` from the environment, then from `.env.local` in the current folder, and found neither.

It never takes a token from a flag, and never uses `KOOPLA_OPERATOR_TOKEN`.

## What to try

### On your laptop

Pair the app. `koopla pair` saves the app's token in `.env.local` as `KOOPLA_TOKEN`, and `koopla test` uses it:

```console
$ npx koopla pair
$ npx koopla test
```

Run `koopla test` in the app's folder, where `.env.local` is.

### In CI

Create a CI token for the app in the dashboard, under **Settings › Pairing and tokens**, and store it as a secret. Then pass it to the step as `KOOPLA_TOKEN`:

```yaml
- run: npx --yes @koopla/cli test --format github
  env:
    KOOPLA_HUB: ${{ vars.KOOPLA_HUB }}
    KOOPLA_TOKEN: ${{ secrets.KOOPLA_CI_TOKEN }}
```

:::note
GitHub doesn't pass secrets to workflows run from a fork's pull request, so `KOOPLA_TOKEN` is empty there.
:::

See [`koopla test`](/docs/cli/test/) and [Contracts](/docs/contracts/).

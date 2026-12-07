---
title: Token belongs to another app
---

## Why it happens

Each app token and each CI token belongs to one app, and checks only that app's contract. `koopla test` sent `koopla.json`, and the hub answered `403 forbidden`: the token's app isn't the `app` in this `koopla.json`.

This usually happens in a monorepo: the job runs in one app's folder with another app's token, or several apps share one secret. On a laptop, `.env.local` may have been copied from another app's folder. The error says whether `KOOPLA_TOKEN` came from the environment or from `.env.local`.

## What to try

- Run `koopla test` in the folder of the app the token belongs to. In GitHub Actions, set `working-directory` on the step.
- In a monorepo, make one CI token per app in the dashboard, under **Settings › Pairing and tokens**, and store each as its own secret. Pass each job its app's secret as `KOOPLA_TOKEN`.
- On a laptop, pair this app in its own folder, so its `.env.local` holds its own token:

  ```console
  $ npx koopla pair
  ```

See [`koopla test`](/docs/cli/test/).

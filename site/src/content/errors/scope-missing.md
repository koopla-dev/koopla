---
title: The token or code doesn't grant a scope
---

## Why it happens

Every app token and CI token has a fixed set of scopes, which it keeps for life. The command needed one that it doesn't have.

**In `koopla pair`**, the code's scopes don't cover the app's `koopla.json`. An app that declares events needs `events:publish`, and one that declares actions needs `actions:serve`. A code made with a custom list of scopes may leave one out. The error names the missing scope, such as `This code doesn't grant events:publish`. The code isn't spent.

**In `koopla test`**, the token can't check contracts: it has neither `contracts:check` nor `contracts:publish`.

An API client gets `403` with the code [`forbidden`](/docs/errors/forbidden/) and the missing scope in its `scope` member.

## What to try

- For `pair`: create a code in Settings › Pairing that grants the scope. A code created without a list of scopes grants `actions:serve`, `contracts:publish` and `events:publish`. Then:

  ```console
  $ npx koopla pair
  ```

- For `test` in CI: use a CI token, which always has `contracts:check`. [Contract tests](/docs/contracts/) shows how to create one.
- For `test` on your laptop: pair the app with a code that grants `contracts:publish`.

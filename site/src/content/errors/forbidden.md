---
title: The token may not do this
---

## Why it happens

The hub knows the token, but it doesn't allow this request. It answers `403` with the code `forbidden`, and the detail says why:

- **A missing scope.** `This token lacks the events:publish scope.` The problem's `scope` names it. A token keeps the scopes it was paired with for life.
- **Another app.** `This token acts for another app than "budget".` An app token acts only for its own app, and the problem's `app` names the app asked about.
- **Operator only.** `Only the hub's operator may do this.` Changing rules, pins, tokens and the audit webhook, and reading most of the dashboard's data, need the operator. A CI token may only check contracts.

The CLI words it for its command. `koopla pair` and `koopla test` show [`E-SCOPE-MISSING`](/docs/errors/scope-missing/), and `koopla test` shows [`E-TOKEN-OTHER-APP`](/docs/errors/token-other-app/) for another app's token. An app on the SDK gets a `ForbiddenError` with the `scope`, when there is one.

## What to try

- For a missing scope, create a pairing code that grants it in the dashboard's Settings, then pair again:

  ```console
  $ npx koopla pair
  ```

- For another app, use the token from this app's `.env.local`, or a CI token created for this app.
- For operator-only requests, send `KOOPLA_OPERATOR_TOKEN`. Keep it out of apps: see [security](/docs/security/).

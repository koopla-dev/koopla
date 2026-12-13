---
title: The token may not do this
---

## Why it happens

The hub knows the token, but it doesn't allow this request. It answers `403` with the code `forbidden`, and the detail says why:

- **A missing scope.** `This token lacks the events:publish scope.` The problem's `scope` names it. A token keeps the scopes it was paired with for life.
- **Another app.** `This token acts for another app than "budget".` An app token acts only for its own app, and the problem's `app` names the app asked about.
- **A role.** `This needs the editor role, which you don't have.` The problem's `role` names the least role that may do it. A viewer reads everything and changes nothing, an editor changes rules, replays and tokens, and an owner also runs the hub: people, settings and notifications. The operator token acts as an owner.
- **Operator only.** `Only the hub's operator may do this.` Creating a one-time sign-in link needs the operator token itself. A CI token may only check contracts.

The CLI words it for its command. `koopla pair` and `koopla test` show [`E-SCOPE-MISSING`](/docs/errors/scope-missing/), and `koopla test` shows [`E-TOKEN-OTHER-APP`](/docs/errors/token-other-app/) for another app's token. An app on the SDK gets a `ForbiddenError` with the `scope`, when there is one.

## What to try

- For a missing scope, create a pairing code that grants it in the dashboard's Settings, then pair again:

  ```console
  $ npx koopla pair
  ```

- For another app, use the token from this app's `.env.local`, or a CI token created for this app.
- For a role, sign in with a token of a member who has it, or ask an owner to change your role in Settings › Members.
- For operator-only requests, send `KOOPLA_OPERATOR_TOKEN`. Keep it out of apps: see [security](/docs/security/).

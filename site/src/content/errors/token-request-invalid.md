---
title: The token request is invalid
---

## Why it happens

The operator asked for a new token with `POST /api/v1/tokens`, and the body doesn't match `TokenRequest` in the hub's API schema. The hub answers `422` with the checker's problems, each with a `code`, an `at` pointer and a `message`. No token is created.

Today the endpoint makes CI tokens only. It takes exactly this:

```json
{ "kind": "ci", "app": "budget" }
```

`kind` must be `ci`, and `app` must be an app id. Another kind, a missing field or an extra one is refused.

## What to try

- Send `kind` and `app`, and nothing else. Read the `problems` array for which part is wrong.
- Use the `app` id from the app's `koopla.json`.
- An app the hub doesn't know gets [`app_not_found`](/docs/errors/app-not-found/) instead: the app has to publish a manifest first.
- A body that isn't JSON gets [`not_json`](/docs/errors/not-json/).

The answer to a good request holds the token's secret, once. Store it as a CI secret named `KOOPLA_TOKEN`. [Contract tests](/docs/contracts/) shows the whole setup.

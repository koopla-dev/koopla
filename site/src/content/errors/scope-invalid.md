---
title: The hub doesn't grant that scope
---

## Why it happens

The operator asked for a pairing code with a list of scopes, through `POST /api/v1/pairing-codes`, and one of them isn't a scope this hub grants. The hub answers `422`, names the scope in the problem's `scope` member, and creates no code.

A hub grants these scopes:

- `contracts:publish`
- `contracts:check`
- `actions:serve`
- `events:publish`
- `actions:call:<app>`, for an app the hub already has

So a typo is refused, and so is `actions:call:` with an app that has never published a manifest here. `events:subscribe:<app>` is reserved for later and refused too.

## What to try

- Fix the spelling. Scopes are lower case, with `:` between parts.
- For `actions:call:<app>`, pair that app first, then create the code.
- Leave `scopes` out to get the default set: `actions:serve`, `contracts:publish` and `events:publish`. An app that declares actions needs `actions:serve` to pair, and one that declares events needs `events:publish`.

```json
{ "scopes": ["actions:serve", "events:publish", "actions:call:invoicer"] }
```

A code's scopes become the app token's scopes for life. If `koopla pair` later says the code lacks one, see [scope missing](/docs/errors/scope-missing/). [Security](/docs/security/) explains what each scope allows.

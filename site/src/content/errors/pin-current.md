---
title: Can't pin to the current version
---

## Why it happens

A pin holds a rule to an earlier version of an app's contract, for example the last one the rule worked with before a breaking change. Every rule is already held to the app's current version, so pinning to it changes nothing. `PUT /api/v1/rules/{rule}/pins/{app}` asked for exactly that, and the hub answered `422` with `pin_current`, and the `rule`, `app` and `version`:

```json
{
  "type": "https://koopla.dev/docs/errors/pin-current",
  "title": "This is the current version",
  "status": 422,
  "detail": "invoicer 1.2.0 is already current, and every rule is held to it. Pin invoice-on-order to an earlier version.",
  "code": "pin_current",
  "app": "invoicer",
  "version": "1.2.0",
  "rule": "invoice-on-order"
}
```

It can also happen when the app published again while you chose a version, so the one you picked became current. Nothing was changed. The dashboard says "v1.2.0 is invoicer's current version, so there's nothing to pin."

## What to try

- Pick an earlier version. `GET /api/v1/apps/{app}/manifests` lists every version the hub has stored. The dashboard's picker lists them without the current one, newest first.
- If the rule is paused because the current version broke it, either pin it to the version before the break, or fix the rule in git and apply it. A changed rule drops its pins and contract pauses. See [contracts](/docs/contracts/).

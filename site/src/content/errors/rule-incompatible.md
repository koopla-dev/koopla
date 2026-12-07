---
title: Rule doesn't work with these contracts
---

## Why it happens

Before the hub resumes or pins a rule, it runs the same check an apply runs: the rule's mapping against the contracts it would be held to. That is each app's current version, or the version it would be pinned to. The rule fails that check, so the hub answered `422` with `rule_incompatible`, and nothing was changed. The rule stays paused.

It comes from:

- `POST /api/v1/rules/{rule}/resume`, when the app that paused the rule still breaks it;
- `PUT /api/v1/rules/{rule}/pins/{app}`, when the rule doesn't work with the chosen version either.

`problems` points into the rule, as an apply's would:

```json
{
  "code": "rule_incompatible",
  "rule": "invoice-on-order",
  "problems": [
    {
      "code": "field_not_found",
      "at": "/map/currency",
      "message": "create_invoice's input declares no field \"currency\""
    }
  ]
}
```

The dashboard shows the problems on the Mapping rows they name.

This isn't [`E-RULES-INCOMPATIBLE`](/docs/errors/rules-incompatible/), which `koopla pair` prints when a new manifest pauses rules.

## What to try

- Wait for the app to publish a version the rule works with. The hub resumes the rule on its own.
- Pin the rule to an earlier version it works with, such as the last one before the break.
- Or change the rule to fit the new contract, and apply it:

```console
$ npx koopla rules apply rules/
```

A changed rule is checked against the current versions, and its contract pauses end. See [contracts](/docs/contracts/).

---
title: Rules don't check
---

## Why it happens

A rule must follow the rule schema, and its mapping must match the live contracts of the apps it joins: the event exists, the action exists, every field it reads is declared, and the types fit. Nothing is applied while one rule fails.

### In the CLI

`koopla rules apply` checks each file against the schema before it sends anything, then asks the hub to check the mappings. Each problem has the file, line and column, and a pointer into the rule:

```console
  ✕ 2 rules don't match the live contracts
    Nothing was applied.

    rules/invoice-on-order.yaml  shop.order.paid → invoicer.create_invoice
    · 5:11  /map/billTo  reads customer.emial, which order.paid doesn't declare
    · 6:11  /map/amount  total is a string, and create_invoice wants a number
```

Two files with the same `rule` id fail the same way. `koopla rules rollback` fails with this code when a rule of the previous set breaks with today's contracts: a rollback restores the whole set or nothing. An apply can also fail here when an app publishes a breaking contract while it runs.

### Over the API

`POST /api/v1/rules/plan` and `PUT /api/v1/rules` answer `422` with `rules_invalid`. Each item in `problems` has a spec `code`, such as `source_not_found` or `type_mismatch`, and an `at` pointing into the request: `/rules/0/rule/map/billTo`. `PUT /api/v1/rule-drafts/{rule}` and `POST /api/v1/rules/preview` send it for a body that isn't a valid draft or preview request.

## What to try

- Fix each rule at the line and pointer shown, then apply again.
- A field that no longer exists may be a breaking change on the app's side: compare its versions on the dashboard's Contracts page, or run [`koopla test`](/docs/cli/test/) in the app.
- For a refused rollback, fix the rule in git and run `koopla rules apply` instead.

See [rules](/docs/rules/) and [contracts](/docs/contracts/).

---
title: A rule breaks with the new contract
---

## Why it happens

A rule maps one app's event onto another app's action, field by field. The app's new manifest changes something a rule uses: a field it reads was removed, a type changed, or an input it doesn't set became required.

**`koopla pair`** publishes the manifest, and the hub pauses each rule it breaks. The app is still paired and the token is saved, but the run fails with exit code 1. The error lists each paused rule and what broke:

```console
✕ shop@2.4.1 breaks 1 rule that uses it
  shop is paired, and the hub paused the rule. Its events are held for up to
  72 hours. It resumes when the rule is updated or shop restores what it uses.

  invoice-on-order   shop.order.paid → invoicer.create_invoice
  · payload.customer.billing  removed · read by map.billTo
  · payload.total             number → string · read by map.amount, map.tax
```

**`koopla test`** finds the same before anything is published. It lists each breaking change and, under "Rules this would break", the rules and how, then exits 1. Nothing is paused: it only checks.

## What to try

Pick one:

- Keep the old fields and add new ones beside them. That change is safe. Bump the version, then publish again.
- Release a new major version and update the rules to match, then apply them:

  ```console
  $ npx koopla rules apply
  ```

In `--json`, `koopla pair` gives each paused rule and its findings in `rules.paused`. See [contracts](/docs/contracts/) and [rules](/docs/rules/).

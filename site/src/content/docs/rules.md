---
title: Rules
description: A rule wires one app's event to another app's action, and maps the event's payload onto the action's input with JSONata. Rules live in git and reach the hub through the CLI.
---

The full rules are [spec §9](/spec/0.1/#9-rules), and [`rule.schema.json`](/spec/0.1/schemas/rule/) checks a rule's shape.

## A rule file

Rules are YAML files, one rule per file, in a `rules/` folder of your repo:

```yaml title="rules/invoice-on-order.yaml" file="examples/rules/invoice-on-order.yaml"
# When the shop takes a payment, the invoicer bills the customer (ADR-0018 §1).
rule: invoice-on-order
on: shop.order.paid
call: invoicer.create_invoice
map:
  billTo: $.customer.email
  amount: $.total
  currency: $.currency
retry:
  attempts: 5
```

| Field   | Required | What it holds                                                                                                    |
| ------- | -------- | ---------------------------------------------------------------------------------------------------------------- |
| `rule`  | yes      | The rule's id, unique on the hub. It follows the rules for app ids: lowercase letters, digits and hyphens        |
| `on`    | yes      | The event, as `<app>.<event>`                                                                                    |
| `call`  | yes      | The action, as `<app>.<action>`                                                                                  |
| `map`   | no       | Each input field to set, with a JSONata expression. Leaving it out means `{}`                                    |
| `retry` | no       | `attempts`, from 1 to 10, counts the first attempt and defaults to 5. `backoff` is `exponential`, the only value |

Any other field is an error, so a typo such as `retries:` is caught. `$schema: https://koopla.dev/spec/0.1/rule.schema.json` is allowed, for editors.

A rule names apps by id, never by version. The hub checks it against each app's current manifest.

## Maps and JSONata

Each value in `map` is a [JSONata](https://docs.jsonata.org/) expression, and its input is the event's payload: `$` is the payload, and `$.customer.email` a field in it.

```yaml title="rules/ticket-on-refund.yaml" check="rule"
rule: ticket-on-refund
on: shop.refund.created
call: helpdesk.open_ticket
map:
  email: $.customer.email
  subject: '"Refund for order " & $.order.id'
  priority: '$.total > 500 ? "high" : "normal"'
  source: '"shop"'
```

- **Every value is a string.** A YAML number such as `quantity: 1` is an error. Write `quantity: "1"`.
- **A literal string needs JSONata's quotes inside YAML's:** `source: '"shop"'`. Without them, `shop` is a path, and the check refuses it because the payload has no field `shop`.
- **A field whose expression gives nothing** is left out of the input. JSON `null` is a value, and it stays.
- **The input holds exactly the map's fields.** Nothing else is added.
- **A path over a one-item array gives the item, not an array:** `$.items.sku` gives `"A"` for one item and `["A","B"]` for two. Add `[]` to keep an array: `$.items[].{"sku": sku, "qty": qty}`.
- **Numbers are 64-bit floats,** as in JavaScript. Send large ids as strings.
- **Each expression is bounded:** it fails after 100 ms, or when it builds more than 100,000 items.
- **A required field fed by an optional one** needs a default: `$exists($.customer.name) ? $.customer.name : $.customer.email`.

When an expression fails on a real event, the call isn't sent, and the delivery fails with `mapping_error`.

## How the hub checks a rule

Before it accepts a rule, the hub checks it against the apps' current manifests, and reports every problem at once, each pointing into the rule:

1. `on`'s app exists and declares the event, and `call`'s app exists and declares the action.
2. Every expression is JSONata.
3. Every field in `map` is in the action's input, and every field the input requires has an entry.
4. Every field an expression reads is in the event's payload.
5. Each expression runs on three samples of the payload built from its schema, and the input it builds must fit the action's input.

So a rule that would fail on every event never reaches the hub. The problem codes, such as `source_not_found` and `type_mismatch`, are listed in [spec §9](/spec/0.1/#checking-a-rule). Values that only the call can check, such as an `enum` or a `pattern`, are checked when the call is made.

## Applying rules

[`koopla rules apply`](/docs/cli/rules-apply/) sends the whole folder, `rules/` by default, as the hub's new rule set. Only the operator changes rules, so it needs the operator token in `KOOPLA_OPERATOR_TOKEN`, in the environment or in `.env.local`.

```console
$ export KOOPLA_OPERATOR_TOKEN=kpl_op_…
$ npx koopla rules apply rules/
✓ Read 1 rule file from rules/
✓ Every mapping matches · 2 apps checked

  Plan for hub.local · main@4f2a91c

  + invoice-on-order    shop.order.paid → invoicer.create_invoice

  1 to add

› Apply to hub.local? (y/N) yes

✓ Applied in <0.1s · no events dropped
  ✓ invoice-on-order    live

Logged in the audit log as the operator · undo with npx koopla rules rollback
```

- **The folder is the whole set.** A rule that is on the hub and not in the folder is removed.
- **The plan comes first.** The hub checks every rule and says what changes before anything is applied. Nothing is stored until you answer yes, or pass `--yes` in CI.
- **The hub records the commit.** The plan names the branch and commit the rules came from. Uncommitted changes in the folder get a warning, [`W-RULES-UNCOMMITTED`](/docs/errors/rules-uncommitted/), so the hub runs what is in git.
- **An apply is all or nothing,** and lands only if nobody applied other rules since the plan ([`E-RULES-CHANGED`](/docs/errors/rules-changed/)).
- **A changed rule** takes effect from the next event. Calls already queued go out as they were.

Every apply is a new numbered revision. [`koopla rules rollback`](/docs/cli/rules-rollback/) applies the revision before it again, as a new revision. It doesn't change git, so revert the files too, or the next apply brings them back.

## Drafts from the dashboard

The dashboard's Rules page lets the operator edit a rule, or write a new one, and preview it on a recorded event. Edits are saved as **drafts**, which run nothing. [`koopla rules pull`](/docs/cli/rules-pull/) writes them into `rules/`, where you review, commit and apply them like any other change. Rules still reach the hub only from git.

## Retries and order

A call that fails in a way that may pass is retried up to `retry.attempts` times in all, about 30 seconds after the first attempt, then twice as long each time, up to an hour. [Spec §7](/spec/0.1/#retries) lists which failures are retried. A call that may have run, such as one that timed out, is retried only when its action is `idempotent`.

The hub makes every call a rule matches, in no particular order, even for one app. Don't rely on an order.

## When an app changes

A rule is checked again whenever an app it uses publishes a new version. When a breaking change touches a field the rule uses, the hub pauses the rule and holds its events. [Contracts](/docs/contracts/) covers pauses, pins and how a rule resumes.

---
title: A schema accepts any value
---

## Why it happens

`koopla init` builds each JSON Schema from your TypeScript types. Some types have no JSON Schema it can write, so it leaves that value open (`{}`) instead of guessing, and warns:

```console
✓ Built 5 schemas  1 needs a look
  ! refund_order.input.reason is any  app/api/orders/[id]/refund/route.ts:9
    It accepts any value for now. Type it in code or set it in koopla.json.
```

The line names the value, why it is open, and the file and line of its type. The reasons:

- `is any`, `is unknown` or `is never`
- `is a bigint`, `is a symbol` or `is a function`
- `is a Map` or `is a Set`
- `refers to itself`: a recursive anonymous type
- `has no type`, such as an untyped `await request.json()`

An open schema accepts every value. Contract checks can't see when it changes, so a change there can break another app without warning.

## What to try

- Give the value a real type in code, then run `npx koopla init` again. For a recursive type, give it a name.
- Or write its schema in `koopla.json` yourself. Init keeps a schema you filled in on every later run, and stops warning about it.

In `--json` output each warning carries `at` (the JSON pointer in `koopla.json`), `reason`, `file` and `line`. See [contracts](/docs/contracts/) for what the hub checks.

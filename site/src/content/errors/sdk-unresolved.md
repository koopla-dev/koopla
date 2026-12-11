---
title: init can't read the SDK calls yet
---

## Why it happens

The code declares actions or events with `app.action` and `app.event` from `@koopla/sdk`, and the SDK isn't a dependency yet, or isn't installed. `koopla init` builds each schema from the SDK's types, so until it can load them it can only find these calls by their syntax. It names them, and doesn't offer them:

```console
✓ Found 3 routes  in 0.4s
  ! 2 declared with the SDK, and init can't read them yet  refund · order.paid
    init reads them once @koopla/sdk is installed.
```

Init never removes the `koopla.json` entries these calls declare while it can't read them.

## What to try

Follow the Next block. It starts with what makes the SDK readable, then `npx koopla init` again:

- If init added the SDK in this run, run `npx koopla init` again.
- With `--no-install` or `--dry-run`, add the SDK with your package manager (`npm install @koopla/sdk`), then run init again.
- If `@koopla/sdk` is already in `package.json` but not installed, install the app's dependencies (`npm install`), then run init again.

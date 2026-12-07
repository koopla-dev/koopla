---
title: Manifest and code disagree
---

## Why it happens

When the code declares actions or events with `@koopla/sdk` (`app.action`, `app.event`), `connect()` checks them against `koopla.json` at startup. If the names differ, it throws `ManifestMismatchError` and the app doesn't connect.

`koopla init` runs the same comparison after it writes, and warns before you find out at startup. It warns in one of two directions, or both:

```console
! koopla.json names 4 things your code doesn't declare  get_order …
    Serve them with @koopla/sdk, or connect() fails. AGENTS.md says how.
```

- `koopla.json names … your code doesn't declare`: you chose a route or server action that isn't declared with the SDK yet.
- `your code declares … koopla.json leaves out`: you unchose something the code declares.

Init prints this only when the code declares at least one action or event through the SDK. Entries init can't find in the code at all get [`W-MANIFEST-STALE`](/docs/errors/manifest-stale/) instead.

## What to try

- Declare each missing name in code with `app.action` or `app.event`, using the same name. The `AGENTS.md` block that init writes shows how, and so does [web apps](/docs/web-apps/).
- Or run `npx koopla init` again and choose the names the code declares.

In `--json` output, the warning lists `only_in_manifest` and `only_in_code`.

---
title: Init can't read this framework yet
---

## Why it happens

`koopla init` finds actions by reading an app's routes. It reads these kinds of app today:

- Next.js with the app router: an `app/` or `src/app/` folder.
- Express.
- FastAPI and Flask, in a Python app.

It knows the framework from the app's declared dependencies: `package.json`, or a Python app's `pyproject.toml` and `requirements*.txt`. On a first run, with no `koopla.json` yet, init stops when none applies. A Next.js app with only a `pages/` folder gets this error too: init reads the app router, and the pages router comes later.

```console
$ npx koopla init

✓ Detected a JavaScript app  npm

  ✕ init can't find routes in this app yet
    It reads Next.js (app router), Express, FastAPI and Flask apps. package.json
    has none of them.

    Try
    · write koopla.json by hand: koopla.dev/docs/manifest
    · ask for your framework: github.com/koopla-dev/koopla/issues

  E-FRAMEWORK-UNSUPPORTED · koopla.dev/docs/errors/framework-unsupported
```

## What to try

- Write `koopla.json` by hand. [The manifest](/docs/manifest/) lists every field, and the SDK serves it the same way whoever wrote it.
- Once a `koopla.json` exists, `koopla init` runs in this app too. It keeps your entries, writes the `AGENTS.md` block and adds the SDK.
- Ask for your framework on [GitHub issues](https://github.com/koopla-dev/koopla/issues).

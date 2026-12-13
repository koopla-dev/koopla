---
title: No koopla.json where koopla dev runs
---

## Why it happens

`koopla dev` pairs the app in the folder it runs in, from its `koopla.json`, and there is none. It starts the hub and loads the rules anyway, with nothing paired, so other apps can still join it. A warning never changes the exit code.

## What to try

Describe this app first, then run `koopla dev` again:

```console
$ npx koopla init
```

Or run `koopla dev` from the app's own folder, where its `koopla.json` is.

---
title: The dev hub stopped under koopla dev
---

## Why it happens

The hub `koopla dev` was showing stopped while it ran. Either this run joined a hub another `koopla dev` started, and that one quit, so the hub stopped with it, or the hub this run started exited, and the error's why is its last logged error. `koopla dev` gave up after three tries to reach it, a second apart.

`.env.local` was put back as it was before `koopla dev` stopped.

## What to try

Start your own:

```console
$ npx koopla dev
```

It owns a new hub when none is running, or joins the one another `koopla dev` started meanwhile.

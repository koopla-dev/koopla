---
title: The local hub is linked to another team hub
---

## Why it happens

A local hub links to one team hub at a time, and this one is linked to the hub the error names. The code isn't spent.

## What to try

Unlink it first, then link to the new team hub:

```console
$ koopla daemon unlink
$ koopla daemon link https://hub.team.dev --code KPL-7Q4-M2X
```

Unlinking sends the events still waiting, and the old team hub holds calls for your apps until a local hub links as that name again.

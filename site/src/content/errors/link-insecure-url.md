---
title: The team hub's address isn't encrypted
---

## Why it happens

The address starts with `http://` and the team hub isn't on this machine. The link's token would cross the network in the clear, so the local hub refuses it. Only a team hub on this machine (`localhost`, `127.x.x.x`, `[::1]`) may use `http://`.

## What to try

Use the team hub's `https://` address:

```console
$ koopla daemon link https://hub.team.dev --code KPL-7Q4-M2X
```

If the team hub has no HTTPS address yet, its operator puts it behind TLS ([self-hosting](/docs/self-hosting/)).

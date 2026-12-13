---
title: The team hub revoked this link
---

## Why it happens

The team hub's operator revoked the link with `koopla links revoke`, or replaced it with a new link code for the same name. The local hub won't retry a refused token, so the link stays down. The team hub keeps the apps and holds their calls.

## What to try

Ask the team hub's operator for a new link code, then link again:

```console
$ koopla daemon link https://hub.team.dev --code <code>
```

To stop sharing instead, run `koopla daemon unlink`: it clears the revoked state.

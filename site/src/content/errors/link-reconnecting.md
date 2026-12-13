---
title: Linked, but not connected yet
---

## Why it happens

The team hub took the link code, so the link exists, but the local hub hadn't connected to it within 15 seconds. The warning's detail says why, such as the team hub restarting or not answering. `koopla daemon link` still exits 0: nothing needs doing.

## What to try

Nothing, usually: the local hub keeps trying on its own, and the team hub holds calls for your apps meanwhile. Check on it with:

```console
$ koopla daemon status
```

If it stays down, [when the link drops](/docs/team-hub-link/#when-the-link-drops) says what to check.

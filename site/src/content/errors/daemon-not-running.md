---
title: The local hub isn't running
---

## Why it happens

`koopla daemon link` and `koopla daemon unlink` ask the local hub to make or undo the link: it holds the link's token and opens the connections to the team hub. The CLI found no running local hub, because `koopla daemon start` was never run on this machine, or the hub was stopped.

## What to try

Start it, then run the command again:

```console
$ koopla daemon start
$ koopla daemon link https://hub.team.dev --code KPL-7Q4-M2X
```

`koopla daemon status` says whether it runs and why not. [Linking to a team hub](/docs/team-hub-link/) covers the whole flow.

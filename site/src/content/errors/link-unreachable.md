---
title: The local hub can't reach the team hub
---

## Why it happens

The local hub, not the CLI, connects to the team hub, and it got no answer. The error's first sentence says what happened: the connection was refused, the name has no address, the certificate isn't valid for that name, or nothing answered in 10 seconds.

Because the connection is the local hub's, a VPN or proxy that only your shell uses doesn't help: the local hub runs from your login and has its own environment.

When linking, the code isn't spent. When unlinking, nothing changed: the link is as it was, and the events waiting to send are still waiting.

## What to try

Check the address, and that the team hub is up and reachable from this machine, then run the command again.

If you are unlinking and the team hub is gone for good, unlink here only:

```console
$ koopla daemon unlink --force
```

That drops the waiting events, and the link's token stays valid on the team hub until its operator revokes it ([`W-LINK-FORCED`](/docs/errors/link-forced/)).

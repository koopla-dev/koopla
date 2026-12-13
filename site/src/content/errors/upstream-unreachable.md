---
title: The team hub can't be reached
---

## Why it happens

The local hub got no usable answer from the team hub while linking or unlinking: the connection was refused, the name has no address, the certificate isn't valid for it, nothing answered in 10 seconds, or the team hub answered a `5xx`. The hub answers `502` with the code `upstream_unreachable`, and its `detail` names the cause.

When linking, the code isn't spent. When unlinking, the link is as it was.

`koopla daemon link` and `unlink` show this as [`E-LINK-UNREACHABLE`](/docs/errors/link-unreachable/), which has what to try.

## What to try

Check that the team hub is up and reachable from this machine, then try again.

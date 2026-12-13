---
title: The hub has no link with that name
---

## Why it happens

The hub never had a link with that name: no link code was made for it, or the name is mistyped. When a listed link's name is close, the error suggests it.

The hub's API answers `404` with `link_not_found` for the same reason, to `DELETE /api/v1/links/{name}`.

A name that had a link, now revoked, isn't this error: `koopla links revoke` says it isn't linked and that there's nothing to revoke.

## What to try

See the links the hub has:

```console
$ koopla links list
```

Then revoke by one of those names.

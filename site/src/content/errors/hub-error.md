---
title: The hub refused the request
---

## Why it happens

The hub answered, but with a problem the command has no error of its own for, or with something that isn't a problem at all. The headline says what failed, such as `hub.local couldn't apply the rules`. The line under it is the hub's own detail, then its problem code in brackets:

```console
$ npx koopla rules apply rules/

  ✕ hub.local couldn't apply the rules
    The database is locked. (internal)

    Try
    · run it again: npx koopla rules apply rules/

  E-HUB-ERROR · koopla.dev/docs/errors/hub-error
```

When the hub answers with an HTTP status and no problem, such as a proxy's `502`, the code reads `http_502` and the detail `It answered 502 without a problem.`

With `--json`, `error.problem` holds the hub's `code` and `detail`. The exit code is 1.

## What to try

- Look up the problem code in brackets: each one has its page under [errors](/docs/errors/). [`internal`](/docs/errors/internal/) means the hub failed, and its log has the details.
- Run the command again. A busy hub or a restart often clears it.
- An `http_` code means something between you and the hub answered for it. Check the address and any proxy in front of the hub: see [self-hosting](/docs/self-hosting/).

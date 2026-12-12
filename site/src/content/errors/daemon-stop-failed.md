---
title: The local hub is still running
---

## Why it happens

`koopla daemon stop` removed the login entry and asked the hub to stop, and the process was still alive 10 seconds later. The hub no longer starts at login, but it is still serving now.

## What to try

Stop the process for good. The error names its pid:

```console
$ kill -9 4242
```

On Windows:

```console
> Stop-Process -Id 4242 -Force
```

Then run `koopla daemon status` to check that it is gone.

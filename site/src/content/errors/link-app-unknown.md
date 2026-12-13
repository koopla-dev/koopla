---
title: The local hub has no such app
---

## Why it happens

An `--app` names an app the local hub doesn't have, or the local hub has no apps at all (`details.reason` is `none`). The error lists the apps it has, and suggests the closest id when one is near.

An app is on the local hub once it has paired with it.

## What to try

Use an id from the list, or pair the app first, from its folder:

```console
$ koopla pair
```

Then link again with `--app` naming it.

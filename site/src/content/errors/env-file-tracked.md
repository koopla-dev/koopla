---
title: Git tracks .env.local
---

## Why it happens

`koopla pair` saves the app's token to `.env.local`. Before it does, it asks git whether the file is tracked. It is, so the next commit would publish the token with your code. `pair` won't write a secret there, and it stops before it sends the code to the hub.

Adding `.env.local` to `.gitignore` isn't enough on its own: git keeps tracking a file it already tracks.

## What to try

Stop tracking the file, keeping your copy, then pair:

```console
$ git rm --cached .env.local
$ npx koopla pair
```

The code isn't spent, so use the same one if it is less than 10 minutes old. `pair` adds `.env.local` to `.gitignore` itself when git doesn't ignore it yet.

:::warning
If `.env.local` was ever pushed with a token in it, treat that token as leaked. Revoke it in the dashboard, under Settings › Pairing, and pair again. Removing the file from git doesn't remove it from history.
:::

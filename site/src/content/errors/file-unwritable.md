---
title: A file can't be written
---

## Why it happens

`koopla pair` writes the token to `.env.local`, and adds `.env.local` to `.gitignore` when git doesn't ignore it yet. One of them can't be written. The error says which, and when.

**Before the code is sent.** `pair` checks both files first. The why names the reason: the file is read-only, it's a folder, it isn't a regular file, or the folder is read-only. Nothing was changed and the code isn't spent.

**After the code is accepted.** The write itself failed, for example because the disk is full. By then the hub has created the token, but it isn't saved anywhere:

```console
✕ Can't write .env.local, and the code is spent
  The new token kpl_live_3f9a exists, but isn't saved anywhere.
```

## What to try

- Fix the file or the folder's permissions. If `.env.local` is a folder, or a link to something that isn't a file, move it away.
- Then run `koopla pair` again. Before the exchange, the same code still works. After it, you need a new code from Settings › Pairing.
- If the code was spent, revoke the token the error names, such as `kpl_live_3f9a`, in Settings › Pairing. Its secret was never saved, but the token stays active until you do.

`koopla rules pull` reports files it can't write with [`E-DRAFTS-NOT-WRITTEN`](/docs/errors/drafts-not-written/) instead.

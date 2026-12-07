---
title: The pairing code was already used
---

## Why it happens

A pairing code works once. It already paired an app and became that app's token, so the hub won't trade it again. This happens when you run `koopla pair` a second time with the same code, or when two people share one.

An API client calling `POST /api/v1/pairings` gets `410` with the code `pairing_code_used`. The failure spends one of the hub's pairing attempts.

## What to try

- Create a new code in the dashboard, under Settings › Pairing, and run `koopla pair` again.
- If an earlier run timed out while checking the code, or couldn't write `.env.local`, the hub may have created a token that isn't saved anywhere. Find it under Settings › Pairing by its prefix, such as `kpl_live_3f9a`, and revoke it.

Pairing again with a new code is safe: `koopla pair` replaces `KOOPLA_TOKEN` in `.env.local` and tells you the old token's prefix to revoke.

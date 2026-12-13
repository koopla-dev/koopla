---
title: The invite was already used
---

## Why it happens

An invite works once. Someone, perhaps you, already joined with this link. An API client calling `POST /api/v1/invites/accept` gets `410` with the code `invite_used`.

## What to try

- If it was you, sign in with the member token the hub showed you when you joined.
- If you lost the token, ask an owner to reset your sign-in in Settings › Members. They send you a new link.

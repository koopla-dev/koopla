---
title: The invite was revoked
---

## Why it happens

An owner revoked this invite, or invited the same address again, which replaces the earlier link so that only the newest works. An API client calling `POST /api/v1/invites/accept` gets `410` with the code `invite_revoked`.

## What to try

- Look for a newer invite to this address, and open that link instead.
- Ask an owner of the hub for a new one.

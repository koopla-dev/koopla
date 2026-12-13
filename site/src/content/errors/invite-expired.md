---
title: The invite has expired
---

## Why it happens

An invite works for 7 days. The link you opened is older than that. An API client calling `POST /api/v1/invites/accept` gets `410` with the code `invite_expired`.

## What to try

- Ask an owner for a new invite. Inviting the same address again replaces the old link.

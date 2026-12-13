---
title: The invite isn't valid
---

## Why it happens

The hub has no invite for this secret, or the link was cut short. An invite link is the whole address, including everything after the `#`: the secret lives there. An API client calling `POST /api/v1/invites/accept` gets `400` with the code `invite_invalid`.

## What to try

- Open the link again from the email or message it came in, and copy it whole.
- Ask an owner of the hub for a new invite: Settings › Members, then invite the address again.

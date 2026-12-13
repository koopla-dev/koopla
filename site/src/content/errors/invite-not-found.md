---
title: The hub has no such invite
---

## Why it happens

`DELETE /api/v1/invites/{id}` names an invite the hub doesn't have. It answers `404` with the code `invite_not_found`. Revoking an invite that was already used, expired or revoked is not an error.

## What to try

- List the pending invites with `GET /api/v1/members` and use an id from there.

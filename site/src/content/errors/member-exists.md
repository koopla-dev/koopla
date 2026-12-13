---
title: That address is already a member
---

## Why it happens

A current member has this email address, so it can't be invited again. `POST /api/v1/invites` answers `409` with the code `member_exists`. A member who was removed can be invited again, as a new member.

## What to try

- To give the member a new way in, reset their sign-in in Settings › Members, or with `POST /api/v1/members/{id}/sign-in-reset`.
- To change what they may do, change their role.

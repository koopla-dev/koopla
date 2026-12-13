---
title: The hub has no such member
---

## Why it happens

The request names a member id the hub doesn't have, or one that was removed. It answers `404` with the code `member_not_found`.

## What to try

- List the current members with `GET /api/v1/members` and use an id from there.

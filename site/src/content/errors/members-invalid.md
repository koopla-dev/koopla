---
title: The members request is invalid
---

## Why it happens

The body of `POST /api/v1/invites`, `POST /api/v1/invites/accept` or `PUT /api/v1/members/{id}/role` breaks its definition in `hub-api.schema.json`: an email without an `@`, a role that isn't `viewer`, `editor` or `owner`, or a name that is empty or over 80 characters. The hub answers `422` with the code `members_invalid`, and `problems` says where. Nothing was changed.

## What to try

- Fix what each problem's `at` points to and send the request again.

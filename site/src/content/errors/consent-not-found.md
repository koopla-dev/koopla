---
title: No such sign-in
---

## Why it happens

`GET /api/v1/consents/{id}` named a sign-in the hub doesn't have. The hub keeps a sign-in in memory only, until 10 minutes after it started, so it is gone once it has expired or the hub has restarted. The hub answers `404` with the code `consent_not_found`.

## What to try

- Start a new sign-in: **Sign in again** in Settings, or `POST /api/v1/tokens/{id}/consents`.
- The credential the hub keeps for the server is unchanged: Settings › Tokens shows it.

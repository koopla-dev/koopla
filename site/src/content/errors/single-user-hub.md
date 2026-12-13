---
title: This hub has no members
---

## Why it happens

A hub started with `--home` is the local daemon: it serves one person on loopback only, so an invite link could never reach anyone. `POST /api/v1/invites` answers `409` with the code `single_user_hub`.

## What to try

- Run a team hub instead, with `koopla-hub --db` on a machine others can reach, and `--public-url` set to its address.

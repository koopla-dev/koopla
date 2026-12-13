---
title: Email isn't set up
---

## Why it happens

The email channel and invite emails need an SMTP server. The hub reads it from its environment: `KOOPLA_SMTP_URL` (such as `smtp://user:password@mail.example.com:587`, or `smtps://` for TLS) and `KOOPLA_SMTP_FROM`. `PUT /api/v1/notifications/email` answers `409` with the code `email_not_configured` without them.

## What to try

- Start the hub with both variables set.
- Until then, copy the invite links yourself: Settings › Members shows each link once, and notifications can go to Slack or a webhook.

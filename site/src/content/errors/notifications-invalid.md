---
title: The notification request is invalid
---

## Why it happens

The body of `PUT /api/v1/notifications/{channel}` breaks `NotificationChannelRequest`, or its `url` isn't one the channel takes: Slack takes an `https` URL, the webhook an `http` or `https` one, and email takes none. Enabling Slack or the webhook the first time also needs a `url`. The hub answers `422` with the code `notifications_invalid`, and `problems` says where. Nothing was changed.

## What to try

- Fix what each problem's `at` points to, and send `enabled`, `kinds` and, for Slack or the webhook, the `url`.

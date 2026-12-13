---
title: The settings request is invalid
---

## Why it happens

The body of `PUT /api/v1/settings` breaks `SettingsRequest`: it has no member at all, a name that is empty or over 64 characters, or a retention other than 7, 30 or 90 days. The hub answers `422` with the code `settings_invalid`, and `problems` says where. Nothing was changed.

## What to try

- Send at least one of `name` and `eventRetentionDays`, with a value the problem allows.

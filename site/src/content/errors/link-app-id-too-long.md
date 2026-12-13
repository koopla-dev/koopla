---
title: An app id is too long to share
---

## Why it happens

On the team hub, a shared app's id is the link's name, a hyphen, and its local id: `notes` linked as `ada` is `ada-notes`. A link name can be 20 characters and an app id 63, so a local id over 42 characters would not fit.

## What to try

Share the other apps: the error's command keeps every other `--app`. To share this one, give it a shorter id in its `koopla.json`, pair it again, and link with the new id.

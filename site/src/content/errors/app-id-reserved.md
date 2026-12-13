---
title: The app id belongs to a link
---

## Why it happens

A team hub gives each linked local hub a name, such as `ada`, and that hub's apps take ids that start with it and a hyphen: `ada-notes`, `ada-echo`. Those ids are reserved for the link, so no one else can pair an app that would pass for one of them.

An API client calling `POST /api/v1/pairings` with such an id gets `422` with the code `app_id_reserved`. The reservation stays after the link is revoked, so a new link under the same name finds its apps where it left them. The pairing code isn't spent.

## What to try

Pair the app under an id that doesn't start with a link's name and a hyphen. `koopla links list` shows the hub's links.

If the app is the linked hub's own, share it from that local hub instead:

```console
$ koopla daemon link https://hub.team.dev --app notes
```

---
title: This hub is linked to another team hub
---

## Why it happens

A local hub links to one team hub at a time. `PUT /api/v1/upstream` named another team hub than the one it is linked to, and the hub answers `409` with the code `upstream_exists`. Nothing was sent, so the code isn't spent.

`koopla daemon link` shows this as [`E-LINK-OTHER-HUB`](/docs/errors/link-other-hub/).

## What to try

Unlink first, then link to the other team hub:

```console
$ koopla daemon unlink
$ koopla daemon link https://other.team.dev --code KPL-7Q4-M2X
```

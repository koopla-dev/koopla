---
title: The link request is invalid
---

## Why it happens

The local hub couldn't act on `PUT /api/v1/upstream`, so it sent nothing to the team hub and the link code isn't spent. The problem's `problems` point into the request:

- `/hub`: the address isn't `https://`, or is `http://` on a host other than this machine, or has a path.
- `/apps/…`: the local hub has no such app, or its id would be too long on the team hub. A shared app's id is at most 42 characters, so the link's name and a hyphen fit in front of it.
- no `code` while the hub isn't linked: linking takes a code.

`koopla daemon link` checks these first and says which, with [`E-LINK-INSECURE-URL`](/docs/errors/link-insecure-url/), [`E-LINK-APP-UNKNOWN`](/docs/errors/link-app-unknown/) and [`E-LINK-APP-ID-TOO-LONG`](/docs/errors/link-app-id-too-long/).

## What to try

Fix what the problems name, then send the request again with the same code.

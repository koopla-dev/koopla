---
title: The team hub can't take links
---

## Why it happens

The team hub answers as a Koopla hub but has no `POST /api/v1/links`: its `koopla-hub` is from before links. The local hub answers `502` with the code `upstream_unsupported`. The code isn't spent.

`koopla daemon link` shows this as [`E-LINK-UNSUPPORTED`](/docs/errors/link-unsupported/).

## What to try

Ask the team hub's operator to upgrade `koopla-hub`, then link again with the same code if it hasn't expired.

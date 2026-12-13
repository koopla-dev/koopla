---
title: The team hub can't take links
---

## Why it happens

The address answers as a Koopla hub, but its `koopla-hub` is from before links: it has no `/api/v1/links` and can't exchange a link code.

## What to try

The team hub's operator upgrades `koopla-hub` on it ([upgrading](/docs/upgrading/)). Then run the command again. If you run `koopla links code`, `list` or `revoke` against that hub, you are its operator.

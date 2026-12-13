---
title: The hub needs an owner
---

## Why it happens

Once a hub has an owner, it keeps one. The change would demote or remove the last owner, so the hub refused it with `409` and the code `last_owner`.

## What to try

- Make another member an owner first, then change or remove this one.
- The operator token still works as an owner if every owner is gone: see `koopla-hub --reset-operator-token`.

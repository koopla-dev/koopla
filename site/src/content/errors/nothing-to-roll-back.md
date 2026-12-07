---
title: Nothing to roll back
---

## Why it happens

`koopla rules rollback` restores the rule set that ran before the active one. This hub has never had rules applied: its active set is revision 0, the empty set it starts with. There is nothing earlier to go back to, so nothing changed.

```console
  ✕ No rules have been applied to hub.local yet
    There's no earlier set to go back to.
```

Check that you reached the hub you meant. Without `--hub`, the address comes from `KOOPLA_HUB`, then `KOOPLA_HUB` in `.env.local`, then `http://localhost:7400`. A fresh local hub has no rules even when your production hub does.

After the first apply, a rollback works and removes every rule, since the set before it was empty.

## What to try

- To roll back another hub, name it: `npx koopla rules rollback --hub https://hub.example.com`.
- To give this hub its first rules, apply them:

```console
$ npx koopla rules apply rules/
```

See [`koopla rules rollback`](/docs/cli/rules-rollback/).

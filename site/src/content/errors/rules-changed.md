---
title: Rules changed since the plan
---

## Why it happens

Every plan is made against one revision of the hub's rule set. Between the plan and your yes, someone else applied or rolled back rules, so the hub runs a newer revision. Applying the old plan could undo their change, so nothing was applied.

```console
  ✕ Someone applied other rules to hub.local after this plan
    It now runs revision 2. Nothing was applied, so this run can't undo it.
```

`koopla rules apply` and `rules rollback` never re-plan on their own, even with `--yes`. When two CI runs race, the older commit can't overwrite the newer one.

`koopla replay --against current` maps the failed calls with the active rules. The hub maps them again when an apply lands meanwhile, up to 3 times. If rules were applied each time, the replay fails with this code, and nothing is replayed.

Over the API, `PUT /api/v1/rules` answers `409` with `rules_changed` when `basedOn` isn't the active revision. The body's `revision` is the one active now. `POST /api/v1/replays` with `against: current` sends it after its 3 tries.

## What to try

Run the command again to see a new plan against what runs now:

```console
$ npx koopla rules apply rules/
```

Read the new plan before you answer: it shows what the other apply changed. After a rollback lost the race, check what runs before rolling back again. In CI, run applies one at a time, in a single concurrency group.

For a replay, run it again once the applies are done. An API client plans again with `POST /api/v1/rules/plan`, then sends `PUT /api/v1/rules` with the new `basedOn`. See [rules](/docs/rules/).

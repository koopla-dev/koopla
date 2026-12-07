---
title: Some calls can't be replayed
---

## Why it happens

`koopla replay` found failed calls it can't replay as asked. It skips them and still replays the others. Each kind of skip gets one warning, with the calls it skipped (up to 5, then `… and N more`) and the way forward. The exit code doesn't change.

| Skip                | When                                                                                                         |
| ------------------- | ------------------------------------------------------------------------------------------------------------ |
| `no_input`          | With the rules as they ran: the rule's map failed when the event arrived, so there is no input to send again |
| `rule_not_active`   | With the current rules: the active rules have no rule with that id                                           |
| `rule_not_matching` | With the current rules: the rule now listens for another event                                               |
| `map_failed`        | With the current rules: the rule's current map fails on the stored event                                     |
| `changed`           | The call moved after the plan, for example because someone else replayed it first                            |

## What to try

- **`no_input`:** fix the rule's map, apply it, then replay with the current rules. The warning prints the command:

  ```console
  $ npx koopla replay --app budget --against current
  ```

- **`rule_not_active`** or **`rule_not_matching`:** replay with the rules as they ran, the default, by leaving out `--against current`.
- **`map_failed`:** the warning names the failing field, such as `$.total: must be a number`. Fix the map, apply it with [`koopla rules apply`](/docs/cli/rules-apply/), then replay again.
- **`changed`:** nothing to do.

With `--json`, each warning carries `skip`, `rule` and the skipped `calls`. See [`koopla replay`](/docs/cli/replay/).

`koopla links list` shows the local hubs linked to the team hub, each with its apps there and how many are connected. You run it as the team hub's operator.

## Examples

```console
$ koopla links list --hub https://hub.team.dev

  Links on hub.team.dev  2

  ● ada    1 of 2 apps connected · last used just now · kpl_hub_3f9a…
    ada-budget-sync · ada-notes
  ○ bo     0 apps · last used 3 hours ago · kpl_hub_81c2…
    no apps shared yet

Revoke one with koopla links revoke <name>
```

Each link shows its token's prefix, to match it with the audit log. Links are sorted by name. With none, it says `✓ No links on hub.team.dev`.

### Exit codes

| Code | When                                                                                                                            |
| ---- | ------------------------------------------------------------------------------------------------------------------------------- |
| 0    | Listed, or there are none                                                                                                       |
| 1    | The hub is older than links ([`E-LINK-UNSUPPORTED`](/docs/errors/link-unsupported/)), or the operator token is missing or wrong |
| 3    | The hub can't be reached                                                                                                        |

### JSON

With `--json`: the `hub` and its `links`, each with its `name`, `token_id`, `prefix`, `created_at`, `last_used_at` (`null` when never used), its `apps` on the hub and how many are `connected`.

```json
{
  "ok": true,
  "hub": "https://hub.team.dev",
  "links": [
    {
      "name": "ada",
      "token_id": "tok_3f9a3f9a3f9a3f9a",
      "prefix": "kpl_hub_3f9a",
      "created_at": "2026-12-12T06:14:03.000Z",
      "last_used_at": "2026-12-12T11:13:43.000Z",
      "apps": ["ada-budget-sync", "ada-notes"],
      "connected": 1
    }
  ],
  "warnings": [],
  "next": []
}
```

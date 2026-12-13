`koopla links revoke` unlinks someone's local hub from the team hub, as its operator. The link's token stops working and its apps go offline; the team hub keeps them, and the rules that name them, and holds their calls until the name links again with a new code.

## Examples

```console
$ koopla links revoke ada --hub https://hub.team.dev

› Revoke ada's link on hub.team.dev? Its 2 apps go offline (y/N) yes

✓ Revoked ada's link on hub.team.dev  2 apps offline

  hub.team.dev keeps ada-budget-sync and ada-notes, and holds their calls.
  To link ada again: koopla links code ada
```

The question defaults to No; `--yes` answers it. A name that had a link that is no longer active says `✓ ada isn't linked · nothing to revoke`, without asking. A name the hub never had is [`E-LINK-NOT-FOUND`](/docs/errors/link-not-found/). The local hub sees the revoke and stops trying ([`W-LINK-REVOKED`](/docs/errors/link-revoked/)).

### Exit codes

| Code | When                                                                                                                                                  |
| ---- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| 0    | Revoked, declined, or nothing to revoke                                                                                                               |
| 1    | [`E-LINK-NOT-FOUND`](/docs/errors/link-not-found/), [`E-LINK-UNSUPPORTED`](/docs/errors/link-unsupported/), or the operator token is missing or wrong |
| 2    | The name isn't a link name, or no terminal to ask in and no `--yes`                                                                                   |
| 3    | The hub can't be reached                                                                                                                              |

### JSON

With `--json`: the `hub`, the `link`, whether it was `revoked`, and the `apps` that went offline. `revoked` is `false` when there was nothing to revoke.

```json
{
  "ok": true,
  "hub": "https://hub.team.dev",
  "link": "ada",
  "revoked": true,
  "apps": ["ada-budget-sync", "ada-notes"],
  "warnings": [],
  "next": []
}
```

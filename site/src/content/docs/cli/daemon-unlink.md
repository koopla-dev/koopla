`koopla daemon unlink` undoes the local hub's link to the team hub. The local hub first sends the events still waiting, then closes the link and revokes its token on the team hub. The team hub keeps your shared apps and holds their calls until a local hub links as that name again, with a new link code.

## Examples

```console
$ koopla daemon unlink

› Unlink from hub.team.dev? Linking again takes a new link code (y/N) yes

✓ Unlinked from hub.team.dev  ada · sent 3 waiting events · revoked the link

  hub.team.dev holds calls for ada-budget-sync and ada-notes until this local
  hub links again.
```

The question defaults to No; `--yes` answers it. When there is no link, it says `✓ Not linked to a team hub · nothing to unlink`. When the team hub had already revoked the link, it clears that state without asking.

When the team hub can't be reached, it stops with [`E-LINK-UNREACHABLE`](/docs/errors/link-unreachable/) and changes nothing. `--force` unlinks this machine anyway: the waiting events are dropped, and [`W-LINK-FORCED`](/docs/errors/link-forced/) says the link's token stays valid on the team hub until its operator runs `koopla links revoke`.

### Exit codes

| Code | When                                                                                                                 |
| ---- | -------------------------------------------------------------------------------------------------------------------- |
| 0    | Unlinked, declined, or nothing to unlink                                                                             |
| 1    | [`E-DAEMON-NOT-RUNNING`](/docs/errors/daemon-not-running/) or [`E-LINK-UNREACHABLE`](/docs/errors/link-unreachable/) |
| 2    | No terminal to ask in and no `--yes`                                                                                 |

### JSON

With `--json`: `change` (`unlinked`, or `null` when nothing changed), `forced`, `hub`, `link`, and how many waiting events were `sent` or `dropped`.

```json
{
  "ok": true,
  "change": "unlinked",
  "forced": false,
  "hub": "https://hub.team.dev",
  "link": "ada",
  "sent": 3,
  "dropped": 0,
  "warnings": [],
  "next": []
}
```

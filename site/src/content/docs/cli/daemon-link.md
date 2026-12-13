`koopla daemon link` links the local hub on this machine to a team hub, so the apps you choose take part in the team's shared rules. The local hub makes the link and keeps its token; the CLI never sees it. Run it again without `--code` to change which apps you share. [Linking to a team hub](/docs/team-hub-link/) covers both sides.

## Examples

```console
$ koopla daemon link https://hub.team.dev --code KPL-7Q4-M2X --app notes

✓ Linked to hub.team.dev as ada  in 1.4s

  Shared apps
    ● notes    as ada-notes

Shared rules call this app ada-notes · koopla.dev/docs/team-hub-link
```

In a terminal, it asks for the link code when `--code` is missing, and which apps to share when `--app` is missing. Nothing is chosen for you the first time; when you're already linked, the apps you share start selected. Without a terminal, both flags are needed. `--yes` answers neither.

It waits up to 15 seconds for the link to connect. When it hasn't, it says so with [`W-LINK-RECONNECTING`](/docs/errors/link-reconnecting/) and still exits 0: the local hub keeps trying.

Changing the apps prints `✓ Updated the apps shared with hub.team.dev`, with what was added and removed. The team hub holds calls for an app you stop sharing until you share it again.

### Exit codes

| Code | When                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| ---- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 0    | Linked, the apps changed, or nothing to change                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| 1    | [`E-DAEMON-NOT-RUNNING`](/docs/errors/daemon-not-running/), [`E-LINK-CODE`](/docs/errors/link-code/), [`E-LINK-UNREACHABLE`](/docs/errors/link-unreachable/), [`E-LINK-UNSUPPORTED`](/docs/errors/link-unsupported/), [`E-LINK-OTHER-HUB`](/docs/errors/link-other-hub/), [`E-LINK-INSECURE-URL`](/docs/errors/link-insecure-url/), [`E-LINK-APP-UNKNOWN`](/docs/errors/link-app-unknown/), [`E-LINK-APP-ID-TOO-LONG`](/docs/errors/link-app-id-too-long/), or the team hub's limit on tries |
| 2    | A bad address or code, more than 32 apps, or a question with no terminal to ask in                                                                                                                                                                                                                                                                                                                                                                                                           |

### JSON

With `--json`: `change` (`linked` for a first link or a new code, `apps_changed`, or `null`), the `added` and `removed` local ids, and `link`, the link as [`koopla daemon status`](/docs/cli/daemon-status/) gives it.

```json
{
  "ok": true,
  "change": "linked",
  "added": ["notes"],
  "removed": [],
  "link": {
    "state": "linked",
    "since": "2026-12-12T09:14:03.120Z",
    "hub": "https://hub.team.dev",
    "link": "ada",
    "apps": [
      { "app": "notes", "as": "ada-notes", "online": true, "session": true }
    ],
    "outbox": { "waiting": 0, "failed": 0 },
    "reason": null,
    "error": null,
    "retry_at": null
  },
  "warnings": [],
  "next": []
}
```

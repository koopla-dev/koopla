`koopla daemon status` says whether the local hub runs, what starts it at login and where its files are. It changes nothing, so scripts can call it at any time.

## Examples

```console
$ koopla daemon status

● The local hub is running · koopla-hub 0.2.0 · pid 4242

    url     http://localhost:7400
    login   starts it · LaunchAgent dev.koopla.hub
    home    ~/Library/Application Support/Koopla
    log     ~/Library/Application Support/Koopla/hub.log
    token   ~/Library/Application Support/Koopla/operator-token
```

When it doesn't run, the first line says `The local hub isn't running`, then whether it starts at the next login (`the next login can't start it` when the entry's binary is gone), and the Next block offers `koopla daemon start`. When the login entry runs a `koopla-hub` that is no longer there, it warns with [`W-DAEMON-BINARY-MISSING`](/docs/errors/daemon-binary-missing/).

While the hub runs, a block after its facts says whether it's linked to a team hub ([`koopla daemon link`](/docs/cli/daemon-link/)): `● Linked to hub.team.dev as ada`, `○ Reconnecting to hub.team.dev`, with why and the next try, or `○ Not linked to a team hub`. A linked hub lists its shared apps and how many events wait to send. When the team hub revoked the link, it warns with [`W-LINK-REVOKED`](/docs/errors/link-revoked/).

### Exit codes

`koopla daemon status` exits 0 whether or not the hub runs; read `running` from `--json`. It exits 2 for a bad flag or `KOOPLA_HOME`.

### JSON

With `--json`: `running`, `change` (`null`), `url`, `pid`, `version` and `started_at` (each `null` when it doesn't run), `home`, `log`, `operator_token`, `autostart`, `dashboard` and `link` (the link to a team hub, `null` when the hub doesn't run or has none to report), as in [`koopla daemon start`](/docs/cli/daemon-start/).

```json
{
  "ok": true,
  "running": false,
  "change": null,
  "url": null,
  "pid": null,
  "version": null,
  "started_at": null,
  "home": "/Users/ada/Library/Application Support/Koopla",
  "log": "/Users/ada/Library/Application Support/Koopla/hub.log",
  "operator_token": "/Users/ada/Library/Application Support/Koopla/operator-token",
  "autostart": {
    "kind": "launchd",
    "entry": "/Users/ada/Library/LaunchAgents/dev.koopla.hub.plist",
    "installed": false,
    "binary": null
  },
  "dashboard": null,
  "link": null,
  "warnings": [],
  "next": ["koopla daemon start"]
}
```

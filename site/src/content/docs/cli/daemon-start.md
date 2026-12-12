`koopla daemon start` runs a hub on this machine for you alone, now and at every login. It is the local daemon: `koopla-hub` serving `http://localhost:7400`, the address every SDK and the CLI try first, with its database, operator token and log in one folder. Run it once; afterwards it starts when you sign in, and runs until you stop it. See [Local daemon](/docs/local-daemon/) for the whole picture.

The CLI doesn't ship the hub. It looks for `koopla-hub` in `--bin`, then `KOOPLA_HUB_BIN`, then the `PATH`, then `~/.local/bin`, where the install script puts it. It writes a login entry for your OS user and starts the hub through it:

| OS      | Login entry                                                         |
| ------- | ------------------------------------------------------------------- |
| macOS   | LaunchAgent `~/Library/LaunchAgents/dev.koopla.hub.plist`           |
| Linux   | systemd user unit `~/.config/systemd/user/koopla-hub.service`       |
| Windows | `KooplaHub` in `HKCU\Software\Microsoft\Windows\CurrentVersion\Run` |

None of them needs admin rights. Running it again is safe: it changes nothing when the hub already runs as it should, and restarts it when the binary, its version or the entry changed.

## Examples

Start the local hub:

```console
$ koopla daemon start
```

Start a hub you built yourself:

```console
$ koopla daemon start --bin ./bin/koopla-hub
```

Keep the hub's files somewhere else. `KOOPLA_HOME` must be a full path, and `start`, `stop` and `status` must all see the same one:

```console
$ KOOPLA_HOME=/srv/koopla koopla daemon start
```

## What it prints

```console
$ koopla daemon start

✓ Started the local hub · koopla-hub 0.2.0 · pid 4242

    url     http://localhost:7400
    login   starts it · LaunchAgent dev.koopla.hub
    home    ~/Library/Application Support/Koopla
    log     ~/Library/Application Support/Koopla/hub.log
    token   ~/Library/Application Support/Koopla/operator-token

┃ Next
┃ 1  Pair an app                     koopla pair
┃ 2  Sign in with the token file     http://localhost:7400
```

The first line says `Restarted the local hub` when it replaced a running one, and `The local hub is already running` when nothing changed. The operator token is in the `token` file: paste it into the dashboard to sign in. `koopla pair`, `rules apply`, `replay` and `audit verify` read it from there themselves.

On Linux without a systemd user manager, as in some containers, the hub runs but won't start at the next login, and the command warns with [`W-NO-AUTOSTART`](/docs/errors/no-autostart/).

### Exit codes

| Code | When                                                                                         |
| ---- | -------------------------------------------------------------------------------------------- |
| 0    | The hub runs                                                                                 |
| 1    | No usable `koopla-hub`, the port is taken, the OS refused the entry, or the hub didn't start |
| 2    | A bad flag, `--bin` or `KOOPLA_HOME`                                                         |

### JSON

With `--json`: `running`, `change` (`started`, `restarted` or `unchanged`), `url`, `pid`, `version`, `started_at`, `home`, `log`, `operator_token` (the file's path, never the token), `autostart` (`kind`: `launchd`, `systemd`, `run-key` or `null`; `entry`, `installed` and the `binary` it runs) and `dashboard`.

```json
{
  "ok": true,
  "running": true,
  "change": "started",
  "url": "http://localhost:7400",
  "pid": 4242,
  "version": "0.2.0",
  "started_at": "2026-12-12T09:14:03.120Z",
  "home": "/Users/ada/Library/Application Support/Koopla",
  "log": "/Users/ada/Library/Application Support/Koopla/hub.log",
  "operator_token": "/Users/ada/Library/Application Support/Koopla/operator-token",
  "autostart": {
    "kind": "launchd",
    "entry": "/Users/ada/Library/LaunchAgents/dev.koopla.hub.plist",
    "installed": true,
    "binary": "/Users/ada/.local/bin/koopla-hub"
  },
  "dashboard": "http://localhost:7400",
  "warnings": [],
  "next": ["koopla pair", "http://localhost:7400"]
}
```

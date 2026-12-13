---
title: Local daemon
description: Run a hub on your own machine that starts at every login, so your apps always have one to join. Pairing needs no code, and the operator's commands need no token.
---

The local daemon is a hub for you alone, on your own machine. `koopla daemon start` runs `koopla-hub` at `http://localhost:7400`, the address every SDK and the CLI try first, and has your OS start it again at every login. Apps you pair with it keep working after a restart, with no terminal left open.

It is the same `koopla-hub` as any other, in a single-user mode: it serves only this machine, keeps its database, operator token and log in one folder, and makes the operator token itself. To share a hub with a team, run one on a server instead ([Self-hosting](/docs/self-hosting/)), and link the local hub to it to take part in the team's shared rules ([Linking to a team hub](/docs/team-hub-link/)).

## Install it

The CLI doesn't include the hub. On macOS and Linux, the install script puts `koopla-hub` in `~/.local/bin`:

```console
$ curl -fsSL https://koopla.dev/install.sh | sh
```

On Windows, download `koopla-hub` from the [releases](https://github.com/koopla-dev/koopla/releases) and put it on your `Path`.

## Start it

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

Run it once. It looks for `koopla-hub` in `--bin`, `KOOPLA_HUB_BIN`, the `PATH`, then `~/.local/bin`, and warns when the hub and the CLI are different versions. Running it again is safe: it changes nothing when the hub already runs as it should, and restarts it on a new binary or version. [`koopla daemon start`](/docs/cli/daemon-start/) has every flag and output.

To sign in to the dashboard, paste the token from the `token` file.

## What starts it at login

Each OS has its own way to start a program when you sign in. None needs admin rights, and each is per user:

| OS      | Login entry                                                                   | After a crash                       |
| ------- | ----------------------------------------------------------------------------- | ----------------------------------- |
| macOS   | a LaunchAgent, `~/Library/LaunchAgents/dev.koopla.hub.plist`                  | launchd starts it again             |
| Linux   | a systemd user unit, `~/.config/systemd/user/koopla-hub.service`              | systemd starts it again after 10 s  |
| Windows | the `KooplaHub` value in `HKCU\Software\Microsoft\Windows\CurrentVersion\Run` | it starts again at the next sign-in |

On Linux, the unit starts with your first session. To keep it running while you are signed out, as on a machine you reach over SSH, turn on lingering once with `loginctl enable-linger "$USER"`. Without a systemd user manager, as in some containers and in WSL without systemd, the hub runs but won't start at the next login: [`W-NO-AUTOSTART`](/docs/errors/no-autostart/).

## Pair apps with no code

On the local daemon, `koopla pair` makes the pairing code itself:

```console
$ npx koopla pair

› Hub address (found the local hub on localhost:7400) http://localhost:7400
✓ Made a code on the local hub · single use, now spent
✓ Published notes@0.3.0  1 action · 0 events
```

`.env.local` gets `KOOPLA_TOKEN` and no `KOOPLA_HUB`, because the SDK tries `http://localhost:7400` first. `--code` still wins when you give one.

## Run the operator's commands with no token

`koopla rules apply`, `rules rollback`, `rules pull`, `koopla replay` and `koopla audit verify` act as the hub's operator. On the local daemon, they read the operator token from its `operator-token` file, so you don't set `KOOPLA_OPERATOR_TOKEN`. A `KOOPLA_OPERATOR_TOKEN` in the environment or `.env.local` still comes first, and the file is used only for the daemon's own address, never sent to another hub.

```console
$ npx koopla rules apply rules/
```

Whoever can read the home folder holds the operator token, as with `~/.ssh`. Another user on the machine can reach port 7400, but has no token, and pairing needs one.

## The home folder

| OS      | Folder                                           |
| ------- | ------------------------------------------------ |
| macOS   | `~/Library/Application Support/Koopla`           |
| Linux   | `$XDG_CONFIG_HOME/koopla`, or `~/.config/koopla` |
| Windows | `%LOCALAPPDATA%\Koopla`                          |

`KOOPLA_HOME` replaces it on every OS. It must be a full path, and `koopla daemon start`, `stop` and `status` must all see the same one.

The hub keeps these files there, readable only by you:

- `hub.db`: the database
- `hub.db.key`: the key that seals MCP servers' bearer tokens ([Self-hosting](/docs/self-hosting/#the-sealing-key))
- `operator-token`: the operator token, renewed when it is missing or the hub doesn't accept it
- `hub.json`: the running hub's pid, address, version and start time, removed when it stops
- `hub.log`: its log, rotated at 10 MiB to `hub.log.1`
- `hub.lock`: so only one hub uses the folder at a time

To see where they are and whether the hub runs, use [`koopla daemon status`](/docs/cli/daemon-status/).

## Stop it

```console
$ koopla daemon stop

✓ Stopped the local hub · it won't start at login
```

It stops the hub and removes the login entry. The home folder stays, so `koopla daemon start` brings back the same apps, rules and history.

To remove it for good, stop it, then delete the home folder and `koopla-hub`.

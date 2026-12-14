# ADR-0032: The local daemon: the hub's single-user mode, starting at login on each OS, finding it, and `koopla daemon`

- **Status:** Accepted
- **Date:** 2026-12-12
- **Issue:** BORG-421

## Context

BORG-421 puts a small hub on a developer's machine, so local and desktop apps can work together without a server:

- `koopla daemon start`, `stop` and `status`, and the hub starts at login on macOS, Windows and Linux
- the same hub binary in a single-user mode, with its data in the user's config folder
- local apps find it by themselves, and `koopla pair` uses it by default
- an optional link to a team hub, so local apps can take part in shared rules

It is done when two local apps connect through the daemon on all three platforms after a reboot, with no manual setup.

**The PM decided on the issue:**

- **"After a reboot on all three platforms"** is a CI matrix on macOS, Linux and Windows. Each job installs the login entry, starts the daemon the way the OS does at login, and connects two fixture apps through it. On macOS, QA also checks the LaunchAgent on a real Mac.
- **The team-hub link** is split into a follow-up issue if this ADR shows that it can ship on its own (§8).
- **`koopla daemon`'s output is CLI UX,** so the Designer reviews it on the PR before QA.

**What is already fixed elsewhere:**

- **[ADR-0005](0005-hub-core-storage-and-registry-api.md), [ADR-0007 §3](0007-hub-authentication-pairing-tokens-and-scopes.md#3-the-operator):** `koopla-hub` takes `--listen` (default `127.0.0.1:7400`) and `--db` (default `./koopla-hub.db`). On its first start it creates the operator token and prints it once to stderr. A secret never appears in a log line. `--reset-operator-token` works while the hub runs.
- **[ADR-0011 §3](0011-js-sdk-public-api.md#3-configuration):** the SDK's hub is `KOOPLA_HUB`, then `http://localhost:7400`. It never reads files.
- **[ADR-0016 §2](0016-koopla-pair-finding-the-hub-contract-check-and-the-token.md#2-finding-the-hub):** `pair` probes `--hub`, `KOOPLA_HUB` from the environment, then from `.env.local`, then `http://localhost:7400`. It writes `KOOPLA_HUB` to `.env.local` only when the hub isn't that default.
- **[ADR-0017 §2](0017-koopla-rules-apply-rollback-audit-and-last-ran.md):** the operator's commands take the token from `KOOPLA_OPERATOR_TOKEN`, in the environment or `.env.local`, never from a flag (`cli/src/operator.ts`).
- **[ADR-0013 §7](0013-delivery-retries-idempotency-and-the-offline-queue.md):** "One hub process owns its database." A crash loses no delivery, and `fill` resolves orphaned attempts on the next start.
- **[ADR-0029](0029-release-pipeline-artefacts-signing-dry-runs-and-notes.md):** the hub ships as six archives, an image and `install.sh`, which installs `~/.local/bin/koopla-hub`. The CLI ships on npm as `koopla`. Its options left "`koopla hub start` in the CLI, wrapping the hub binary" for later: "The CLI would have to find or download the binary."
- **[ADR-0031](0031-websocket-transport-sessions-offline-hold-and-sdk.md):** desktop apps open a WebSocket to their hub. While a desktop app is closed, the hub holds its calls. "The local daemon can hold sessions for the apps on a machine with their own tokens."
- **[ADR-0006](0006-cli-structure-output-kit-and-errors.md):** a command runs programs only through `ctx.exec`, prints only through the kit and never prints a secret. Only `main.ts` touches `process`.
- **The designs:** no artboard shows `koopla daemon`. The help board's Hub group lists `hub start  Run a hub on this machine`, which "Known issues in the canvas" already asks to drop.

**Not decided here:** the team-hub link (§8, follow-up BORG-524), the Python SDK (BORG-422) and `koopla dev` (BORG-423). The last two find the daemon the way §7 says.

## Decision

### 1. Two halves

The hub learns a **single-user mode** and nothing about operating systems. The CLI learns the **lifecycle**: where the hub's home is, which binary runs, the login entry, start, stop and status. The login entry runs the hub binary directly, so starting at login needs neither Node nor the CLI.

```mermaid
flowchart LR
  cli["koopla daemon start"] -- "writes" --> entry["login entry<br/>LaunchAgent · systemd user unit · Run key"]
  entry -- "at login, runs" --> hub["koopla-hub --home &lt;home&gt;"]
  cli -- "starts now through the OS" --> hub
  hub -- "writes" --> home["&lt;home&gt;: hub.db, operator-token, hub.json, hub.log"]
  pair["koopla pair, rules apply"] -- "reads hub.json, operator-token" --> home
  pair -- "localhost:7400" --> hub
  sdk["apps (SDK)"] -- "localhost:7400, the default" --> hub
```

**What changes, by package:**

```text
spec/
└── hub-api.schema.json        + LocalHub, the hub.json a hub with a home writes (§2)

hub/cmd/koopla-hub/            --home (§2); home.go, lock_{unix,windows}.go, console_{windows,other}.go
                               golang.org/x/sys becomes a direct dependency (the lock)

cli/src/
├── host.ts, main.ts           Host gains platform, homedir, uid, spawnDetached and kill (§6)
├── daemon/                    new: the home, the binary, the login entries, the state, "is it the daemon" (§3–§5, §7)
├── commands/daemon/           new: daemon start, stop, status (§6)
├── commands/pair/             the daemon as a source, and the code it makes (§7)
├── operator.ts                the daemon's operator token as a third source (§7)
└── kit/codes.ts               the new codes (§6)

e2e/                           test/daemon.test.ts and fixtures/daemon/ (§9)
.github/workflows/daemon.yml   new: the three-OS matrix (§9)
site/                          docs/local-daemon.md (§10)
```

No change to `core`, `domain`, the store or the HTTP API. The daemon is the hub, unchanged, started in a different way.

### 2. The hub's single-user mode: `--home <dir>`

`koopla-hub --home <dir>` keeps everything in one folder, for one OS user:

```text
<dir>/                 created 0700 when missing
├── hub.db             the database (and its -wal and -shm)
├── hub.db.key         the sealing key of ADR-0030 §3, 0600: --sealing-key-file's default, from hub.db's path
├── operator-token     the operator token and a newline, 0600
├── hub.json           LocalHub: this process, while it serves
├── hub.lock           held while a hub serves this home
└── hub.log, hub.log.1 the log
```

| Concern                  | Without `--home` (unchanged)                             | With `--home`                                                                                                                  |
| ------------------------ | -------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| Database                 | `--db`, default `./koopla-hub.db`                        | `<dir>/hub.db`. `--db` with `--home` exits 2                                                                                   |
| Listen address           | `--listen`, any address                                  | `--listen` must be loopback (`127.0.0.0/8`, `[::1]`, `localhost`), else exit 2. Default `127.0.0.1:7400`                       |
| Operator token           | printed once to stderr                                   | written to `operator-token`, never printed. Stderr and the log say only its path                                               |
| `--reset-operator-token` | prints the new token                                     | rewrites `operator-token` and prints its path. Still works while the hub runs                                                  |
| One process per store    | not enforced                                             | an exclusive lock on `hub.lock`. A second hub on the same home exits 1, naming the pid in `hub.json`                           |
| State                    | none                                                     | `hub.json`, written atomically once the listener is bound, removed after a clean shutdown                                      |
| Sealing key (ADR-0030)   | read or created before the store opens, logged to stderr | read or created in the home once the log is open, so stderr keeps its one line. `--sealing-key-file` still replaces it         |
| Log                      | `slog` to stderr                                         | `slog` to `hub.log`, appended. One line on stderr says where. `debug.SetCrashOutput` sends panics to the same file             |
| Windows console          | n/a                                                      | when the console belongs to this process alone (the login entry made it), the hub calls `FreeConsole`, which closes the window |

- **Loopback only.** A single-user hub serves the person at the keyboard. On a network, it would offer a hub over plain HTTP whose operator is whoever is signed in to the laptop. Someone who wants a shared hub runs a normal one.
- **The operator token file is the operator's credential.** At each start, before listening:
  - no operator token in the store: `EnsureOperator` creates one, and the hub writes the file
  - the file authenticates as the operator (`Access.Authenticate`): nothing changes
  - the file is missing or doesn't authenticate: `ResetOperator`, then the hub writes the file and logs `operator token renewed` with the reason, never the token

  So a deleted file or a copied database repairs itself at the next start, with no manual step. The renewal signs out dashboard sessions, as any reset does (ADR-0007 §3).

- **The lock** is `flock(LOCK_EX|LOCK_NB)` on Unix and `LockFileEx` with `LOCKFILE_FAIL_IMMEDIATELY` on Windows, through `golang.org/x/sys`. The OS drops it when the process dies, so a crash never leaves a stale lock. It is taken before the store opens, so ADR-0013's "one hub process owns its database" holds. `--reset-operator-token` doesn't take it, as ADR-0007 §3 requires.
- **The log rotates at start:** when `hub.log` is 10 MiB or more, it becomes `hub.log.1`, replacing the older one. The daemon logs little: starts, sessions and failures.
- **`LocalHub`** is a new definition in `hub-api.schema.json`, because the hub writes it and the CLI reads it. Its key order is fixed, and every key is required:

  ```json
  {
    "pid": 4242,
    "url": "http://127.0.0.1:7400",
    "version": "0.2.0",
    "startedAt": "2026-12-12T09:14:03.120Z"
  }
  ```

  `url` is `http://` and the bound address. The hub's tests check what it writes with `validate.HubAPI("LocalHub", …)`, and the CLI reads it with `checkHubAPI("LocalHub", …)`. This is a hub contract that changes no document schema, so it goes into spec 0.1 in place (ADR-0031 §8).

- **The files are hub process concerns,** so they live in `cmd/koopla-hub` beside the flags, in `home.go`. `serve` takes where the operator token goes and where the log goes, so the path without `--home` doesn't change.

### 3. The home folder

Only the CLI decides where the home is. It passes it to the hub on every start, so the hub has no default and there is one implementation of the rule.

| Platform | Home                                                                           |
| -------- | ------------------------------------------------------------------------------ |
| macOS    | `~/Library/Application Support/Koopla`                                         |
| Linux    | `$XDG_CONFIG_HOME/koopla` when it is an absolute path, else `~/.config/koopla` |
| Windows  | `%LOCALAPPDATA%\Koopla`, else `%USERPROFILE%\AppData\Local\Koopla`             |

- `KOOPLA_HOME`, when set, replaces it on every platform. It must be absolute, or `E-BAD-ARGUMENT` names the variable. Tests and CI use it. Nothing else does.
- **Windows uses Local, not Roaming,** `AppData`. A roaming profile would copy a live SQLite database at every sign-in and sign-out. macOS and Linux use the folder Go's `os.UserConfigDir` returns, which is the issue's "config folder".
- `cli/src/daemon/home.ts` is pure: it takes the platform, the environment and the home directory, and a table test covers every row.

### 4. Finding the hub binary

The CLI doesn't ship the hub. `koopla daemon start` looks for it, in order:

1. `--bin <path>`
2. `KOOPLA_HUB_BIN`
3. `koopla-hub` on the `PATH`, with `PATHEXT` on Windows
4. `~/.local/bin/koopla-hub`, where `install.sh` puts it, which may not be on the `PATH` yet

- The first one found is the answer. It runs `<bin> --version`, which must print `koopla-hub <version>` within 5 seconds. If not, `E-HUB-BINARY-INVALID`.
- Nothing found is `E-HUB-BINARY-MISSING`. Its tries are `curl -fsSL https://koopla.dev/install.sh | sh` on macOS and Linux, and the release download on Windows, then `--bin`.
- **The absolute path goes into the login entry** as found, without resolving symlinks, so a package manager that swaps a symlink on upgrade keeps working.
- **`W-VERSION-SKEW`** when the binary's version isn't the CLI's. Both ship in lockstep (ADR-0029 §2), but `install.sh` and npm update them separately. `dev` and `0.0.0-…` builds never warn.

### 5. Starting at login, by OS

One login entry per OS user, with fixed names. Every entry runs `<bin> --home <home> --listen 127.0.0.1:7400`.

|                  | macOS                                                     | Linux                                                                                           | Windows                                                                 |
| ---------------- | --------------------------------------------------------- | ----------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| Entry            | LaunchAgent `~/Library/LaunchAgents/dev.koopla.hub.plist` | systemd user unit `koopla-hub.service` in `$XDG_CONFIG_HOME/systemd/user` (default `~/.config`) | `HKCU\Software\Microsoft\Windows\CurrentVersion\Run`, value `KooplaHub` |
| At login         | `RunAtLoad`                                               | `WantedBy=default.target`, enabled                                                              | Explorer runs the value                                                 |
| After a crash    | `KeepAlive` `{SuccessfulExit: false}`, every 10 s         | `Restart=on-failure`, `RestartSec=10`                                                           | not restarted                                                           |
| Start now        | `launchctl bootout`, then `bootstrap gui/<uid> <plist>`   | `daemon-reload`, `enable`, `restart`                                                            | `spawnDetached`, hidden, no shell                                       |
| Stop             | `launchctl bootout gui/<uid>/dev.koopla.hub` (SIGTERM)    | `disable --now` (SIGTERM), delete, `daemon-reload`                                              | delete the value, then stop the pid from `hub.json`                     |
| Is it installed? | the plist exists and `launchctl print` finds the label    | `is-enabled`                                                                                    | the value exists                                                        |
| Admin rights     | no                                                        | no                                                                                              | no                                                                      |

**macOS.** The plist holds `Label`, `ProgramArguments` as an array (so a space in `Application Support` needs no quoting), `RunAtLoad`, `KeepAlive` and `ProcessType` `Background`. Strings are XML-escaped. `bootout` before `bootstrap` makes a start idempotent, because `bootstrap` fails on a loaded label. Without an Aqua session (SSH, some CI), there is no `gui/<uid>` domain, and the CLI uses `user/<uid>`. macOS shows its "Background item added" notice the first time, and lists the item in Login Items, where the user can turn it off.

**Linux.** `ExecStart` quotes each argument with `"`, escapes `\` and `"`, and doubles `%`, as systemd requires. A user unit starts with the user's first session and stops with the last. The CLI checks for a user manager with `systemctl --user show-environment`. Without one (no systemd, WSL without systemd, a container), `start` runs the hub with `spawnDetached`, warns `W-NO-AUTOSTART` and writes no entry. `stop` then sends SIGTERM to the pid in `hub.json`.

**Windows.**

- **The Run key** is per user, needs no admin, and shows in Settings › Apps › Startup, where the user can turn it off. The value is the command line, each path in `"`, parsed by `CommandLineToArgvW` rules. The home never ends in `\`, so a closing quote is never escaped. A new user profile may have no Run key yet: `start` makes it first, only when `Test-Path` says it is missing, since `New-Item -Force` on a key that exists drops the user's other startup values. Each script that can fail stops at its first error and prints its message as one line, which the error carries.
- **Every registry and process call goes through `powershell.exe -NoProfile -NonInteractive -EncodedCommand <base64 UTF-16LE>`.** The CLI's `exec` uses a shell on Windows, and `cmd.exe` would re-split quoted paths. An encoded script crosses it as one plain argument, and single quotes inside it are doubled. The scripts are pure functions with golden tests.
- **At login,** a console program gets a console window. The hub frees it at once (§2), so the window flashes and closes. `koopla daemon start` spawns it hidden, so a start from the CLI shows nothing.
- **Stopping is a hard stop.** A detached process has no console to receive Ctrl-Break, and Windows has no SIGTERM. The CLI reads the pid from `hub.json` and stops it with `Stop-Process -Force` only if `(Get-Process -Id <pid>).Path` is the entry's binary, so a reused pid is never killed. The hub already survives this by design: sign-out and power loss do the same (ADR-0013 §7). A call in flight then ends as ADR-0013's orphan rules say, and desktop apps reconnect.

`cli/src/daemon/entries/` holds one module per OS: a pure `plan(bin, home)` that returns the entry's content and its commands, and the steps that run them through `ctx.exec` and the Host. Golden files pin each entry.

### 6. `koopla daemon start`, `stop` and `status`

Three subcommands in the Hub group of `koopla --help`, following ADR-0006 §9. Each says what the daemon is doing now, so each can be run twice.

**`start`** means "running now, and at every login". It installs the entry and starts the hub. Its only flag is `--bin`.

1. The platform must be `darwin`, `linux` or `win32`, else `E-PLATFORM-UNSUPPORTED`.
2. Resolve the home (§3) and the binary (§4).
3. Check port 7400. If the daemon is there (§7), go on. If refused, go on. If something answers as a hub, that is `E-PORT-IN-USE` with `details.kind` `hub`, whose tries are "use it: `koopla pair` finds it" and "stop it first". Anything else is `E-PORT-IN-USE` with `kind` `other`.
4. If the daemon is running from an entry that equals the plan, with the binary's version, nothing changes: `change` is `unchanged`.
5. Otherwise, write the entry and start or restart through the OS (§5): `change` is `started` or `restarted`. A new binary on disk is picked up this way.
6. Wait up to 15 seconds until `hub.json` names a live pid and `localhost:7400` answers the ADR-0016 probe as a hub. If not, `E-DAEMON-START-FAILED`, whose details name `hub.log`.

**`stop`** means "not running, and not at the next login". It stops the hub and removes the entry. Not running and not installed is success, with `change` `unchanged`. If the process is still alive after 10 seconds, `E-DAEMON-STOP-FAILED`.

**`status`** reads the entry, `hub.json` and the probe, and changes nothing. It exits 0 whether the daemon runs or not, and `--json` has `running`. It warns `W-DAEMON-BINARY-MISSING` when the entry names a binary that is no longer there, because the next login would fail.

**The result,** one shape for all three (`--json`, snake_case as in `PairResult`):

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
  "next": []
}
```

- `change` is `started`, `restarted`, `stopped` or `unchanged`, and `null` for `status`. `autostart.kind` is `launchd`, `systemd`, `run-key` or `null` (no autostart). `operator_token` is the file's path. The secret is never printed (ADR-0006 §6).
- The pretty output is a header, result lines and a Next block, in the style guide's patterns (`cli/OUTPUT.md`). After a start, Next names `koopla pair` and the dashboard with where its sign-in token is. The words live in `commands/daemon/copy.ts`. There is no artboard: the Designer reviews the snapshots on the PR (the PM's decision).

| Code                      | Exit | When                                                                                |
| ------------------------- | ---- | ----------------------------------------------------------------------------------- |
| `E-PLATFORM-UNSUPPORTED`  | 1    | not macOS, Linux or Windows                                                         |
| `E-HUB-BINARY-MISSING`    | 1    | no `koopla-hub` found (§4)                                                          |
| `E-HUB-BINARY-INVALID`    | 1    | the file found isn't a hub: `--version` failed, timed out or printed something else |
| `E-PORT-IN-USE`           | 1    | port 7400 is taken by another hub or another program (`details.kind`)               |
| `E-DAEMON-START-FAILED`   | 1    | the hub didn't answer within 15 s. `details.log` names the log                      |
| `E-DAEMON-STOP-FAILED`    | 1    | the hub was still alive 10 s after the stop                                         |
| `W-NO-AUTOSTART`          | n/a  | Linux without a systemd user manager: running now, not at the next login            |
| `W-VERSION-SKEW`          | n/a  | the hub binary's version isn't the CLI's                                            |
| `W-DAEMON-BINARY-MISSING` | n/a  | the entry names a binary that no longer exists                                      |

Reused: `E-BAD-ARGUMENT` (a relative `KOOPLA_HOME`, a bad `--bin`). Each new code gets its catalogue row, its error page and its snapshots in the build (ADR-0006 §5, ADR-0028 §6).

**The Host** (ADR-0006 §4) gains what only `main.ts` may touch: `platform`, `homedir`, `uid` (undefined on Windows), `spawnDetached(command, args)`, which spawns with `detached`, `stdio: "ignore"`, `windowsHide` and no shell, then `unref()`s and returns the pid, and `kill(pid, signal)`, where signal `0` tests whether a pid is alive. The fake host scripts all of them.

### 7. Finding the daemon

**The daemon serves `127.0.0.1:7400`, the address every SDK and the CLI already try first.** That is the discovery: an app paired with the daemon needs no `KOOPLA_HUB`, and `pair` doesn't write one (ADR-0016 §5). The Python SDK (BORG-422) gets the same default. No new mechanism, file or broadcast is needed for an app to find it.

**"Is this hub the daemon?"** (`cli/src/daemon/detect.ts`) A hub address is the local daemon when:

1. it is `http:`, its host is loopback, and its port is the port of `hub.json`'s `url`, and
2. `<home>/hub.json` reads as a `LocalHub`, and its pid is alive (`kill(pid, 0)`).

A stale `hub.json` after a crash fails the second test, so the operator token is never sent to whatever else may then listen on the port.

**`koopla pair`** (amends ADR-0016 §2 and §4):

- The sources don't change. When the hub found is the daemon, the hint says so, and the Designer's spec words it.
- **The code comes from the daemon.** When the hub is the daemon and `operator-token` is readable, `pair` doesn't ask for a code. Under the same "Checking the code" step it creates one with `POST /api/v1/pairing-codes` (the default scopes) and exchanges it at once. `--code` still wins. If the file is missing or the hub refuses it, `pair` asks for a code as it does today.
- This is the "no manual setup": on the daemon, `koopla pair --yes` in an app's folder pairs it with no code, token or address to copy.

**The operator's commands** (amends ADR-0017 §2): `operatorOf` gains a third source after the environment and `.env.local`: the daemon's `operator-token`, when the hub is the daemon. `TokenSource` gains `"daemon"`, and a refused token's copy says that the next `koopla daemon start` renews it (§2). `rules apply`, `rules rollback`, `rules pull`, `replay`, `audit verify` and, later, `koopla dev` then work on the daemon with nothing set.

**Who can use the daemon.** The OS user is the operator: whoever can read the home folder holds the operator token, as with `~/.ssh` or a CLI's saved login. Another local user can reach port 7400, but has no token, and a pairing code needs the operator. The pairing exchange stays the only public route.

### 8. The team-hub link ships on its own

The link isn't part of this PR. It is **BORG-524, "[P4] Link the local daemon to a team hub"**, blocked by BORG-421, with its own ADR first.

It can ship on its own because nothing in §1–§7 depends on it, and it depends only on there being a hub on the laptop:

- The daemon is an ordinary hub with a home. A link is hub to hub: it would work the same between any two hubs, and nothing in the daemon's lifecycle, home, discovery or pairing changes for it.
- What it has to decide is all new: which hub runs a shared rule, how local apps appear on the team hub (identity, and two developers' apps with the same id), the credential the link uses (a new principal, or a token kind beside ADR-0007's), loops between the two hubs, and what a dropped link does to held calls (ADR-0031 §4).
- Until it lands, a local app can still pair with a team hub directly, as today.

**What it may rely on from here:** the daemon's home and `LocalHub`, loopback-only serving, and ADR-0031's binding. Because the daemon serves loopback only, the link must be a connection the daemon opens to the team hub, never one the team hub opens to a laptop.

> [ADR-0035](0035-team-hub-link-linked-apps-link-credential-and-dropped-links.md) decides the link: the team hub runs shared rules, a shared app appears there as `<link>-<app>`, the link is a `link` principal whose token the daemon seals, events cross once upward, and a drop leaves ADR-0031's hold and `interrupted` in place.

### 9. Tests and the "done when"

Tests come first.

| Where                     | Tests                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `spec`                    | `LocalHub` against a valid and an invalid sample; the regenerated types                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `hub/cmd/koopla-hub`      | With `--home` on `t.TempDir()`: the folder is made `0700`; the first start writes `operator-token` `0600` and stderr has only its path; a missing or wrong file is renewed, and the old token no longer works; `hub.json` is a valid `LocalHub` and is gone after a clean shutdown; a second serve on the same home exits 1; `--db` with `--home` and a non-loopback `--listen` exit 2; the log goes to `hub.log` and rotates at 10 MiB; `--reset-operator-token --home` rewrites the file while a hub serves                               |
| `cli/src/daemon`          | `home`: every row of §3. `binary`: every source of §4, `PATHEXT`, a bad `--version`, the timeout. `entries`: golden plist, unit and PowerShell scripts, including a home with spaces, `%`, `"`, `&` and non-ASCII; the steps on each platform with scripted `exec`: fresh, loaded, no `gui` domain, no systemd. `detect`: each rule of §7, a stale `hub.json`, a dead pid, another port                                                                                                                                                     |
| `cli` commands            | `pretty`, `no-color` and `json` snapshots for `start` (started, unchanged, restarted on a new version, port taken by a hub and by something else, binary missing and invalid, start failed, `W-NO-AUTOSTART`, `W-VERSION-SKEW`), `stop` (stopped, unchanged, failed, a Windows pid that isn't the hub) and `status` (running, stopped and installed, stopped and not installed, binary missing). `pair` on the daemon: no code asked, `--code` wins, a refused file falls back to the prompt. `operatorOf`: the daemon source and its order |
| `e2e/test/daemon.test.ts` | The "done when", below. It changes the machine's login items, so it runs only with `KOOPLA_E2E_DAEMON=1`, which only CI sets: `make e2e` skips it                                                                                                                                                                                                                                                                                                                                                                                           |

**The "done when": `e2e/test/daemon.test.ts`,** on real processes, on each OS. _(Amended: `daemon.yml` now runs it on Linux and Windows only. Its macOS cell waited past 10 minutes for a runner and held runs past their 10-minute budget (ADR-0029 §15). The LaunchAgent's plist and `launchctl` steps keep their unit tests in `cli/test/daemon/entries.test.ts`.)_

1. `koopla daemon start --bin <the built koopla-hub>`. The entry exists and runs that binary with `--home`.
2. Pair two fixture apps from `e2e/fixtures/daemon/` with `koopla pair --yes` and no code. Each `.env.local` has `KOOPLA_TOKEN` and no `KOOPLA_HUB`. Apply their rule with `koopla rules apply`, with no `KOOPLA_OPERATOR_TOKEN` anywhere.
3. **Reboot,** as the PM defined it: stop the hub as a sign-out does, leaving the entry in place, then start it the way the OS does at login.
   - macOS: `launchctl bootout`, then `launchctl bootstrap gui/<uid>` (or `user/<uid>`) on the installed plist.
   - Linux: `systemctl --user stop koopla-hub`, then `systemctl --user start default.target`, which starts what is enabled at login.
   - Windows: stop the process, then read the `KooplaHub` value and run exactly that command line.
4. Start both apps with only their `.env.local`. `sender` is an `http` app that publishes `ping.sent`. `receiver` is a `websocket` app in Node, with no Electron, that serves `record` and appends each call to an outbox file. The rule wires one to the other.
5. Publish one event. The receiver's outbox gets the call, attempt 1. `koopla daemon status --json` says `running` with the entry installed.
6. `koopla daemon stop`. The entry is gone, the process is gone, and port 7400 is free. `afterAll` always runs it.

**`.github/workflows/daemon.yml`** runs that test on `ubuntu-latest` and `windows-latest` (macOS was dropped; see above). It runs on pull requests that touch `cli/src/daemon/**`, `cli/src/commands/daemon/**`, `cli/src/commands/pair/**`, `cli/src/operator.ts`, `cli/src/host.ts`, `cli/src/main.ts`, `hub/cmd/koopla-hub/**`, `e2e/**` or the workflow, on pushes to `main`, and by hand. It builds the hub with `go build` (no dashboard is needed) and the CLI.

- On Linux it runs `sudo loginctl enable-linger "$USER"` and sets `XDG_RUNTIME_DIR`, so the runner has a systemd user manager.
- If a runner can't give a real user manager or `gui` domain, the test runs the entry's own command line as step 3, which the PM's decision allows. It records which path ran in its output, so QA can see it.
- Like `release.yml`, it is path-filtered, so it isn't a required check. QA reads its run on the PR as the evidence.

**On a real Mac,** QA runs `koopla daemon start`, checks the plist and `launchctl print gui/$(id -u)/dev.koopla.hub`, signs out and in, and pairs an app with no code.

### 10. Delivery

One PR, with this ADR as its first commit, together with the pointer lines in ADR-0007 §3, ADR-0016 §2, ADR-0017 §2 and ADR-0029's options, and the updated help-board entry in "Known issues in the canvas". The Engineer builds on the same branch, in this order:

1. **spec:** `LocalHub`, and the types
2. **hub:** `--home` (§2) with its tests
3. **cli:** the Host, `daemon/`, `commands/daemon/`, `pair` and `operatorOf` (§3–§7), the codes and snapshots
4. **e2e and CI:** the fixtures, `daemon.test.ts` and `daemon.yml` (§9)
5. **docs:**
   - `site/src/content/docs/local-daemon.md`: install, start, what starts at login on each OS, pairing on the daemon, the home folder, stopping and removing it
   - `index.md`'s line that says "A local daemon … come later"
   - the CLI reference and error pages, which the site builds from the registry (ADR-0028 §6)
   - the `AGENTS.md` files: the root (the daemon leaves "Not built yet"), `hub/` (the `--home` flag and the files), `cli/` (`daemon/`, the commands, the Host) and `e2e/`

The Designer reviews the snapshots of §6 and `pair`'s daemon hint before QA merges. The PR's `## Changelog` names `koopla daemon`, `--home`, pairing on the daemon without a code, and the operator token for operator commands on the daemon.

## Options considered

**Where the lifecycle lives**

- **In the hub binary,** as `koopla-hub install`, `start` and `stop`, with the CLI calling it. The hub would get OS integration and subcommands it doesn't need as a server, and the output would live in two places: the hub's and the CLI's kit. Rejected. The CLI already runs programs through `exec`, has the output kit and the Designer's review, and the issue names `koopla daemon`.
- **A Go service library** such as `kardianos/service`. Its Windows path is a system service, which needs admin and runs as another account, so it isn't single-user. Rejected.

**Starting at login**

- **Windows: a Task Scheduler logon task.** `schtasks /SC ONLOGON` needs admin under the default policy. Rejected for the Run key.
- **Windows: a service.** Admin, and another account. Rejected.
- **Windows: a shortcut in the Startup folder.** Writing a `.lnk` needs COM, and a `.cmd` flashes a console too. Rejected.
- **Windows: a GUI-subsystem build or launcher** (a `koopla-hubw.exe`), so no console flashes at login. A second artefact in every Windows archive, for a flash that `FreeConsole` closes at once. Rejected for now, and additive later.
- **Windows: a graceful stop through a new API route,** such as `POST /api/v1/hub/stop`. A new operator route and schema entry for one OS, when the hub must survive a hard stop anyway. Rejected.
- **Linux: an XDG autostart `.desktop` file.** It runs only in desktop sessions, and can't restart or stop the hub. Rejected for a systemd user unit. **`cron @reboot`** runs before anyone signs in, outside the user's session. Rejected.
- **`start` without the login entry, and a separate `enable`.** Two commands to get what the issue asks for. Rejected: `start` and `stop` say the state the user wants, now and at login, as `brew services` does.

**The single-user mode**

- **Printing the operator token, as today.** A background process's stderr goes to a log file, and ADR-0007 keeps secrets out of logs. Rejected for the `0600` file.
- **Trusting loopback instead of a token,** so local requests need no credential. Any local user, and any web page through the browser, could then act as the operator. Rejected for the token file, which only the OS user can read.
- **The hub picks the home itself** (`--local` with an OS default). There would be two implementations of the rule, in Go and in TypeScript, for the CLI to read the same files. Rejected for the CLI passing `--home`.
- **Linux: `$XDG_DATA_HOME`** for the database. It is data, but the issue asks for the config folder, nothing syncs `~/.config`, and one rule across macOS and Linux is simpler. Rejected. **Windows: Roaming `AppData`.** Rejected (§3).
- **No lock,** relying on the port. Two hubs with one home and two `--listen` values would both resolve each other's attempts as orphans. Rejected.
- **Checking the `Host` header against DNS rebinding.** A rebound page reaches the hub without the `localhost` cookie, so every route but the pairing exchange answers `401`, and the exchange needs a code. It gains nothing over what any local process can do. Rejected.

**Finding the daemon and its binary**

- **Another port and a discovery file that SDKs read.** ADR-0011 keeps the SDK off files, and the Python SDK would have to copy the rule. Rejected for the port every SDK already defaults to.
- **mDNS or DNS-SD.** It announces a developer's hub on the network, for apps on the same machine. Rejected.
- **A `--port` flag.** Nothing needs it yet: a machine already running a hub on 7400 doesn't need the daemon. It is additive, since `hub.json` carries the URL and `detect` reads its port.
- **The CLI downloads the hub,** or npm packages per platform for the binary. The first repeats `install.sh`'s checksum and signature checks in TypeScript. The second adds six npm names, which only the owner can register (BORG-473). Rejected for now, as ADR-0029's options said: finding the binary is enough.

**The team-hub link**

- **Building it in this PR.** It is a hub-to-hub design with its own principal, routing and failure modes, and the daemon doesn't need it. Rejected (§8).

## Consequences

- **A developer runs `koopla daemon start` once.** The hub then runs at every login with its data in one per-user folder, apps reach it at the address they already default to, and `koopla pair --yes` pairs an app with no code.
- **The OS user is the operator** of their daemon. Reading the home folder is holding the operator token.
- **One daemon per machine in practice:** it takes port 7400. A second OS user's daemon, or a daemon beside a Docker hub on 7400, fails with `E-PORT-IN-USE`.
- **The login entry names the binary's path.** Upgrading it in place takes effect at the next start, and `daemon start` restarts it when the version changed. Moving or deleting it breaks the next login start, and `status` warns about it.
- **On Windows,** a console window flashes at sign-in, the hub isn't restarted after a crash, and `stop` is a hard stop.
- **macOS shows its "Background item added" notice,** and lists the hub in Login Items. Windows lists it under Startup apps. Users can turn it off there, and `status` then shows it not running.
- **The hub gains one flag, `--home`, and `golang.org/x/sys` as a direct dependency.** Without `--home` nothing changes.
- **`hub-api.schema.json` gains `LocalHub`,** a contract between the hub and the CLI.
- **The CLI's Host gains process and OS access,** still only through `main.ts`.
- **CI gains `daemon.yml`,** two runners (three until macOS was dropped) on the PRs that touch the daemon's paths.
- **ADR-0007 §3, ADR-0016 §2 and §4, ADR-0017 §2 and ADR-0029's options** point here. The help board's Hub group gets `daemon start`, `daemon stop` and `daemon status` in place of `hub start` (Known issues in the canvas).
- **BORG-524** adds the team-hub link on top, with its own ADR.

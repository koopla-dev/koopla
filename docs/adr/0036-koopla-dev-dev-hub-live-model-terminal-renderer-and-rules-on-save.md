# ADR-0036: `koopla dev`: the dev hub and joining it, the live model at 50 events a second, the terminal renderer, rules on save and `.env.local`

- **Status:** Accepted
- **Date:** 2026-12-12
- **Issue:** BORG-423

## Context

BORG-423 adds a full-screen terminal view for local development:

- it starts a throwaway local hub and pairs the current app
- panes for apps, a live event stream and rules, with keyboard navigation and a help bar
- any event opens with its payload, mapping and response, and replays with one key
- rules reload when their files change, and contract problems show as they appear
- a plain log when the terminal isn't interactive

It is done when it matches the "koopla dev" artboard and stays responsive at 50 events a second.

**The Designer's spec,** [`design/specs/cli-dev.md`](../../design/specs/cli-dev.md), committed in this PR, decides every view, size, key, state and word. The decisions this ADR builds on:

- The full screen needs two TTYs and at least 100 × 24. Otherwise, or with `--log`, the command prints a log: plain, pretty, or JSON Lines with `--json` (§1, §13).
- `r` replays with no confirm, `against: current`, scoped to the selected app, event or rule (§7.2).
- Saving a rule file applies the rules folder, so the board's `a apply` is gone. `t` runs the hub's preview and `e` opens `$EDITOR` (§8).
- A second `koopla dev`, in another app's folder, joins the dev hub that's already running, so two apps can talk (§2).
- Its §18 lists what the view needs from the hub, and leaves the how to this ADR.

**What is already fixed elsewhere:**

- **[ADR-0006](0006-cli-structure-output-kit-and-errors.md):** only `main.ts` touches `process`, commands print only through the kit, and escape sequences live only in `kit/` (ESLint). `--json` writes one object when the command ends, and nothing is written on SIGINT. §6 left "commands that stream, such as `koopla dev`" to decide their own `--json` shape.
- **[ADR-0008 §3](0008-dashboard-serving-live-updates-and-theming.md#3-live-updates-one-server-sent-events-stream), [ADR-0015 §7–§9](0015-events-feed-read-model-activity-and-filters.md#7-activity-messages):** `GET /api/v1/stream` sends `hub`, `invalidate` and `activity` messages. `activity` carries up to 200 `EventSummary` rows every 250 ms, a newer copy of a row has more `changes`, and a `gap` means "refetch". Rows carry no bodies. The dashboard already holds 50 events a second on this stream.
- **[ADR-0007](0007-hub-authentication-pairing-tokens-and-scopes.md):** the operator token, dashboard sessions created by `POST /api/v1/session`, and "a secret never appears in a URL".
- **[ADR-0011](0011-js-sdk-public-api.md), [ADR-0016 §5](0016-koopla-pair-finding-the-hub-contract-check-and-the-token.md#5-envlocal):** the SDK reads `KOOPLA_TOKEN` and `KOOPLA_HUB` from the environment and never reads files; frameworks or `node --env-file` load `.env.local`. `pair` writes `KOOPLA_TOKEN`, and `KOOPLA_HUB` when the file has one or the hub isn't `http://localhost:7400`.
- **[ADR-0017](0017-koopla-rules-apply-rollback-audit-and-last-ran.md):** how `rules/` is read and checked, `source`, and `PUT /api/v1/rules` with `basedOn`, `409 rules_changed` and `409 contracts_changed`. A rule set is applied whole or not at all.
- **[ADR-0024](0024-replay-runs-selection-rule-versions-and-audit.md), [ADR-0026 §4](0026-rules-page-drafts-preview-and-read-model.md):** replays select by `ids`, `app` or `rule`, at most 1,000, with `nothing_to_replay` and `replay_too_large`. The preview checks and maps one rule and sends nothing.
- **[ADR-0032](0032-local-daemon-single-user-hub-autostart-and-discovery.md) (BORG-421, PR #85, open):** `koopla-hub --home <dir>` keeps its database, an `operator-token` file (`0600`, never printed), a `hub.json` (`LocalHub`: pid, bound URL, version) written once it listens, a lock and its log in one folder, and serves loopback only. The CLI finds the binary (`KOOPLA_HUB_BIN`, the `PATH`, `~/.local/bin`) with `E-HUB-BINARY-MISSING`, `E-HUB-BINARY-INVALID` and `W-VERSION-SKEW`. The Host gains `platform`, `homedir`, `spawnDetached` and `kill`. The daemon serves `127.0.0.1:7400`.

**Not decided here:** a dev hub kept between runs (that is the daemon), mouse input, and running the app itself (`koopla dev` watches an app; it doesn't start one).

## Decision

### 1. What changes, by package

```text
spec/hub-api.schema.json     + SignInLink (§9); POST /api/v1/session's description names the link
spec/problem-codes.json      nothing new

hub/
├── cmd/koopla-hub/          + --stop-with-stdin (§2)
├── internal/core/           Access.CreateSignInLink, Access.SignInWithLink (§9)
├── internal/store/sqlite/   + migrations/0019_sign_in_links.sql
└── internal/transport/httpapi/  POST /api/v1/sign-in-links; POST /api/v1/session takes a link (§9)

dashboard/                   a #sign-in= fragment signs the browser in (§9)

cli/src/
├── host.ts, main.ts         Host gains spawn, terminal, watch and openUrl (§2, §6, §8, §9)
├── kit/screen/              new: the cell grid, frames, painting, keys and the frame clock (§6)
├── kit/                     + the log line block and JSON Lines (§11); the new glyphs (spec §12.1)
├── devhub/                  new: start, find, join and stop the dev hub; the pointer file (§2, §3)
├── hub/                     + stream.ts: the live stream as typed messages; the reads §5 and §10 need
├── env-file.ts              + the dev block: write, put back, recover (§4)
├── commands/shared/         + pairing.ts (pair's steps, moved; their errors, files and .gitignore check in pairing-*.ts), rule-problems.ts (rules' words, moved)
└── commands/dev/
    ├── index.ts             the defineCommand: flags, which view, start and stop
    ├── copy.ts              every string in the spec
    ├── errors.ts            E-DEV-* (§12)
    ├── session.ts           the one impure loop: stream, reads, watching, applying, effects
    ├── rules.ts             the folder merged into the hub's set (§7)
    ├── model/               pure: state, update, rows, transitions, windows, toasts, keys (§5)
    ├── screen/              pure: draw(state, size) → grid, both layouts (§6)
    └── log/                 pure: transitions → plain, pretty and JSON Lines records (§11)

e2e/                         test/dev.test.ts, scripts/dev-load.ts (§13)
site/                        docs/koopla-dev.md; the CLI reference and error pages from the registry
```

No new dependency. `string-width`, which the kit already uses, measures cells.

### 2. The dev hub is a child process with a throwaway home

`koopla dev` runs the hub binary, found exactly as ADR-0032 §4 finds it (without `--bin`), as a child:

```text
koopla-hub --home <session dir> --listen 127.0.0.1:<port> --name "koopla dev" --stop-with-stdin
```

- **The session dir** is a new `mkdtemp` folder in the OS temp folder, `koopla-dev-XXXXXX`, mode `0700`. `--home` puts the database, the `operator-token` file, `hub.json` and `hub.log` there. The CLI deletes it after the hub exits. "Nothing is kept after you quit" is this folder going away.
- **The port** is 7400 when nothing answers there, else `0`, and the hub picks one. The check is ADR-0016's probe of `http://127.0.0.1:7400` with its 1-second timeout: refused means free, anything else, a timeout included, means taken. 7400 is the SDK's default, so an app paired there needs no `KOOPLA_HUB`. A race lost between the probe and the bind is `E-DEV-HUB-START`, in the hub's words.
- **Ready** means `hub.json` names the child's pid, and the probe of its `url` answers as a hub, within 15 seconds. The CLI then reads `operator-token`. Every request the session makes uses it.
- **`--stop-with-stdin`** is the only new hub flag: when stdin reaches end of file, the hub stops as it does on SIGTERM. The CLI keeps the child's stdin open as a pipe and never writes to it. A CLI that crashes or is killed closes the pipe, so no hub outlives its `koopla dev`, on any OS. It is also the graceful stop on Windows, which has no SIGTERM.
- **Its own process group.** The child is spawned detached on Unix, and hidden on Windows, with stdout and stderr ignored (its log is `hub.log`). Ctrl-C at the terminal then reaches only the CLI, which stops the hub in order.
- **Stopping:** close stdin, wait up to 15 seconds (the hub drains for 10, ADR-0013 §7), then kill. Then delete the session dir. The wait runs after Ctrl-C too, so it uses `sleep(ms, { ignoreSignal: true })`: the Host's sleep otherwise ends at once once the signal has aborted.
- **The why of a failure** (spec §2) is the hub's last `level=ERROR` line in `hub.log`, its `msg` and `error`, or the exit code when there is none.
- **The Host** gains `spawn(command, args, { cwd, detached, stdio })`, resolving once the child has started to `{ pid, closeStdin(), exited: Promise<number | null>, kill() }`, beside ADR-0032's `spawnDetached` and `kill`. `stdio` is `"stdin"` for the hub (a pipe never written to, stdout and stderr ignored) or `"inherit"` for the editor (§8). It also gains `pid`, the CLI's own, which the pointer (§3) and the `.env.local` block (§4) name. The fake host scripts a child (`FakeChild`), and `test/support/dev-hub.ts` a machine whose hubs write `hub.json` and stop when their stdin closes.

**Never the daemon.** `koopla dev` doesn't use a daemon on 7400, or any other running hub that isn't a dev hub. A rule file saved in `koopla dev` replaces the rule set (§7), and the daemon keeps its rules and tokens. Mixing the two would change a hub the user relies on. A daemon only makes 7400 taken, and the spec's "7400 is in use" line covers it.

### 3. Finding and joining a dev hub

**A pointer file** says which dev hub is running: `<Koopla home>/dev-hub.json`, in ADR-0032 §3's home (`KOOPLA_HOME` too), mode `0600`:

```json
{
  "pid": 4242,
  "home": "/var/folders/…/koopla-dev-a81kQ2",
  "startedIn": "/Users/ada/invoicer"
}
```

`pid` is the owning `koopla dev`'s, `home` its session dir, and `startedIn` its folder. Only the CLI writes and reads it, so it is a type in `devhub/pointer.ts`, not a spec definition.

**Owning or joining.** At start, the CLI creates the pointer with an exclusive create (`wx`):

| Result                                          | Then                                                                                                                                       |
| ----------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| created                                         | **Own:** start the hub (§2). On a failed start, delete the pointer                                                                         |
| exists, and its `pid` is alive (`kill(pid, 0)`) | **Join:** wait up to 15 s for `<home>/hub.json` and the probe, read `<home>/operator-token`. `✓ Joined the dev hub on …`, as the spec says |
| exists, and its `pid` is dead                   | **Stale:** wait up to 15 s for a hub in `<home>` to exit, delete `<home>` and the pointer, and try the create once more                    |

- The exclusive create makes two `koopla dev` started at the same moment agree: exactly one owns.
- `--stop-with-stdin` means a stale pointer's hub is already stopping, so the stale path never kills a process.
- **A joined session owns nothing of the hub.** When the owner quits, the hub stops under it, and the stream tells it: `↻ reconnecting`, then, after 3 failed reads of `GET /api/v1/hub` one second apart, `E-DEV-HUB-STOPPED`, naming `startedIn` (spec §2).
- **The same folder twice:** the `.env.local` block (§4) names the pid that wrote it. If that pid is alive, a second `koopla dev` in the folder stops with `E-DEV-ALREADY-RUNNING` before it starts or joins anything.

### 4. Pairing, and what happens to `.env.local`

**Pairing** uses the operator token the session has: `POST /api/v1/pairing-codes` with the default scopes, then `pair`'s own exchange with the manifest (ADR-0016 §4), its `.gitignore` check and its `.env.local` write (§5, §6). Those steps move from `commands/pair/` to `commands/shared/pairing.ts` unchanged, because command folders don't import each other. The checks run first, before any hub starts: `koopla.json` (`E-MANIFEST-INVALID`, `E-MANIFEST-YAML`), `E-ENV-FILE-TRACKED`, `E-FILE-UNWRITABLE`. With no `koopla.json`, nothing is paired or written (`W-DEV-NO-MANIFEST`).

**The dev block.** The app may already be paired with a real hub, and the dev pairing must not lose that. `koopla dev` writes its values with ADR-0016 §5's rule, in place, and adds one comment line at the end of the file:

```dotenv
KOOPLA_TOKEN=kpl_live_<the dev token>
KOOPLA_HUB=http://localhost:7411
# koopla dev (pid 4242) puts back what it replaced when it quits: {"wrote":{"KOOPLA_TOKEN":"kpl_live_…","KOOPLA_HUB":"http://localhost:7411"},"saved":{"KOOPLA_TOKEN":"kpl_live_…","KOOPLA_HUB":null}}
```

- `saved` holds each variable's value before, or `null` when the file had none. `wrote` holds what `koopla dev` wrote.
- **Putting back** (`env-file.ts`, pure, then one atomic write): for each variable, when the file still holds the value in `wrote`, it gets the value in `saved` again, or its line is removed when `saved` is `null`. A value someone changed meanwhile is left alone. Then the comment line goes.
- **When:** on every way out of the session (`q`, Ctrl-C, SIGTERM, the hub stopping, an error after pairing), before the hub stops. A crash or `kill -9` leaves the block, and the next `koopla dev` in the folder puts it back first, because its pid is dead. A `koopla pair` meanwhile is safe: it replaces the token, so the put-back finds a changed value and leaves it.
- **The file already holds secrets,** is ignored by git (`pair`'s check), and stays `0600`. The comment adds the token it replaced, in the same file. A sidecar file would be one more file holding a token for git to ignore.
- Every dotenv reader ignores a `#` line: Next.js, Vite, `node --env-file` and `util.parseEnv`.
- `W-ENV-SHADOWED` is reused when the environment sets `KOOPLA_TOKEN` or `KOOPLA_HUB`.
- The app reads `.env.local` when it starts. `koopla dev` doesn't start or restart it: the app's `waiting` state says to (spec §5.2).

**Waiting.** Heartbeats publish nothing on the stream (ADR-0008 §3), and pairing itself makes an `http` app look online for 90 seconds. So while an app this session paired is `waiting`, the session reads `GET /api/v1/apps` every 5 seconds. A `websocket` app stops waiting when it is online. An `http` app stops waiting when its `lastSeenAt` is later than the pairing's.

### 5. The live model: one session, two views

```mermaid
flowchart LR
  stream["GET /api/v1/stream"] --> session
  reads["reads: apps, rules, state, events, details"] --> session
  watch["rules/ watcher"] --> session
  keys["keys, clock"] --> session
  session["session.ts: runs effects"] -- "messages" --> model["model/: update(state, msg) → state + effects"]
  model --> screen["screen/: draw → grid"]
  model --> log["log/: transitions → lines"]
```

- **`model/` is pure.** `update(state, msg)` returns the next state and the effects to run (reads, applies, replays, a toast timer). `session.ts` is the only code that does I/O, and the only code the views and the model never see. Time comes from `ctx.now`, waiting from `ctx.sleep`.
- **The model outlives the view.** A resize below 100 × 24 changes only which view reads it (spec §11), so focus, selection, filter and pause survive.
- **Messages in:** the stream's `hub` (refetch everything shown), `invalidate` (`apps` → `GET /api/v1/apps` and the selected app's manifest and `check`; `rules` → `GET /api/v1/rules` and `/rules/state`) and `activity` (rows), plus the results of reads, keys and a clock tick each second.
- **Rows** are upserted by event id, keeping the copy with more `changes` (ADR-0015 §8). One list row per delivery, in arrival order, never reordered, at most 5,000.
- **Transitions** come from comparing a delivery's previous copy with its new one: received, delivered, retrying (an attempt failed and another is due), failed, and, for an event, not routed (no rule, or its contract broken). Each is emitted once per call id and run attempt (`attempts − replay.base`). A copy that skipped states inside one 250 ms tick emits what its newest copy shows; nothing is invented. The log, JSON Lines, the counts and the replay toasts all read transitions.
- **Counts are the model's own,** from transitions, at the hub's timestamps (`receivedAt`, and an attempt's `startedAt + durationMs`): one-second buckets for 300 seconds, per app (its events and the calls to it) and per rule (its calls, ok, failed, durations). The spec's `/m` (60 s), the 7 × 10 s sparkline, `ev/s` (5 s) with its 12 × 5 s sparkline, and LAST 5 MIN with its p95 (nearest rank, computed at most once a second for what's shown) are reads of these buckets.
  - The owner's counts are exact: the hub started with the session. A joined view counts from the moment it joined, plus its first page, so its 5-minute figures are exact after 5 minutes.
  - A `gap` or a reconnect refetches the newest page (`GET /api/v1/events?limit=200`) and merges it. Rows missed in between are missing from the counts. At 50 events a second that needs the CLI to stall for about 20 seconds (ADR-0015 §7).
- **Held calls** (spec §5.2, `· 3 calls held`) are the pending deliveries to an offline app among the rows the model holds. The hub has no count of them, and the dev view's 5,000 rows cover any realistic dev session.
- **Problems** for the log and JSON Lines aren't in rows. A transition that prints problems (a failure with `output_invalid`, `input_invalid`, `bad_response` or `mapping_error`, and an event that broke its contract) reads `GET /api/v1/events/{id}` once per event, at most 4 at a time. Log lines stay in order: a line waits for its own read, up to 5 seconds, then prints without its problems.
- **Event detail** (spec §7.1) is the same read, again while the event is open and its row changes.

### 6. The terminal: our own cell renderer, in the kit

`kit/screen/` draws the full screen. It knows nothing about Koopla.

| File       | Job                                                                                                                                                                                                                                                                                                                   |
| ---------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `grid.ts`  | A grid of cells, each a grapheme, its width and a style made of the kit's roles plus spec §12's background and reverse roles. Writing text measures graphemes (`Intl.Segmenter`, `string-width`), cuts at a width with `…`, never splits a wide character across a column edge, and sanitises with OUTPUT.md §8 first |
| `frame.ts` | Light rounded, heavy and ASCII frames (`+ - \|`, `=` for the focused pane), with a title in the top border at column 2                                                                                                                                                                                                |
| `paint.ts` | The escape sequences that turn the last grid into the next: only changed cells, each frame wrapped in synchronized output (`CSI ? 2026 h` … `l`), which terminals that lack it ignore. A full repaint after a resize or the editor                                                                                    |
| `keys.ts`  | stdin bytes to keys: arrows, PgUp and PgDn, Home and End in their CSI and SS3 forms, Tab, Shift-Tab (`CSI Z`), Enter, Ctrl-C, text, and a bare Esc when no byte follows within 50 ms                                                                                                                                  |
| `clock.ts` | The frame clock: a dirty flag and at most one paint per 100 ms. A paint that changes no cell writes nothing and leaves the slot free, so a key right after it shows at once                                                                                                                                           |

- **10 frames a second, at most.** Anything that changes the model marks it dirty. A paint happens at the next 100 ms slot, so a key shows within 100 ms, and 4 `activity` messages a second plus the clock never paint more than 10 times. Rows that arrive between frames show together (spec §6.3).
- **The screen is entered and left only by the Host.** `Host.terminal` (`size()`, `onResize`, `enter()`, `leave()`) is implemented in `main.ts`: raw mode, the alternate screen, the cursor hidden, and no mouse reporting (spec §4). `main.ts` leaves on every exit, uncaught errors and signals included, so a crash never strands the terminal in raw mode.
- **`e`** leaves the screen, runs the editor through `Host.spawn` with the terminal handed over (stdio inherited, not detached), and enters again after it exits. The model keeps taking the stream meanwhile. `$VISUAL`, else `$EDITOR`, is split into words without a shell. The line goes in as the editor expects: `--goto file:line` for `code`, `code-insiders`, `codium` and `cursor`; `file:line` for `subl`, `zed` and `hx`; `+line file` for every other editor, which covers vi, Vim, Neovim, nano, Emacs, micro and Kakoune.
- **Snapshots are the grid.** `cli/test/support/grid.ts` writes each row with ADR-0006 §7's markup, plus `{v}` for reverse video, `{G}` for the green bar and selection, and `{K}` for black on green. Those are the spec §17 "screen snapshots".
- **The escape sequences stay in `kit/`,** so ADR-0006 §8's ESLint rule holds without an exception. The new glyphs (`◌ ❚ – ▁…█`, the frame lines) join the kit's symbol table and OUTPUT.md §1, with their plain words (spec §12.1).

### 7. Rules: the folder applied on save, merged by folder

**Reading** is `rules apply`'s: `rules/` in the current folder, every file read and checked by `cli/src/rules/read.ts` (ADR-0017 §3). One difference: in `koopla dev`, each rule's `source` is its file's **absolute path**. Two sessions can then both load rules, any session can open any rule's file (`e`), and the view prints the path relative to its own folder, or with `~`. The hub only stores and shows `source`.

**A session's rules are the active rules whose `source` is inside its rules folder.** Applying merges them into the hub's set:

1. `GET /api/v1/rules` (revision `N`).
2. The set is every active rule from another folder, as the hub returned it (`definition` and `source`), plus this folder's files.
3. `POST /api/v1/rules/plan`. No change: nothing more, and no toast. Problems: nothing is applied, and the hub keeps its rules (spec §8.1).
4. `PUT /api/v1/rules` with `basedOn: N`.

- **`409 rules_changed`** goes back to step 1, up to 3 times. Unlike `rules apply`, which never re-plans (ADR-0017 §5), this is safe: a session only ever replaces its own folder's rules, so a re-merge can't undo another session's change. `409 contracts_changed` is handled as ADR-0017 §5 does.
- **Whole folder or nothing,** as `rules apply`: one file with a problem keeps the hub on its previous set, and at start that set is empty ("the hub runs without it until it does").
- **Duplicate ids across folders** fail the hub's check, which names the file.
- **The watcher** (`Host.watch(dir, { recursive: true }, onChange)`, on `fs.watch`) runs an apply 300 ms after the last change. With no `rules/` yet, it watches the current folder until the folder appears (`W-DEV-NO-RULES`).
- **Apps arriving.** When the last apply was refused by the hub's check (not by the files' own), an `apps` invalidation runs it again, 300 ms after the last one. Rules that call an app that joins later then load when it pairs.
- **Leaving.** A joined session that quits applies its merge with no rules of its own, so a folder nobody watches no longer routes. The owner's rules go with the hub.
- **The words** of a check failure are `cli-rules.md`'s, which move from `commands/rules/copy.ts` to `commands/shared/rule-problems.ts`.

**`t`, the test** (spec §8.3), sends the rule as its file reads now, not the active one, to `POST /api/v1/rules/preview`. The event is the newest one the rule listens for (`GET /api/v1/events?on=<app.event>&limit=1`), or `sample: "one"` when there is none. While the test is shown, every apply of that file runs it again.

### 8. Views, modes and the stop line

- **Which view** is `commands/dev/index.ts`'s decision, in the spec's §1 order: `--json`, then `--log`, then the TTYs, `TERM` and the size. `--log` is a new flag on `dev` only.
- **The log keeps the keys.** With stdin a TTY, the log view puts it in raw mode without the alternate screen, so `q` twice and Ctrl-C still quit (spec §11).
- **Exit codes:** `q` 0, Ctrl-C 130, SIGTERM 143, every error 1.
- **The stop line** (spec §2) reads `GET /api/v1/event-stats` with the smallest `range` that covers the session (`events` and `failed`) before the hub stops. A joined session prints its "Left" line without counts.
- **Ctrl-C prints the stop line,** in every view, and JSON Lines ends with `stopped`. That amends ADR-0006 §6's "on SIGINT nothing is written" for `koopla dev`: a dev server is stopped with Ctrl-C, and the line says the hub is gone.

### 9. `o`: a one-time sign-in link

`o` must open the dashboard of a hub whose operator token is in a temporary file, signed in. A link that signs in once does that.

**The hub:**

- **`POST /api/v1/sign-in-links`** (the operator) answers `201` with a `SignInLink`: `{ "secret": "kpl_link_<64 hex>", "expiresAt": "…" }`. A link lasts 60 seconds and works once. It is stored as a hash in `sign_in_links` (`hash`, `created_at`, `expires_at`, `used_at`), migration `0019`, and creating one deletes the expired ones, as sessions do (ADR-0007 §3).
- **`POST /api/v1/session` with `Authorization: Bearer kpl_link_…`** redeems it: `core.Access.SignInWithLink` checks, marks it used and creates the session in one `Update`, and the answer is the same `204` with `Set-Cookie`. A used, expired or unknown link is `401 unauthenticated`. A link authenticates nothing else: `Access.Authenticate` doesn't know the prefix.
- No audit entry, as for sessions.

**The URL** is the page for what's selected, with the secret in the fragment: `http://localhost:7400/apps/budget#sign-in=kpl_link_…`. Pages: `/apps/<app>`, `/events?event=<id>`, `/rules?rule=<id>`, or `/`.

- A browser never sends a fragment to a server or in a `Referer`. The dashboard, on load, removes it with `history.replaceState` before anything else, posts it, and renders the page the URL names, as `dashboard-sign-in.md` §1 keeps the URL. A refused link shows the sign-in panel with an error line, whose words the Designer adds to that spec.
- **ADR-0007 §2 gains one exception:** a sign-in link's secret may be in a URL's fragment, because it works once, within 60 seconds, and only to create a session.
- The URL briefly appears in the opener's arguments, where another local user could read it. They would have to redeem it first, within 60 seconds, for a hub that only listens on loopback and dies with the session; the user's browser would then show the refused link.

**The CLI** creates a link on each press and opens it with `Host.openUrl`: `open` on macOS, `xdg-open` on Linux, and `rundll32 url.dll,FileProtocolHandler` on Windows, which keeps the `#` and `&` that `cmd /c start` mangles. With `SSH_CONNECTION` or `SSH_TTY` set, or on Linux with neither `DISPLAY` nor `WAYLAND_DISPLAY`, it opens nothing and shows the spec's `! Can't open a browser here` toast. Toasts and logs print the URL without its fragment, never the secret.

### 10. `r`: replay from the view

- **One request:** `POST /api/v1/replays` with `against: "current"` and `select` from the selection: `{ "app": … }`, `{ "ids": [<event id>] }` or `{ "rule": … }` (spec §7.2). No plan: the spec asks no question.
- The start answer's calls give the "Replaying" toast (count and actions) and the skips. `nothing_to_replay` and `replay_too_large` give their toasts, and any other problem the "Couldn't replay" one.
- **Progress** is `GET /api/v1/replays/{id}` every 500 ms until nothing is `pending` or `sending`. Then the "Delivered" or "failed again" toast, the latter worded from `failures[0]`.
- **One at a time,** client-side: `r` during a replay shows "A replay is running".

### 11. The log and JSON Lines

- **Plain and pretty** lines are a new kit block, `ui.logLine({ symbol, time, subject, detail, id, problems })`, which renders spec §13.1 in plain mode and §13.2 in pretty mode, with the word column and the sanitising every block has.
- **JSON Lines** is `ui.record(object)`: one `JSON.stringify(object)` and a newline per record on stdout, nothing on stderr. ADR-0006 §6 is amended: a streaming command writes one object per line, and the last one ends it.
- **The records,** with snake_case names as ADR-0006 §6 requires. Every record starts with `type` and `at` (RFC 3339 with milliseconds: the hub's time when it has one, else the CLI's). Enumerations are the hub's types from `@koopla/spec/types`, never retyped:

| `type`     | Fields after `type` and `at`                                                                                                                                                                                                                                                                                                                                  |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `started`  | `hub` (its URL), `joined` (boolean), `paired` (the app id, or `null`), `rules` (active rules after loading), `warnings` (`{ code, message }`)                                                                                                                                                                                                                 |
| `delivery` | `event` (`{ id, app, name }`), `action` (`{ app, name }`), `rule`, `status` (`delivered`, `retrying`, `failed`), `outcome` (`CallOutcome` or `null`), `reason` (`DeliverySummary.reason` or `null`), `attempt` (of the run), `max_attempts`, `duration_ms` (or `null`), `due_at` (when retrying, else `null`), `replay` (the replay id or `null`), `problems` |
| `event`    | `event` (`{ id, app, name }`), `routed: false`, `why` (`no_rule` or `contract`), `problems`                                                                                                                                                                                                                                                                   |
| `app`      | `id`, `status` (`online`, `offline`), `version`, `held`                                                                                                                                                                                                                                                                                                       |
| `contract` | `app`, `version`, `breaks` (`CompatFinding[]` with `effect: "breaking"`), `paused` (rule ids)                                                                                                                                                                                                                                                                 |
| `rules`    | `applied` (boolean), `files` (paths relative to the folder), `changed`, `added`, `removed`, `problems` (`{ file, line, column, code, at, message }`)                                                                                                                                                                                                          |
| `stopped`  | `ok`, then `events`, `failed`, `duration_ms`, `warnings`, `next`; or `ok: false` and `error`, as ADR-0006 §6                                                                                                                                                                                                                                                  |

`problems` is the hub's `CheckProblem[]` (`{ code, at, message }`), empty when there are none. The record types are exported from `commands/dev/records.ts`, public from here on like every `Result`.

### 12. Errors and warnings

| Code                    | Exit | When                                                                                                            |
| ----------------------- | ---- | --------------------------------------------------------------------------------------------------------------- |
| `E-DEV-HUB-START`       | 1    | the binary ran, but no hub was ready within 15 s, or it exited first (spec §2)                                  |
| `E-DEV-HUB-STOPPED`     | 1    | the hub stopped under the view: a joined hub whose owner quit, or a hub that failed                             |
| `E-DEV-ALREADY-RUNNING` | 1    | a live `koopla dev` already holds this folder's `.env.local` (§3). New: the Designer adds its words to the spec |
| `W-DEV-NO-MANIFEST`     | n/a  | no `koopla.json` here                                                                                           |
| `W-DEV-NO-RULES`        | n/a  | no `rules/` folder, or no rule files in it                                                                      |

Reused: ADR-0032's `E-HUB-BINARY-MISSING`, `E-HUB-BINARY-INVALID` and `W-VERSION-SKEW`, with their install tries, because the fix is the same for every command that runs the hub. The manifest's and pairing's errors as `cli-pair.md` words them, `W-ENV-SHADOWED`. Each new code gets its catalogue row, its error page and its snapshots (ADR-0006 §5, ADR-0028 §6).

### 13. Tests and the "done when"

Tests come first.

| Where                           | Tests                                                                                                                                                                                                                                                                                                                                      |
| ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `hub`                           | `--stop-with-stdin`: closing stdin stops the hub as SIGTERM does. Sign-in links on SQLite with a fake clock: one use, 60 s, unknown, a link presented anywhere but `POST /session`, expired ones deleted; golden files for both routes                                                                                                     |
| `dashboard`                     | A `#sign-in=` fragment: removed before the request, a session, the page the URL names; a refused link                                                                                                                                                                                                                                      |
| `cli/src/kit/screen`            | Every key sequence, a split escape across two reads, a bare Esc. Grid writes: wide characters at an edge, combining marks, ANSI injection. Paint diffs: one changed cell writes one cell. The frame clock: never two paints within 100 ms, a key painted within 100 ms                                                                     |
| `cli/src/commands/dev`          | `model`: upserts by `changes`, transitions (each once, coalesced copies, replays), windows and p95 with a fake clock, focus and keys of spec §4. `screen`: grid snapshots for every state in spec §17. `log`: plain, pretty and JSON Lines fixtures for spec §13.1's sample, exact. `rules.ts`: the merge, both 409s, two folders, leaving |
| `cli/src/devhub`, `env-file.ts` | Own, join, stale, the race of two creates, a failed start. The dev block: write, put back, a value changed meanwhile, recovery after a dead pid, CRLF files                                                                                                                                                                                |
| **50 events a second**          | A model-and-screen test on the fake clock: 60 simulated seconds of `activity` at 50 events a second; at most 10 paints in any second, every key painted within 100 ms, and the row count stops at 5,000                                                                                                                                    |
| `e2e/test/dev.test.ts`          | Real processes: `koopla dev --json` in `examples/shop` owns, a second in `examples/invoicer` joins, the example apps start with their `.env.local`, an event is delivered across them, a saved rule file applies, `r` replays a failed call, and quitting both puts `.env.local` back and removes the session dir and pointer              |

**The recorded run** for spec §17 is `e2e/scripts/dev-load.ts` (`make dev-load`, not in CI). It runs `koopla dev` at 160 × 44 under `script(1)`, the example apps, and a publisher at 50 events a second for 60 seconds. It counts frames by their synchronized-output markers, sends keys and measures the time to the next frame, and writes both as the PR's evidence.

### 14. Delivery

One PR. This ADR and the spec are its first commit, with the pointer lines in ADR-0006 §6, ADR-0007 §2, ADR-0016 §5 and ADR-0017 §3, and `design/README.md`'s rows. The Engineer builds on the same branch, in this order:

1. **hub and spec:** `--stop-with-stdin`, sign-in links, `SignInLink`
2. **dashboard:** the fragment sign-in
3. **cli:** `kit/screen/`, the log block and records; `model/`, `screen/`, `log/`; then `devhub/`, the dev block, `rules.ts`, `session.ts` and the command
4. **e2e:** `dev.test.ts` and `dev-load.ts`
5. **docs:** `site/src/content/docs/koopla-dev.md` (the keys, the views, `--log` for screen readers, as spec §14 asks), OUTPUT.md §1's glyphs, the `AGENTS.md` files (root, `hub/`, `cli/`, `dashboard/`, `e2e/`)

**It depends on BORG-421 (PR #85).** `--home`, the binary lookup and the Host's process calls come from there. Steps 1 to 3 up to `devhub/` don't need them. The Engineer rebases on `main` once #85 merges, before `devhub/`. If #85 changes what this ADR relies on, this ADR changes with it in this PR.

The Designer reviews the grid snapshots, the log fixtures and a real terminal at 160 × 44 beside `design/artboards/cli/dev.png` before QA merges (spec §17).

## Options considered

**The terminal library**

- **Ink** (React for the terminal). Its layout is flexbox for content that flows, and the spec fixes every width in cells. It redraws by lines, has no border titles or heavy and light frames of its own, and brings React and Yoga into a CLI that has neither. At 50 events a second the batching would still be ours. Its tests compare ANSI strings rather than a grid. Rejected.
- **blessed and neo-blessed.** Unmaintained, CommonJS, untyped. Rejected.
- **terminal-kit.** A large callback API that owns input, output and layout, around which the kit's roles, sanitising and modes would have to be rebuilt. Rejected.
- **OpenTUI.** Needs Bun and a native library; the CLI runs on Node 24. Rejected.
- **Our own renderer in the kit** is about a grid, a diff and a key decoder: small, the escape sequences stay where ESLint already allows them, and snapshots are the grid the Designer reviews. Chosen.

**The hub**

- **The daemon, when one runs.** Saving a rule file would replace the daemon's kept rules. Rejected (§2).
- **Reading the operator token from stderr,** as `e2e/src/hub.ts` does. `--home` writes it to a file, which is a contract rather than a log format. Rejected.
- **A hub flag that prints a ready line with the token on stdout.** `--home` already gives the URL, the readiness and the token. Rejected as a second way.
- **Killing the hub by pid when the CLI dies.** A dead CLI can't. Rejected for `--stop-with-stdin`.
- **Always a random port.** Every app would need `KOOPLA_HUB`. Rejected for 7400 first.

**Two apps**

- **Each `koopla dev` with its own hub.** Two apps couldn't talk, which the spec asks for. Rejected.
- **Finding a dev hub by scanning ports.** It can't tell a dev hub from any other, and has no operator token. Rejected for the pointer file.
- **Ownership kept in memory.** A restarted session would leave its old rules behind. Rejected for "rules whose `source` is in my folder".
- **Applying each file on its own,** leaving out the files that fail. The hub's set is atomic, and `rules apply` applies whole folders. Rejected.

**Counts and problems**

- **A hub endpoint for 10-second and 5-minute windows and p95.** A hub API and SQL percentiles for one terminal view, when every terminal state already arrives on the stream. Rejected.
- **Problems on `EventSummary` rows.** Rows carry no bodies (ADR-0015 §7), and every dashboard tab would pay for them. Rejected for one detail read per failed event.

**`.env.local`**

- **`.env.development.local`,** which Next.js and Vite prefer in development. `node --env-file=.env.local`, and so the examples, would never see it. Rejected.
- **A sidecar backup file.** Another file holding a token, for git to ignore. Rejected.
- **Leaving the dev token after quitting.** The app would then point at a hub that no longer exists, and its real pairing would be gone. Rejected.

**Signing in for `o`**

- **The operator token in the URL.** The hub's master credential in browser history. Rejected.
- **Trusting loopback.** Any local process, and any web page through the browser, would act as the operator. Rejected.
- **The sign-in panel,** with the token file's path. The token is in a temporary folder, and the CLI never prints a secret. Rejected.

## Consequences

- **`koopla dev` runs the hub binary.** Without `koopla-hub` installed it stops with ADR-0032's install tries, like `koopla daemon`. The npm CLI still doesn't ship the hub.
- **A dev hub lives exactly as long as its owner's session,** wherever it's stopped from, and leaves nothing behind but a stale pointer after a crash, which the next run clears.
- **Two or more apps talk through one dev hub,** each session applying its own folder's rules. A joined session stops when the owner quits.
- **`.env.local` holds the dev pairing only while `koopla dev` runs,** with what it replaced in a comment line.
- **The counts are the view's own.** A joined view's 5-minute figures fill in over its first 5 minutes.
- **The hub gains `--stop-with-stdin`, sign-in links, one table and one schema definition.** The dashboard gains the fragment sign-in. ADR-0007 §2 gains its one exception.
- **The kit gains a full-screen toolkit and JSON Lines.** Other commands can use them; no other command needs to.
- **ADR-0006 §6** gains streaming records and the Ctrl-C stop line for `koopla dev`. **ADR-0016 §5** gains the dev block. **ADR-0017 §3**'s `source` is an absolute path under `koopla dev`.
- **The Designer adds** the words for `E-DEV-ALREADY-RUNNING` to `cli-dev.md`, and the refused-link line to `dashboard-sign-in.md`, during the PR.

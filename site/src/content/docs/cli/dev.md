`koopla dev` runs a throwaway hub for this app while you build it. It starts `koopla-hub` on `localhost:7400` with a fresh home that nothing keeps, pairs the app in this folder, loads the rule files in `rules/`, and shows apps, events and rules live until you quit. Saving a rule file loads it again. Quitting stops the hub and puts `.env.local` back as it was.

A second `koopla dev` in another app's folder joins the hub the first one started, so the two apps can talk. When the first one quits, the hub stops for both.

The CLI doesn't ship the hub. It looks for `koopla-hub` as [`koopla daemon start`](/docs/cli/daemon-start/) does: `KOOPLA_HUB_BIN`, then the `PATH`, then `~/.local/bin`.

## Examples

Watch this app's traffic in the full-screen view:

```console
$ npx koopla dev
```

Print a log instead, for a screen reader, a split pane or a recording. With `NO_COLOR=1` it uses words instead of glyphs:

```console
$ NO_COLOR=1 npx koopla dev --log
```

Stream JSON Lines to another program:

```console
$ npx koopla dev --json
```

## What it prints

```console
$ npx koopla dev

✓ Started a hub on localhost:7400  throwaway · nothing is kept after you quit
✓ Paired shop with localhost:7400  3 actions · 2 events · token in .env.local
✓ Loaded 14 rules from rules/  watching for changes
```

Then the full-screen view opens: the apps, the live events and the rules. Pairing writes `KOOPLA_TOKEN` and `KOOPLA_HUB` to `.env.local` in a block of its own, with a comment saying what they replaced. When you quit, it prints:

```console
✓ Stopped the hub on localhost:7400  1204 events in 12m 4s · 41 failed

Nothing here is kept · npx koopla rules apply sends your rules to a real hub
```

- **No `koopla.json`** starts anyway with nothing paired: [`W-DEV-NO-MANIFEST`](/docs/errors/dev-no-manifest/).
- **No rule files** in `rules/`: [`W-DEV-NO-RULES`](/docs/errors/dev-no-rules/). The first file you save there loads.
- **A rule file that doesn't pass the check** is named with its line and problem, and the hub runs without the folder's rules until you fix it.
- **A hub that can't start** is [`E-DEV-HUB-START`](/docs/errors/dev-hub-start/), and **one that stops under the view** is [`E-DEV-HUB-STOPPED`](/docs/errors/dev-hub-stopped/).
- **Another `koopla dev` in this folder** is [`E-DEV-ALREADY-RUNNING`](/docs/errors/dev-already-running/).

### Views

The full screen runs when stdin and stdout are terminals, `TERM` isn't `dumb` and the terminal is at least 100 × 24. Otherwise, or with `--log`, it prints a log, one line per delivery, event or change. A terminal made smaller than 100 × 24 switches to the log, and back once it is big enough again. `--json` wins over `--log`.

### Keys

| Key              | Does                                                        |
| ---------------- | ----------------------------------------------------------- |
| `1` `2` `3`      | Focus Apps, Live events, Rules                              |
| Tab, Shift-Tab   | Next pane, previous pane                                    |
| `↑` `↓`, `k` `j` | Move the selection, or scroll a detail                      |
| `g` `G`          | Top, bottom                                                 |
| Enter, Esc       | Open the app, event or rule; go back one step               |
| `/`              | Filter Live events                                          |
| `p`              | Pause or resume Live events                                 |
| `r`              | Replay the failed calls of what's selected                  |
| `o`              | Open what's selected in the dashboard, signed in            |
| `t`              | Test the selected rule                                      |
| `e`              | Edit the rule's file in `$VISUAL` or `$EDITOR`, at its line |
| `?`              | Help                                                        |
| `q` `q`, Ctrl-C  | Quit                                                        |

The log takes only `q` `q` and Ctrl-C.

### Exit codes

| Code | When                                                             |
| ---- | ---------------------------------------------------------------- |
| 0    | You quit with `q`                                                |
| 1    | The hub didn't start or stopped, or the folder can't be used     |
| 130  | Ctrl-C. It still prints the stop line and puts `.env.local` back |
| 143  | SIGTERM, the same way                                            |

### JSON

With `--json`, stdout is JSON Lines: one object per line, each with `type` and `at`. It starts with `started` (`hub`, `joined`, `paired`, `rules`, `warnings`), then `delivery`, `event`, `app`, `contract` and `rules` records as things happen, and ends with `stopped`: `ok`, `events`, `failed`, `duration_ms`, `warnings` and `next`, or `ok: false` and the `error`.

```json
{"type":"started","at":"2026-12-12T14:28:00.000Z","hub":"http://localhost:7400","joined":false,"paired":"shop","rules":1,"warnings":[]}
{"type":"stopped","at":"2026-12-12T14:40:04.000Z","ok":true,"events":1204,"failed":41,"duration_ms":724000,"warnings":[],"next":["koopla rules apply"]}
```

## See also

- [Rules](/docs/rules/) for rule files.
- [`koopla rules apply`](/docs/cli/rules-apply/) sends your rules to a real hub.
- [`koopla replay`](/docs/cli/replay/) for replays on any hub.

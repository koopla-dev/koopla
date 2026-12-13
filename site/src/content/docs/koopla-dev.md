---
title: Develop with koopla dev
description: Run a throwaway hub beside the app you're building, with its apps, events and rules live in your terminal. Rule files load when you save them, and quitting leaves nothing behind.
---

`koopla dev` is the hub for the time you're building an app. Run it in the app's folder and it starts a hub nobody else uses, pairs the app with it, loads your rule files, and shows the apps, the events and the rules live in your terminal. Save a rule file and it loads. Quit and the hub is gone, with `.env.local` as it was before.

It is for development only. To keep a hub across restarts, run the [local daemon](/docs/local-daemon/); to share one, [self-host](/docs/self-hosting/) it. [`koopla dev`](/docs/cli/dev/) in the CLI reference has its flags, output, exit codes and JSON.

## Start it

`koopla dev` runs `koopla-hub`, which the CLI doesn't ship. Install it as for the local daemon ([Install it](/docs/local-daemon/#install-it)): the CLI looks in `KOOPLA_HUB_BIN`, the `PATH`, then `~/.local/bin`.

In the app's folder, the one with `koopla.json`:

```console
$ npx koopla dev

✓ Started a hub on localhost:7400  throwaway · nothing is kept after you quit
✓ Paired shop with localhost:7400  3 actions · 2 events · token in .env.local
✓ Loaded 14 rules from rules/  watching for changes
```

The hub listens on `localhost:7400`, where the SDK looks first, or on another port when something already answers there. Its database and operator token live in a temporary folder that is deleted when it stops.

Then start or restart your app, as you always do: the SDK reads `.env.local` when it starts, so an app that was already running keeps its old token. Until it connects, the view says it's waiting for it.

## Two apps on one hub

Run `koopla dev` in a second app's folder, in another terminal. It joins the hub the first one started, instead of starting its own, so the two apps can call each other:

```console
$ npx koopla dev

✓ Joined the dev hub on localhost:7400  started in ~/shop · it stops when that one quits
✓ Paired invoicer with localhost:7400  1 action · 0 events · token in .env.local
```

Both views show the same hub. Each loads its own folder's `rules/` into it, so the hub runs the rules of every folder that has a `koopla dev` open. When a joined one quits, its rules go. When the first one quits, the hub stops, and every other view says so with [`E-DEV-HUB-STOPPED`](/docs/errors/dev-hub-stopped/).

## What happens to .env.local

Pairing writes the dev hub's `KOOPLA_TOKEN`, and `KOOPLA_HUB` when the hub isn't on 7400, to `.env.local`, as [`koopla pair`](/docs/cli/pair/) does. If the app was already paired with another hub, those values are replaced, and one comment line at the end of the file says what they were:

```text title=".env.local"
KOOPLA_APP_URL=http://localhost:3000/api/koopla
KOOPLA_TOKEN=kpl_live_<the dev token>
KOOPLA_HUB=http://localhost:7411
# koopla dev (pid 4242) puts back what it replaced when it quits: {"wrote":{…},"saved":{…}}
```

When `koopla dev` quits, however it quits, it puts back each value it replaced and takes out the comment. A value you changed meanwhile is left as you set it. If it can't, because the process was killed, the next `koopla dev` in the folder puts the file back before it starts. Every other line stays as it was.

One `koopla dev` per folder: a second one in the same folder stops with [`E-DEV-ALREADY-RUNNING`](/docs/errors/dev-already-running/).

## Rules load when you save them

`koopla dev` watches `rules/` in the folder it runs in, the folder [`koopla rules apply`](/docs/cli/rules-apply/) reads, and applies it 300 ms after your last save. It checks every file first, as `rules apply` does. When one file has a problem, the view names the file, its line and the problem, and the hub keeps the rules it had until the folder passes again. With no `rules/` folder yet, the first file you save there loads.

A rule that calls an app nobody has paired yet fails the check. It loads by itself once that app pairs, as when you start `koopla dev` in its folder.

In the full screen, `t` tests the selected rule on the newest event it listens for, as its file reads now, and `e` opens its file in `$VISUAL` or `$EDITOR` at the rule's line.

## The views

| View        | When                                                                                                     |
| ----------- | -------------------------------------------------------------------------------------------------------- |
| Full screen | stdin and stdout are terminals, `TERM` isn't `dumb`, and the terminal is at least 100 columns by 24 rows |
| Log         | `--log`, or when the full screen can't run: one line per delivery, event or change                       |
| JSON Lines  | `--json`: one object per line, for another program                                                       |

The full screen has three panes: Apps, Live events, and on the right the selected app's details, an event, or the rules. From 100 to 139 columns, the right pane takes the Live events pane's place while it's open. Making the terminal smaller than 100 × 24 switches to the log, and it switches back once the terminal is big enough again, with the same selection, filter and pause.

The view never captures the mouse, so your terminal's own selection and copy work as usual for ids and payloads.

## Keys

| Key                | Where                   | Does                                                                |
| ------------------ | ----------------------- | ------------------------------------------------------------------- |
| `1` `2` `3`        | anywhere                | Focus Apps, Live events, Rules                                      |
| Tab, Shift-Tab     | anywhere                | Next pane, previous pane                                            |
| `↑` `↓`, `k` `j`   | a list or a detail      | Move the selection, or scroll a detail one line                     |
| PgUp, PgDn         | a list or a detail      | One page                                                            |
| `g` `G`, Home, End | a list or a detail      | Top (in Live events, back to live), bottom                          |
| Enter              | a list                  | Open the app, event or rule                                         |
| Esc                | anywhere                | Close help, clear or close the filter, go back one step             |
| `/`                | anywhere                | Filter Live events                                                  |
| `p`                | anywhere                | Pause or resume Live events                                         |
| `r`                | anywhere                | Replay the failed calls of the selected app, event or rule          |
| `o`                | anywhere                | Open what's selected in the dashboard, signed in                    |
| `t`                | Rules, a rule           | Test the selected rule                                              |
| `e`                | Rules, a rule, an event | Edit the rule's file in `$VISUAL` or `$EDITOR`, at its line         |
| `?`                | anywhere                | Open or close the list of keys                                      |
| `q`                | anywhere                | Quit: press it twice within 2 seconds                               |
| Ctrl-C             | anywhere                | Quit at once. It still stops the hub and puts `.env.local` back too |

Keys answer within 100 ms, at 50 events a second too. In the log, only `q` twice and Ctrl-C act.

`r` replays with the rules running now, at once, without asking. `o` opens the page for what's selected with a link that signs your browser in once, within 60 seconds. Over SSH, or on Linux without a display, it opens nothing and says so.

## With a screen reader

A full screen that redraws itself reads poorly with a screen reader. Use the log, with no colour, for one line per change, with words instead of symbols:

```console
$ NO_COLOR=1 npx koopla dev --log

ok    Started a hub on localhost:7400  throwaway, nothing is kept after you quit
ok    Paired shop with localhost:7400  3 actions, 2 events, token in .env.local
ok    Loaded 1 rule from rules/  watching for changes
ok    14:28:03.255  shop.order.paid -> invoicer.create_invoice  delivered in 41 ms  evt_01KC2D4F6H8J0K2M4N6P8Q0R2S
none  14:28:06.300  stock.level.low  no rule listens for it  evt_01KC2D7E9F1G3H5J7K9M1N3P5Q
```

Each line starts with a word (`ok`, `fail`, `retry`, `live`, `off`, `wait`, `none`, `warn`), then the time, what happened and the event's id. Problems follow on their own lines. Nothing in the view needs colour: every status has its word or symbol, and the focused pane has a heavier frame.

## When you quit

```console
✓ Stopped the hub on localhost:7400  1204 events in 12m 4s · 41 failed

Nothing here is kept · npx koopla rules apply sends your rules to a real hub
```

The hub, its database and its operator token are gone, and `.env.local` is as it was. The rule files stay in `rules/`, ready for [`koopla rules apply`](/docs/cli/rules-apply/) on a real hub.

## Troubleshooting

- **No `koopla.json` here:** it starts with nothing paired. Describe the app first with [`koopla init`](/docs/cli/init/). [`W-DEV-NO-MANIFEST`](/docs/errors/dev-no-manifest/)
- **No rules in `rules/`:** add a rule file there and it loads when you save it. [`W-DEV-NO-RULES`](/docs/errors/dev-no-rules/)
- **`koopla-hub` isn't installed:** [`E-HUB-BINARY-MISSING`](/docs/errors/hub-binary-missing/), or [`E-HUB-BINARY-INVALID`](/docs/errors/hub-binary-invalid/) when what it found isn't the hub. A hub of another version than the CLI is [`W-VERSION-SKEW`](/docs/errors/version-skew/).
- **The hub didn't start:** [`E-DEV-HUB-START`](/docs/errors/dev-hub-start/) gives the hub's own reason.
- **The hub stopped under the view:** [`E-DEV-HUB-STOPPED`](/docs/errors/dev-hub-stopped/).
- **Another `koopla dev` runs in this folder:** [`E-DEV-ALREADY-RUNNING`](/docs/errors/dev-already-running/).
- **`.env.local` is in git:** pairing refuses to write a token there. [`E-ENV-FILE-TRACKED`](/docs/errors/env-file-tracked/)
- **The app still talks to another hub:** restart it, so the SDK reads `.env.local` again. When `KOOPLA_TOKEN` or `KOOPLA_HUB` is set in your shell, it wins over the file: [`W-ENV-SHADOWED`](/docs/errors/env-shadowed/).

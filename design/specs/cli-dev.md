# CLI: `koopla dev`, every state (BORG-423)

The "koopla dev (terminal UI)" artboard (`design/artboards/cli/dev.png`, `design/source/CliDev.dc.html`) is the target for the full-screen view: the status bar, the three panes, the app details, the rules list, the help bar, the help overlay and the toasts. This spec covers what the board leaves open: when the view is full screen and when it is a log, sizes, focus and keys, the event detail and replay, rule reloads and tests, every empty, loading and error state, colour and no colour, and the exact log line. It follows [`cli/OUTPUT.md`](../../cli/OUTPUT.md) and reuses the words of [`dashboard-events.md`](dashboard-events.md) §1 and §5, [`dashboard-rules.md`](dashboard-rules.md) §8 and [`cli-replay.md`](cli-replay.md), so the terminal and the dashboard say the same thing. Where this spec and the board differ, §16 says why.

Samples are shown without ANSI. Styles are named by role, as in OUTPUT.md §2: **bold**, dim (bright black), green, red, yellow. Sample data is made up. `cli/src/commands/dev/copy.ts` holds every string here; like `koopla replay`, the CLI keeps its own copy of the dashboard's delivery words, and a unit test checks them against the outcomes in `hub-api.schema.json`.

---

## 1. Which view runs

| View            | When                                                                                                                          |
| --------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| **Full screen** | stdin and stdout are both TTYs, `TERM` isn't `dumb`, no `--json`, no `--log`, and the terminal is at least **100 × 24** cells |
| **Log, pretty** | stdout is a TTY but the full screen can't run (too small, stdin isn't a TTY, or `--log`), or forced colour on a non-TTY       |
| **Log, plain**  | stdout isn't a TTY (without `FORCE_COLOR`), or `TERM=dumb`, or `--log` with `NO_COLOR` / `--no-color`                         |
| **JSON Lines**  | `--json`                                                                                                                      |

- Precedence: `--json` > `--log` > the TTY and size checks. Colour inside each view follows OUTPUT.md §4.
- **`--log`** is a new flag on `dev` only: "Print a log instead of the full-screen view". It is there for screen readers (§14), split panes and recording a session. `koopla dev --help` lists it.
- `NO_COLOR` in a TTY keeps the full screen, without colour (§12).
- **Resizing switches views live.** Below 100 × 24 the full screen closes (§11). Back at 100 × 24 or more for 300 ms, it opens again with the same focus, selection, filter and pause.

## 2. Starting and stopping

Starting runs as ordinary steps (spinner, then a result line, OUTPUT.md §6) **before** the full screen opens, so a failure is a normal error block in the scrollback, and the steps stay in the scrollback after quitting.

```text
$ npx koopla dev

✓ Started a hub on localhost:7400  throwaway · nothing is kept after you quit
✓ Paired shop with localhost:7400  3 actions · 2 events · token in .env.local
✓ Loaded 14 rules from rules/  watching for changes
```

- Spinners: `Starting a hub`, `Pairing shop`, `Loading rules`.
- **Another port** (the Architect decides when): `✓ Started a hub on localhost:7411  throwaway · 7400 is in use · nothing is kept after you quit`.
- **A dev hub is already running** (another `koopla dev` in another app's folder): this run joins it instead of starting a second hub, so the two apps can talk. `✓ Joined the dev hub on localhost:7400  started in ~/invoicer · it stops when that one quits`. The view is the same.
- **No `koopla.json` here:** start anyway, with nothing paired. `! No koopla.json here, so no app was paired`, fix line `    Describe this app first: npx koopla init`. Code `W-DEV-NO-MANIFEST`.
- **No rule files:** `! No rules in rules/ yet`, fix line `    Add a rule file there and it loads when you save it`. Code `W-DEV-NO-RULES`. The rules folder is the one `koopla rules apply` uses by default.
- **Rule files that don't pass the check:** start anyway, with no rules running. `! 1 rule file didn't load · the hub runs without it until it does`, then each problem as `cli-rules.md` words a check failure (file, line, message). The Rules pane shows it (§8).
- **Failures** that stop the start are error blocks on stderr, then exit: the manifest's (`E-MANIFEST-INVALID`, `E-MANIFEST-YAML`) and pairing's errors as `cli-pair.md` words them, unchanged; a hub that can't start is new: `✕ Couldn't start a hub` with the reason as the why, `E-DEV-HUB-START`, exit 1.

**Quitting** (§4) leaves the full screen and prints, on stdout:

```text
✓ Stopped the hub on localhost:7400  1204 events in 12m 4s · 41 failed

Nothing here is kept · npx koopla rules apply sends your rules to a real hub
```

- Joined: `✓ Left the dev hub on localhost:7400  it keeps running for ~/invoicer`.
- `· 41 failed` only when not 0. The last line is the closing hint (OUTPUT.md §9.7), dim with the command green.
- Exit codes: `q` 0, Ctrl-C 130, SIGTERM 143. **Ctrl-C prints the stop line too** (a deviation from OUTPUT.md §6: Ctrl-C is how a dev server is normally stopped, and the line says the hub is gone).

**The hub stops under the view** (a joined hub whose owner quit, or the hub fails): the full screen closes and prints

```text

  ✕ The dev hub on localhost:7400 stopped
    It was started in ~/invoicer, and that koopla dev quit.

    Try
    · start your own: npx koopla dev

  E-DEV-HUB-STOPPED · koopla.dev/docs/errors/dev-hub-stopped
```

Exit 1. For a hub that failed, the why is its last error, in the hub's words. A joined hub that stops answering first shows `↻ reconnecting` in the status bar (§3.1); after 3 failed reads in a row, the block above.

## 3. The screen

```text
row 1        status bar
rows 2..H-1  panes, frames included
row H        help bar (and toasts)
```

- One cell of margin left and right, one cell between panes. No blank rows: every row is content.
- **The board's window chrome** (`~/shop · koopla dev · 160×44`) is the terminal's own title bar. The view doesn't draw it or set the title.

| Layout      | Width        | Apps pane              | Right pane (details, event, rules)                 | Live events pane     |
| ----------- | ------------ | ---------------------- | -------------------------------------------------- | -------------------- |
| **Full**    | 140 and over | 38 cells               | `round(W × 0.28)`, at least 40, at most 56         | the rest (58 at 140) |
| **Compact** | 100 to 139   | 28 cells, no sparkline | takes the Live events pane's place while open (§4) | the rest             |

At the board's 160 × 44: Apps 38, Live events 73, right pane 45, which is the board's proportion.

### 3.1 Status bar

`koopla dev │ localhost:7400 ● online │ 8 apps · 1 offline │ 14 rules │ 11.4 ev/s ▃▄▄▆▅▆▇▆▆▇▆▇               14:28:04`

- Green background, black text, bold. The `koopla dev` segment is reversed (green text on black), as on the board. Separators `│`.
- **The hub** is its address, as every command names it (the board's `hub.local` is sample data). `● online`; a joined hub that stopped answering: `↻ reconnecting`.
- **Apps:** `8 apps`, then `· 1 offline` when not 0. `1 app`.
- **Rules:** `14 rules`, then the first that applies of `· 1 file not loaded` and `· 2 paused`. `1 rule`.
- **Rate:** events published per second, averaged over the last 5 s, one decimal (`11.4 ev/s`), a whole number from 100. The sparkline is 12 cells, one per 5 s, so it covers the last minute, scaled to its own maximum.
- **Clock:** local `HH:MM:SS`, right-aligned, ticking once a second.
- **Too narrow:** drop the sparkline, then the clock, then the rate, then the rules segment. `koopla dev`, the hub and the apps always show.

### 3.2 Panes

- Frames are box-drawing lines. **The focused pane** has a heavy frame (`┏━┓┃┗┛`) in green; the others a light rounded one (`╭─╮│╰╯`) in dim. Focus shows by the frame's weight as well as its colour.
- **The title sits in the top border** at column 2, with one space either side: `╭─ [1] Apps ──────╮`. Focused: green and bold. Unfocused: dim. (The board clips its titles; see §16.)
- Inside: one cell of padding left and right. The last inner row is the pane's **footer**: hints and scroll counts, dim.
- **Scroll counts** in a footer, right-aligned: `↑ 3 more · ↓ 12 more`, only the parts that aren't 0 (OUTPUT.md §1's list form).

### 3.3 Help bar

`[1] apps  [2] events  [3] rules  [/] filter  [p] pause  [r] replay failed  [o] open in browser  [?] help  [q] quit`

- Each key is shown as a cap: the key, one space either side, in reverse video, then one space and the label in default fg, then two spaces. (Brackets above only mark the cap in this text sample.)
- **Pressed** state, as on the board: the label goes bold for the focused pane's number, for `/` while filtering, for `?` while help is open, and for `p` while paused, whose label then reads `resume`.
- **Under 120 cells**, `replay failed` shortens to `replay` and `open in browser` to `open`. The bar then fits 100 cells.
- **Toasts** (§9) sit at the right end of the bar, as on the board. When the toast and the bar don't both fit, the toast takes the bar's place from the left, and only `? help  q quit` stay at the right.

## 4. Focus and keys

**Focus order** (Tab, and Shift-Tab back): Apps → Live events → the right pane → Apps. `1`, `2` and `3` jump to Apps, Live events and Rules. Starting focus: Apps, with the current app selected.

**What the right pane shows** follows what was opened last:

| After                        | The right pane shows                 | Its title                    |
| ---------------------------- | ------------------------------------ | ---------------------------- |
| moving in Apps (the default) | the selected app's details (§5.2)    | `Budget details`             |
| Enter on an app              | the same, and focus moves into it    | `Budget details`             |
| Enter on an event            | that event (§7), focus moves into it | `shop.order.paid · 14:28:03` |
| `3`                          | the rules list (§8)                  | `[3] Rules`                  |
| Enter on a rule              | that rule (§8.2)                     | `invoice-to-budget`          |

Esc goes back one step: from a rule to the rules list, from an event or app details to the pane it was opened from. In compact layout the right pane takes the Live events pane's place while it's open, and Esc or `2` brings Live events back.

| Key               | Where                   | Does                                                                                      |
| ----------------- | ----------------------- | ----------------------------------------------------------------------------------------- |
| `1` `2` `3`       | anywhere                | focus Apps, Live events, Rules                                                            |
| Tab, Shift-Tab    | anywhere                | next pane, previous pane                                                                  |
| `↑` `↓`, `k` `j`  | a list or a detail      | move the selection, or scroll a detail one line                                           |
| PgUp PgDn         | a list or a detail      | one page                                                                                  |
| `g` `G`, Home End | a list or a detail      | top (in Live events: back to live, §6.3), bottom                                          |
| Enter             | a list                  | open the app, event or rule                                                               |
| Esc               | anywhere                | close help, clear or close the filter, go back one step                                   |
| `/`               | anywhere                | filter Live events (§6.5); focus moves there                                              |
| `p`               | anywhere                | pause or resume Live events (§6.4)                                                        |
| `r`               | anywhere                | replay failed calls for what's selected (§7.2)                                            |
| `o`               | anywhere                | open what's selected in the dashboard (§9)                                                |
| `t`               | Rules, a rule           | test the selected rule (§8.3)                                                             |
| `e`               | Rules, a rule, an event | edit the rule's file in `$VISUAL` or `$EDITOR`, at its line (§8.4)                        |
| `?`               | anywhere                | open or close the help overlay                                                            |
| `q`               | anywhere                | first press: toast `Press q again to quit · ctrl+c also works`; a second within 2 s quits |
| Ctrl-C            | anywhere                | quits at once                                                                             |

- Keys answer within 100 ms, at 50 events per second too.
- Unknown keys do nothing. Typing goes to the filter only while its input is open.
- **No mouse.** The view doesn't capture the mouse, so the terminal's own selection and copy keep working for ids and payloads. The board's clickable keys demonstrate the shortcuts.

### 4.1 The help overlay

Centred, 62 cells wide, heavy green frame, title `Keys` in green. Two columns, keys in bold (12 cells), meanings in default fg:

```text
1 2 3        focus apps, events, rules
tab          next pane · shift+tab goes back
↑ ↓  j k     move the selection
pgup pgdn    a page · g top and live · G bottom
enter        open the app, event or rule
esc          back · closes the filter and this
/            filter events
p            pause or resume the stream
r            replay failed calls for what's selected
o            open what's selected in the dashboard
t            test the selected rule
e            edit the selected rule in $EDITOR
q            quit · press twice · ctrl+c quits at once

esc close
```

While it's open, only Esc, `?`, `q` and Ctrl-C act. The stream keeps updating behind it.

## 5. Apps

### 5.1 The Apps pane

`[1] Apps`, one row per app on the hub:

```text
● Shop            ▃▅▂▆▃▇▅     92/m
○ Old CRM         ·······  offline
● Budget          ▇▃▁▁▁▂▁  contract
```

| Column | Width | Content                                                                                                                                         |
| ------ | ----- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| symbol | 1     | `●` online, `○` offline or waiting                                                                                                              |
| name   | fill  | the app's display name (15 cells in full layout, 13 in compact); cut at the end with `…`                                                        |
| spark  | 7     | full layout only. Calls and events involving the app, in 7 buckets of 10 s (the last 70 s), scaled to the app's own maximum. Offline: `·······` |
| meta   | 8     | right-aligned, see below                                                                                                                        |

| App state                                    | Symbol    | Meta            | Spark         |
| -------------------------------------------- | --------- | --------------- | ------------- |
| online                                       | `●` green | `92/m`, dim     | dim           |
| online, its manifest breaks rules (ADR-0022) | `●` red   | `contract`, red | red           |
| offline (ADR-0031: its calls are held)       | `○` dim   | `offline`, dim  | `·······` dim |
| paired this session, not connected yet       | `○` dim   | `waiting`, dim  | `·······` dim |

- **`/m`** counts calls and events involving the app in the last 60 s. From 10000: `12k/m`.
- **Order:** the app `koopla dev` paired first, then the rest in the order they joined the hub. Rows never reorder while you watch.
- **Selected row:** green background, black text for every column, as on the board. It stays marked when another pane has focus.
- **Footer:** `↑↓ select · enter open`, and the scroll counts when the list is longer than the pane.

### 5.2 App details (the right pane)

As on the board:

```text
Budget v3.1.0 · desktop
WebSocket, dials out

ACTIONS
  add_row()
  sync_row()
EVENTS
  none
CONTRACT
  ✕ v3.1.0 breaks 2 rules
    add_row.output.amount  number → string
    add_row.output.currency  removed
LAST 5 MIN
  0 ok  41 failed  p95 41 ms
```

- **Name** bold, then `v3.1.0 · desktop` dim. Kinds: `web app`, `desktop`, `mcp`, and later `adapter`, `os bridge`.
- **How it's reached**, dim: `HTTP + webhooks`, `WebSocket, dials out`, `MCP tools`.
- **Offline** adds a line under it: `○ offline 12 min · 3 calls held`, dim. `held` counts the calls waiting for it (ADR-0031 §4). With none held: `○ offline 12 min`.
- **Waiting** (paired, never connected): instead of the sections, `Waiting for Shop to connect` bold, then `Start it, or restart it if it's running: the SDK reads .env.local when it starts.`
- **Section labels** (`ACTIONS`, `EVENTS`, `CONTRACT`, `LAST 5 MIN`) are dim capitals with one blank line before each, as on the board. Items at indent 2. Actions end in `()`. Events without the app prefix. Empty: `none`, dim.
- **Contract:** `✓ v2.4.1 passing` green; `✕ v3.1.0 breaks 2 rules` red, then each breaking finding at indent 4, its path in default fg and the change dim, in `cli-test.md`'s words; offline: `– not checked while offline`, dim. **Up to 3 findings** show; with more, 2 then `… and 2 more · enter to see all`. With focus in the pane, all of them show.
- **Last 5 min:** `{n} ok` green, `{n} failed` red when not 0 and dim when 0, `p95 41 ms` dim. No calls yet: `no calls yet`, dim.
- **Long content** scrolls when the pane has focus, with the footer's scroll counts.

## 6. Live events

### 6.1 Rows

`[2] Live events`. **One row per delivery** (an event's call to one action), newest at the top; an event with no delivery still gets one row.

```text
14:28:04  notes.entry.saved → crm.upsert_contact          ↻ retry 2/5
14:28:03  shop.order.paid → invoicer.create_invoice        ✓ 41 ms
14:27:48  invoicer.invoice.created → budget.add_row        ✕ schema
14:27:47  stock.level.low                                  – no rule
```

| Column | Width | Content                                                          |
| ------ | ----- | ---------------------------------------------------------------- |
| time   | 8     | when the event arrived, local `HH:MM:SS`, dim                    |
| gap    | 2     |                                                                  |
| route  | fill  | `{app}.{event}` default fg, `→` dim, `{app}.{action}` default fg |
| gap    | 2     |                                                                  |
| status | 16    | left-aligned, from §6.2                                          |

- **A route too long for its column** keeps the action whole and shortens the event from its end with `…`; when the action alone doesn't fit, it is cut at its end too. The detail (§7) and the log (§13) always show both whole.
- **A row updates in place** as its delivery moves on (`◌ sending` → `✓ 41 ms`). Rows never reorder. Deliveries of one event sit together, in rule order.
- **Replayed calls** (§7.2) arrive as new rows at the top, with the replay's time.

### 6.2 Status words

The dashboard's words (`dashboard-events.md` §1), shortened to fit 16 cells:

| Delivery                           | Status               | Colour  |
| ---------------------------------- | -------------------- | ------- |
| delivered                          | `✓ 41 ms`, `✓ 1.2 s` | green   |
| retrying                           | `↻ retry 2/5`        | default |
| sending, or a first attempt        | `◌ sending`          | dim     |
| queued (its app is offline)        | `◌ queued`           | dim     |
| held by a paused rule              | `❚ paused`           | dim     |
| no rule matched the event          | `– no rule`          | dim     |
| the event broke its app's contract | `✕ contract`         | red     |
| failed, `output_invalid`           | `✕ schema`           | red     |
| failed, `input_invalid`            | `✕ input schema`     | red     |
| failed, `app_error`                | `✕ app error`        | red     |
| failed, `bad_response`             | `✕ bad response`     | red     |
| failed, `timeout`                  | `✕ timeout`          | red     |
| failed, `unreachable`              | `✕ unreachable`      | red     |
| failed, `refused`                  | `✕ refused`          | red     |
| failed, `interrupted`              | `✕ interrupted`      | red     |
| failed, `mapping_error`            | `✕ map failed`       | red     |
| failed, `expired`                  | `✕ expired`          | red     |
| failed, `outcome_unknown`          | `✕ no outcome`       | red     |
| failed, `rule_removed`             | `✕ rule removed`     | red     |

Durations as the dashboard: `38 ms`, `1.2 s` from 1,000 ms, `12 s` from 10 s.

### 6.3 Following and holding

- **Live by default:** new rows push in at the top and the pane shows the newest. With focus in the pane, the top row is selected and the selection stays on the newest row.
- **Moving down** (`↓`, PgDn, `G`) holds the pane: rows stop moving under the selection, and the title reads `[2] Live events · holding · 37 new`. `g`, Home, or `↑` from the top row goes back to live.
- **The redraw is capped at 10 a second.** Rows that arrive between frames come in together, so at 50 events per second the pane moves in steps of about 5 rows, never row by row.
- **Kept in the pane:** the newest 5000 rows. Older ones leave the bottom; the dashboard still has them (`o`).

### 6.4 Pause

- `p` freezes the pane at once, wherever it is. Title `[2] Live events · paused · 312 new`; the help bar's `p` reads `resume`, bold.
- Everything else keeps updating: the status bar, Apps, the details, and rows already shown (their statuses).
- `p` again goes back to live with the new rows in place.

### 6.5 Filter

- `/` opens the input on the pane's first inner row, as on the board: `/ filter: budget▌ · 4 match`. `filter:` dim, the text green, the cursor a block, the count dim.
- It matches, case-insensitive, any part of the event name, the action, the event id or the status words (`fail`, `retry`, `no rule`). It applies to new rows as they arrive.
- Enter closes the input and keeps the filter: the line reads `/ budget · 4 match · esc clears`. Esc while typing, or Esc on the pane afterwards, clears it.
- **No match:** the pane reads `No events match "budget"` and, dim, `esc clears the filter`.

## 7. One event

### 7.1 The event detail (the right pane)

Enter on a row opens its event. Title on the border: `shop.order.paid · 14:28:03`.

```text
evt_01KC2D4F6H8J0K2M4N6P8Q0R2S
from Shop · received 14:28:03

✓ Received  14:28:03.214 · schema ✓
✓ Matched 2 rules  invoice-on-order, invoice-to-budget
✓ invoicer.create_invoice
    200 OK in 41 ms
✕ budget.add_row
    output breaks contract v3.1.0 · gave up after 5 of 5

PAYLOAD
  {
    "order_id": "ord_8812",
    "total": 42.5
  }

CALL invoicer.create_invoice · rule invoice-on-order
INPUT SENT
  { … }
RESPONSE · attempt 1 · 14:28:03.241
  { … }

CALL budget.add_row · rule invoice-to-budget
INPUT SENT
  { … }
ATTEMPTS
  1 · 14:28:03.240 · ✕ output breaks contract v3.1.0
  …
  5 · 14:29:10.002 · ✕ output breaks contract v3.1.0
RESPONSE · attempt 5 · 14:29:10.002
  { … }
  ✕ /amount: must be a number
```

- **Header:** the event id dim and whole; `from Shop · received 14:28:03` with the app bold.
- **The timeline** uses the dashboard's steps and sub lines exactly (`dashboard-events.md` §5.2), with the CLI's symbols: `✓` green, `✕` red, `↻` default, `◌` and `❚` and `–` dim. A call's sub line sits on its own line at indent 4, because the action and its sub line together don't fit 40 cells. Failed sub lines are red, the rest dim.
- **Payload** and each call's **Input sent** and **Response** are pretty-printed JSON, 2-space indent, keys bold, everything else in default fg. A line wider than the pane wraps at its edge and continues at its own indent plus 2. Never cut.
- **One `CALL` section per delivery**, in rule order, as the dashboard's §5.4: `INPUT SENT`, or `MAP PROBLEMS` after a map failure (red `path: message` lines), or for a delivery with no input the dashboard's words (`Not mapped yet. The rule's map runs when the rule resumes.`). **`ATTEMPTS`** shows only when there was more than one, oldest first, in the dashboard's words. **`RESPONSE`** shows the newest attempt's body, then its problems in red; `No response body`, dim, where the dashboard says so.
- **Over 200 KB,** a body shows its first 500 lines, then `… 1.2 MB in all · o opens it in the dashboard`, dim.
- **Live:** while open, the detail updates as its deliveries move on, keeping the scroll position.
- **Loading:** the header and the title from the row at once; after 300 ms a spinner line `⠹ Loading the event` under it.
- **Error:** the header, then `✕ Couldn't load this event` red, the hub's problem title dim, and `enter tries again`.
- Footer: `esc back · r replay failed · e edit rule`, and the scroll counts.

### 7.2 Replay (`r`)

One key, no question: the hub is a throwaway, and the board shows no confirm. It replays **with the current rules** (ADR-0024 `against: current`), because in `koopla dev` the files on disk are what you just changed and saved.

| Selection                              | Replays (ADR-0024 §4 `select`)                         |
| -------------------------------------- | ------------------------------------------------------ |
| an app (Apps focused, or its details)  | failed calls whose event came from it, or that call it |
| an event row, or an open event         | that event's failed calls                              |
| a rule (Rules focused, or a rule open) | failed calls for that rule                             |

Toasts, in order:

| Moment                          | Toast                                                                                                            | Colour  |
| ------------------------------- | ---------------------------------------------------------------------------------------------------------------- | ------- |
| started                         | `↻ Replaying 3 calls to budget.add_row`; several actions: `↻ Replaying 5 calls · 2 actions`                      | default |
| all delivered                   | `✓ Delivered 3 of 3 replayed calls in 1.2s`                                                                      | green   |
| some failed again               | `✕ 2 of 3 replayed calls failed again · output breaks contract v3.1.0` (the newest failure's last-attempt words) | red     |
| skips (`cli-replay.md` §3)      | `! 1 call can't be replayed · the current map of invoice-to-budget fails on it`                                  | yellow  |
| nothing failed                  | `✓ Nothing to replay for Shop`, `for this event`, `for rule invoice-on-order`                                    | green   |
| too many (`E-REPLAY-TOO-LARGE`) | `✕ 1204 failed calls is more than one replay takes · o opens the Events page`                                    | red     |
| one is running                  | `↻ A replay is running · wait for it to finish`                                                                  | default |
| the hub refused                 | `✕ Couldn't replay · {problem title}`                                                                            | red     |

The replayed calls show as new rows in Live events (§6.1).

## 8. Rules

### 8.1 The rules list (`3`)

`[3] Rules` in the right pane, as on the board:

```text
● invoice-on-order        148/m
● receipt-on-paid         131/m
↻ notes-to-crm         retrying
❚ low-stock-reminder     paused
✕ invoice-to-budget      paused

t test · e edit in $EDITOR · enter open
```

| Rule state                                     | Symbol      | Meta               |
| ---------------------------------------------- | ----------- | ------------------ |
| active                                         | `●` green   | `148/m` calls, dim |
| active, a call is retrying                     | `↻` default | `retrying`, dim    |
| paused by hand                                 | `❚` dim     | `paused`, dim      |
| paused because a manifest breaks it (ADR-0022) | `✕` red     | `paused`, red      |

- Order: as in the files, by path then by position in the file. Names cut at the end with `…`. Meta is 8 cells, right-aligned.
- **A file that didn't load** puts a block above the list, red symbol, until it loads:

  ```text
  ✕ rules/invoice-to-budget.yaml didn't load
    line 12 · /map/amount: $.total isn't in shop.order.paid
    The hub keeps the rules it had at 14:20:31.
  ```

  One block per file, problems as `cli-rules.md` words them, up to 3 then `… and 2 more`. `e` on the block opens that file at its first problem's line.

- Footer: `t test · e edit in $EDITOR · enter open`, dim.

### 8.2 One rule (Enter)

```text
invoice-to-budget
rules/invoice-to-budget.yaml:3

WHEN  invoicer.invoice.created
THEN  budget.add_row
✕ paused · budget v3.1.0 breaks it

LAST 5 MIN
  0 ok  41 failed  p95 none
```

- Name bold; file and line in blue (a path that isn't the subject); `WHEN` and `THEN` dim labels.
- State line: `● active · revision 9`, `❚ paused by hand`, `✕ paused · budget v3.1.0 breaks it`, plus `· pinned to v3.0.2` when pinned.

### 8.3 Test (`t`)

Runs the hub's preview (ADR-0026 §4) on the selected rule. Nothing is sent. The result goes under the rule, in the Test run tab's steps and words (`dashboard-rules.md` §8):

```text
TEST · nothing is sent to budget
✓ Passes the check koopla rules apply runs
✓ Event matched invoicer.invoice.created · 14:27:48
✓ Mapping produced 3 fields
✕ Input doesn't match add_row's schema: /amount must be a number
– Nothing was sent to budget.

INPUT
  { … }
```

- Spinner line `⠹ Testing invoice-to-budget` while it runs.
- The event is the newest the rule listens for, or a sample (`Sample built from invoicer v1.2.0`).
- **While the test is shown, it runs again after each reload** of the rule's file, so saving shows the new result without a key.
- Error: `✕ Couldn't run the test · {problem title}`.

### 8.4 Edit (`e`)

- Opens the rule's file in `$VISUAL`, else `$EDITOR`, at the rule's line (at the first problem's line for a file that didn't load; at the failed call's rule in an event). The full screen steps aside while the editor runs and comes back when it exits.
- Neither set: toast `! Set $EDITOR to edit from here · rules/invoice-to-budget.yaml:3`, yellow.

### 8.5 Reload on save, and contract problems as they appear

Saving a rule file applies the rules folder to the hub, as `rules apply` would, 300 ms after the last change.

| What happened                              | Toast                                                                                                                    | Also                                         |
| ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------- |
| applied                                    | `✓ Applied rules/invoice-to-budget.yaml · 1 rule changed`; several: `✓ Applied 3 rule files · 2 rules changed · 1 added` | rows update                                  |
| saved with no change                       | none                                                                                                                     |                                              |
| a file didn't load                         | `✕ rules/invoice-to-budget.yaml:12 didn't load · $.total isn't in shop.order.paid`                                       | §8.1 block, status bar `· 1 file not loaded` |
| it would break an app's contract           | `✕ invoice-to-budget would break · budget.add_row.input.amount number → string`                                          | the same block                               |
| an app published a new version, compatible | `✓ Budget published v3.1.1 · all 2 rules compatible`                                                                     | details update                               |
| an app published a breaking version        | `✕ Budget v3.1.0 breaks 2 rules · paused invoice-to-budget`                                                              | row `contract`, details' CONTRACT, rule `✕`  |
| an app went offline                        | `○ Budget went offline · its calls wait until it's back`                                                                 | row `○ offline`                              |
| an app came back                           | `● Budget is back online · 3 held calls going out`                                                                       | row `●`                                      |

A failing event (`✕ contract`) never toasts: at 50 a second it would bury everything else. Its row says it.

## 9. Toasts

- One at a time, at the right of the help bar (§3.3). A newer one replaces it.
- **`✕` and `!` toasts stay until the next key.** The rest stay 4 s (the board's 2.6 s is too short to read a whole line).
- **A toast is never the only place a fact lives:** each one repeats a row, a pane or a status-bar segment, so missing it loses nothing.
- `o`: `→ Opened http://localhost:7400/apps/budget` green, as on the board. It opens the selected app, event (`/events?event=evt_…`), rule, or the Overview. No browser (SSH, no opener): `! Can't open a browser here · http://localhost:7400/apps/budget`, yellow, so the URL can be copied.

## 10. Empty, loading and error states

| State                            | Where         | Shows                                                                                                                                   |
| -------------------------------- | ------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| starting                         | scrollback    | the steps in §2; the full screen opens only once they're done                                                                           |
| nothing paired, no app connected | Apps          | `No apps yet` bold, then `Run npx koopla dev in an app's folder and it joins this hub.`, the command green                              |
| the current app hasn't connected | Apps, details | its row `○ waiting`; the details as §5.2                                                                                                |
| no events yet                    | Live events   | `No events yet` bold, then `Events show up here the moment an app publishes one.` With no rules: `· no rules yet, so nothing is routed` |
| filter with no match             | Live events   | §6.5                                                                                                                                    |
| paused with nothing new          | Live events   | title `· paused`, rows as they were                                                                                                     |
| no rules                         | Rules         | `No rules yet` bold, then `Add a file to rules/ and it loads when you save it.`                                                         |
| a file didn't load               | Rules         | §8.1                                                                                                                                    |
| event detail loading or failed   | right pane    | §7.1                                                                                                                                    |
| test running or failed           | right pane    | §8.3                                                                                                                                    |
| a joined hub stops answering     | status bar    | `↻ reconnecting`; panes keep their last data; then §2's error                                                                           |
| app with no actions or no events | details       | `none`, dim                                                                                                                             |
| no calls in the last 5 min       | details, rule | `no calls yet`, dim                                                                                                                     |

## 11. Narrow and short terminals

- **100 × 24 is the floor.** Under it in either direction, the full screen closes and the log starts in the same terminal (pretty, §13), after one line:

  ```text
  ! The terminal is 96×40 · koopla dev needs 100×24 for the full view, so it prints a log
  ```

- In that log, `q` (twice) and Ctrl-C still quit. Growing back to 100 × 24 opens the full screen again (§1).
- **100 to 139 columns:** compact layout (§3). **24 to 29 rows:** the same panes, fewer rows; Apps scrolls.
- At 24 rows each pane has 19 list rows: 24 − status bar − help bar − 2 frame rows − footer.

## 12. Colour, no colour, no UTF-8

The 16 ANSI roles of OUTPUT.md §2, with these additions for the full screen only:

| Use                      | Colour                                       | `NO_COLOR` / `--no-color` in a TTY |
| ------------------------ | -------------------------------------------- | ---------------------------------- |
| status bar               | green background (42), black text (30), bold | reverse video, bold                |
| `koopla dev` in the bar  | black background (40), green text (32)       | bold, not reversed                 |
| selected row             | green background, black text                 | reverse video                      |
| key caps in the help bar | reverse video                                | reverse video                      |
| focused frame and title  | green, heavy lines, bold title               | heavy lines, bold title            |
| other frames and titles  | bright black, light lines                    | light lines                        |

- **Backgrounds are an exception to OUTPUT.md §2**, for the bar and the selection only, and only ANSI green and black, so the user's theme still decides the hue.
- With no colour, nothing is lost: every status has its symbol, focus has its frame weight, and selection has reverse video.
- **No UTF-8 locale** (OUTPUT.md §8): frames in `+ - |` with `=` for the focused pane's top and bottom; the plain words of §12.1 replace symbols in rows and toasts; `→` becomes `->`; `·` becomes `,`; sparklines are hidden.

### 12.1 New glyphs for OUTPUT.md §1

The PR adds these to OUTPUT.md §1, as allowed in `koopla dev` only:

| Glyph             | Meaning                                        | Colour       | Plain word |
| ----------------- | ---------------------------------------------- | ------------ | ---------- |
| `◌`               | waiting: sending, or queued for an offline app | bright black | `wait`     |
| `❚`               | paused                                         | bright black | `pause`    |
| `–`               | nothing happened: no rule, not checked         | bright black | `none`     |
| `▁▂▃▄▅▆▇█`        | sparkline                                      | as its row   | hidden     |
| `╭╮╰╯─│ ┏┓┗┛━┃ │` | pane frames and bar separators                 | as §12       | `+ - \|`   |

`┃` in a frame is a frame, not the "next steps" mark; the full screen never shows a Next block.

## 13. The log (not full screen)

One ordered stream **on stdout**: delivery outcomes and state changes. Retry lines are results of a delivery here, not the CLI's own progress, so they go to stdout too. Spinners and errors stay on stderr. The start lines (§2) come first, as OUTPUT.md prints them; every line after carries a time.

### 13.1 Plain (the exact format)

```text
{word}{time}  {subject}  {detail}  {event id}
```

- `{word}`: OUTPUT.md's 6-character word column (`ok`, `fail`, `retry`, `live`, `off`, `wait`, `none`, `warn`).
- `{time}`: local `HH:MM:SS.mmm`, when the outcome happened (so the log stays in order).
- Fields are separated by exactly 2 spaces. Detail parts are separated by `, `. Nothing is cut or wrapped.
- `{event id}` is last, whole, on every line about an event; state lines have none.
- **Facts under a line** (problems) are continuation lines: 6 spaces, `problem: `, then `{path}: {message}`. Every problem, one per line.
- Untrusted text is sanitised as OUTPUT.md §8 says, so one record is always one line.

```text
ok    Started a hub on localhost:7400  throwaway, nothing is kept after you quit
ok    Paired shop with localhost:7400  3 actions, 2 events, token in .env.local
ok    Loaded 14 rules from rules/  watching for changes
live  14:28:01.002  budget connected  v3.1.0, desktop
ok    14:28:03.255  shop.order.paid -> invoicer.create_invoice  delivered in 41 ms  evt_01KC2D4F6H8J0K2M4N6P8Q0R2S
retry 14:28:04.002  notes.entry.saved -> crm.upsert_contact  unreachable, retry 2 of 5 at 14:28:34  evt_01KC2D5A7B9C1D3E5F7G9H1J3K
fail  14:28:05.120  invoicer.invoice.created -> budget.add_row  output breaks contract v3.1.0, gave up after 5 of 5  evt_01KC2D6C8D0E2F4G6H8J0K2M4N
      problem: /amount: must be a number
none  14:28:06.300  stock.level.low  no rule listens for it  evt_01KC2D7E9F1G3H5J7K9M1N3P5Q
fail  14:28:07.010  shop.order.paid  breaks shop's contract v2.4.1, not routed  evt_01KC2D8G0H2J4K6M8N0P2Q4R6S
      problem: /total: must be a number
ok    14:28:09.400  shop.order.paid -> invoicer.create_invoice  delivered in 38 ms, attempt 3 of 5, replayed  evt_01KC2D4F6H8J0K2M4N6P8Q0R2S
off   14:29:00.000  budget went offline  its calls wait until it's back
live  14:29:40.500  budget is back online  3 held calls going out
fail  14:29:41.000  budget v3.1.0 breaks 2 rules  paused invoice-to-budget
      problem: add_row.output.amount: number -> string
      problem: add_row.output.currency: removed
ok    14:30:00.310  Applied rules/invoice-to-budget.yaml  1 rule changed
fail  14:30:05.020  rules/invoice-to-budget.yaml didn't load  line 12
      problem: /map/amount: $.total isn't in shop.order.paid
ok    Stopped the hub on localhost:7400  1204 events in 12m 4s, 41 failed
```

What gets a line, and what doesn't:

- **A delivery's outcome:** `ok` when delivered, `fail` when it fails for good, `retry` each time an attempt fails and another is due. Details are the dashboard's sub lines (`dashboard-events.md` §5.2), with `delivered in 41 ms` for a delivery and `, attempt 3 of 5` after a later try, and `, replayed` for a replayed call.
- **An event with no delivery:** `none` (no rule) or `fail` (broke its contract).
- **State changes:** an app connecting (`live`), going offline (`off`), coming back (`live`), publishing a version (`ok`, or `fail` when it breaks rules), rule files applied (`ok`) or not loaded (`fail`).
- **Not logged:** sending, queued and paused deliveries one by one. The app's `off` line and the rule's pause line say it once.

### 13.2 Pretty

The same lines and order, styled for a person:

```text
✓ 14:28:03  shop.order.paid → invoicer.create_invoice  delivered in 41 ms
↻ 14:28:04  notes.entry.saved → crm.upsert_contact  unreachable · retry 2 of 5 at 14:28:34
✕ 14:28:05  invoicer.invoice.created → budget.add_row  output breaks contract v3.1.0 · gave up after 5 of 5
    · /amount: must be a number
– 14:28:06  stock.level.low  no rule listens for it
```

- Symbol, time `HH:MM:SS` dim, subject in default fg, detail. `ok` details are dim; `fail` and `retry` details are default fg, since they're what you act on.
- No event id: it's in the plain log, the JSON and the dashboard.
- Problems are dim `·` items at indent 4.
- Width follows OUTPUT.md §8: drop detail parts from the end with `…`, never the subject.

### 13.3 JSON Lines (`--json`)

One JSON object per line on stdout, nothing on stderr. This is a deviation from OUTPUT.md §4's single object, because the command streams until it's stopped. Each object has `type` first, then `at` (RFC 3339 with milliseconds):

- `started`: `hub`, `joined`, `paired` (the app id or `null`), `rules`, `warnings`.
- `delivery`: `event` (`id`, `app`, `name`), `action` (`app`, `name`), `rule`, `status` (`delivered`, `retrying`, `failed`), `outcome`, `reason`, `attempt`, `max_attempts`, `duration_ms`, `replay` (the run id or `null`), `problems`.
- `event`: an event with no delivery, with `routed: false` and `why` (`no_rule` or `contract`) and `problems`.
- `app`: `id`, `status` (`online`, `offline`), `version`, `held`.
- `contract`: `app`, `version`, `breaks` (the findings), `paused` (rule ids).
- `rules`: `applied` (`true` or `false`), `files`, `changed`, `problems`.
- `stopped`: `events`, `failed`, `duration_ms`, then the last line. `ok` and `error` as OUTPUT.md §5 on a failure.

Field values come from the hub's API types in `spec/`, never retyped. The Architect fixes the exact set in the ADR.

## 14. Keyboard and accessibility

- **Everything is reachable from the keyboard**, and each pane's footer names its keys. Focus shows by frame weight and title, not colour alone.
- **Screen readers** handle a redrawn screen poorly. `koopla dev --log` with `NO_COLOR=1` gives a line-by-line stream with words instead of glyphs. The docs page for `koopla dev` says so, next to the keys.
- **No flashing.** The board's new-row highlight fades are dropped: at 50 events per second they would flash far more than 3 times a second (WCAG 2.3.1). The only motion is the spinner and the stream itself, which `p` stops.
- **No time limits** on anything you need: errors stay until a key; nothing is only in a toast (§9).
- **Contrast** is the user's theme's: only the 16 ANSI colours, and dim is used only for hints, labels and details that are never needed to act (OUTPUT.md §2).

## 15. Long and odd data

- **In panes,** names and routes too long for their column are cut at the end with `…`. This is the one exception to OUTPUT.md §8's "never cut", because a pane can't wrap a row. Details, the event detail and the log show every name whole.
- **Untrusted text** (app, event, action and rule names, payloads, hub messages) is sanitised as OUTPUT.md §8 says, before it reaches the screen. A name like `shop\x1b[2J` must not clear the screen. Tabs and newlines in names show as `\t` and `\n`.
- **Width** is measured in cells: CJK and emoji take 2, combining marks 0. A wide character never straddles a column edge; it moves to the next line or is replaced by `…`.
- **Many apps or rules:** the list scrolls, with the footer's counts.
- **High rates:** `/m` from 10000 reads `12k/m`; `ev/s` from 100 drops the decimal.
- **Many contract findings, many problems:** capped in the details as §5.2 and §8.1 say; uncapped in the log.

## 16. Deviations from the board (the PR names these)

1. **Panel titles sit on the top border** and aren't clipped ("Known issues in the canvas": the board clips them). Fix the canvas too.
2. **No new-row highlight fade** (§14, WCAG 2.3.1).
3. **Replay toasts:** `✕ 2 of 3 replayed calls failed again · …` instead of `↻ replayed 3 calls … · still failing: contract v3.1.0`, because `↻` means only "retrying" (OUTPUT.md §1), and with the words of `cli-replay.md`. Toasts start with a capital, as every CLI line does (`Press q again…`, `Nothing to replay…`).
4. **Rules hint:** `t test · e edit in $EDITOR · enter open` replaces `… · a apply`: rules apply on save, so the key had nothing left to do.
5. **Rule symbols:** a retrying rule is `↻`, and a rule paused by a breaking change is `✕` red, where the board uses `●` for both: `●` means only live (OUTPUT.md §1).
6. **Contract overflow:** `… and 2 more · enter to see all` replaces `+2 more · run koopla test`, in OUTPUT.md §8's form, and the pane shows them all with focus.
7. **Compact layout** from 100 to 139 columns (§3): the board shows 160 × 44 only, and three panes don't fit readable rows under 140.
8. **The window chrome** isn't drawn; it's the terminal's.
9. **Backgrounds** for the bar and the selection (§12), an exception to OUTPUT.md §2.
10. **No mouse.** The board's clickable keys demonstrate the shortcuts; capturing the mouse would break copying text.
11. **Has no board:** the event detail, the rule detail and test, the log, JSON Lines, the start and stop lines, and every state in §10.

Add 1, 3, 4 and 5 to "Known issues in the canvas" in `design/README.md`, and the spec to "Specs that extend a board".

## 17. What the PR needs for my review and QA

- **Screen snapshots** (the rendered cell grid, colour kept visible as in the other CLI snapshots) at 160 × 44 in the board's state (Budget selected, Apps focused), 140 × 30, 100 × 24 (compact), and 99 × 40 (the log); each focus (1, 2, 3); the event detail, a rule with a test, the help overlay, the filter with and without a match, paused and holding; each state in §10; `NO_COLOR`; no UTF-8.
- **Odd data:** an ANSI-injection app name, a CJK and emoji name, a 60-character event name, 40 apps, a 1 MB payload.
- **The log:** plain, pretty and JSON Lines fixtures for the §13.1 sample, exact text.
- **A screenshot** of a real terminal at 160 × 44 next to `design/artboards/cli/dev.png`, with a theme set to the token colours (`color.terminal.*`) so they compare.
- **50 events per second:** evidence that the redraw stays at 10 a second or less and keys answer within 100 ms (a recorded run with the example apps, and a test with a fake clock).

## 18. For the Architect: what the view needs from the hub

Not decisions, only what this spec relies on. The ADR decides how.

- A live feed of deliveries and their state changes, events with no delivery, app presence, published versions and their findings, and rule pauses, fast enough for 50 events per second.
- Per-app and per-rule counts for the last 60 s and 5 min, and p95 durations.
- Replay with `against: current` and a select by app, event or rule (ADR-0024), and the preview (ADR-0026 §4).
- Applying the rules folder on save with `rules apply`'s check, keeping the previous rules when it fails.
- A dashboard URL for `o` that signs the browser in to the throwaway hub.
- Pairing that writes `.env.local` for the throwaway hub without losing a pairing to a real hub that was there before; and what quitting does to it.
- Finding and joining a dev hub that's already running (§2), and choosing a port when 7400 is taken.

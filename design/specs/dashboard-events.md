# Dashboard: the Events page and the Overview event panels (BORG-405)

The Events artboard (`source/Events.dc.html`, `artboards/dashboard/events.png`) is the target for layout, spacing, type and colour. This spec settles what the board leaves open, the list in [ADR-0015 §14](../../docs/adr/0015-events-feed-read-model-activity-and-filters.md#14-delivery): the words for each status, what Pause freezes, the new-row animation, the app and rule filters, the Overview lines, the states the board doesn't draw, and keyboard use. The Overview panels come from `source/Dashboard.dc.html` (Event stream) and `source/OverviewScale.dc.html` (Live events).

Token names are `tokens.json` paths, used through `@koopla/design/tailwind.css`. Sizes that aren't tokens go in `dashboard/src/styles/theme.css`, each naming this spec or its artboard. Everything else follows the BORG-403 shell spec and the BORG-404 Overview and Apps spec: the Retry style, the 300 ms loading delay, the focus ring, ids instead of display names, and tabular numerals.

**Contract:** ADR-0015. One row is one event with its deliveries, and its `status` is one of `failed`, `retrying`, `pending`, `paused`, `unmatched` or `delivered` (§2). `paused` and a delivery's `paused` state come from ADR-0022 (BORG-408): the hub holds a call while its rule is paused, unmapped, and runs it when the rule resumes.

**Replay** ("Replay now", the Overview's Replay button, "Replayed by you" and the batch) is §12, from BORG-410. **Still hidden:** "View contract" (the Contracts page).

---

## 1. Words for each status

### The Events list's STATUS pill

Mono 11.5px, padding `3 8`, radius `6`, 1px border, one line. The glyph is `aria-hidden`. The row's accessible name carries the spoken words.

| Status      | Pill                                        | Spoken                                | Text             | Border                          |
| ----------- | ------------------------------------------- | ------------------------------------- | ---------------- | ------------------------------- |
| `delivered` | "✓ 38 ms"                                   | "delivered in 38 ms"                  | `accent.fg`      | `accent.fg` at `opacity.40`     |
| `retrying`  | "↻ retrying 2/5"                            | "retrying, attempt 2 of 5"            | `text.secondary` | `border.hover`                  |
| `pending`   | "◌ sending", or "◌ queued" (target offline) | "sending" / "queued"                  | `text.muted`     | `border.control`                |
| `paused`    | "❚❚ paused"                                 | "paused, held until the rule resumes" | `text.muted`     | `border.hover`                  |
| `unmatched` | "– no rule"                                 | "no rule matched"                     | `text.subtle`    | `border.control`                |
| `failed`    | "✕ failed"                                  | "failed"                              | `status.danger`  | `status.danger` at `opacity.66` |

- **Duration** is the slowest delivery's `last.durationMs`, which is how long the event took to land everywhere: "38 ms", "1.2 s" from 1,000 ms, "12 s" from 10 s.
- **"2/5"** comes from the first retrying delivery in rule order. It's the attempt being made or waited for (`attempts + 1` while `pending`, `attempts` while `sending`), out of `maxAttempts`.
- **"queued"** means every pending delivery calls an app that `["apps"]` reports offline (ADR-0015 §2).
- **"paused"** is an event whose calls wait only on paused rules (ADR-0022). Nothing failed, so it isn't red, and it isn't the board's "skipped": the call runs when the rule resumes. The `border.hover` edge sets it apart from a pending pill.
- The longest pill, "↻ retrying 2/5", fits the 120px STATUS column. "✕ failed" stays generic in the list, as on the board. The detail and the Overview lines say why.

### The Overview lines: one per delivery

Each line ends with the same pill, worded for its own delivery:

| Delivery                    | Pill                                               |
| --------------------------- | -------------------------------------------------- |
| `delivered`                 | "✓ 64 ms"                                          |
| retrying                    | "↻ retrying 2/5"                                   |
| `sending`, or first attempt | "◌ sending", or "◌ queued" when its app is offline |
| `paused`                    | "❚❚ paused"                                        |
| `failed`                    | "✕ {why}", from the table below                    |

| `reason` (ADR-0013 §2)                  | why                                                                                                                                                                                                                                                  |
| --------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `not_retryable` or `attempts_exhausted` | from `last.outcome`: `output_invalid` "schema mismatch", `input_invalid` "input invalid", `app_error` "app error", `bad_response` "bad response", `timeout` "timeout", `unreachable` "unreachable", `refused` "refused", `interrupted` "interrupted" |
| `mapping_error`                         | "map failed"                                                                                                                                                                                                                                         |
| `expired`                               | "expired"                                                                                                                                                                                                                                            |
| `outcome_unknown`                       | "outcome unknown"                                                                                                                                                                                                                                    |
| `rule_removed` (ADR-0022)               | "rule removed"                                                                                                                                                                                                                                       |

Events with no delivery still get one line:

- **Broke its contract** (`valid: false`): "shop.order.paid", nothing after it, then "✕ breaks contract".
- **Matched no rule:** "shop.order.paid", then "– no rule".

**Spoken:** "delivered in 64 ms", "retrying, attempt 2 of 5", "failed: schema mismatch", and so on. One function, `features/events/wording.ts`, holds every string in this section and in §5's timeline, and both pages use it.

## 2. The Events page layout

Top to bottom, as on the board:

1. **Header:** the h1 "Events", the stats line, the range buttons and the Live toggle.
2. **Chart card.**
3. **Two columns,** the list (`1.55fr`) and the detail (`1fr`), with a gap of `14`. Both run to the bottom of the viewport, leaving `main`'s 32px bottom padding, and scroll on their own. They are never shorter than 480px. Below that, the page scrolls.

- **The list section:** the toolbar (§4) and the column header stay put. The rows scroll.
- **The detail section:** scrolls as a whole.
- **Below the `wide` breakpoint** Overview uses, the columns stack. The list is `60vh` tall and the detail follows it. Rows drop FROM and RULES, and the column header hides, as the board's `hide-sm` does.

### Header

- **Stats line:**
  - "**512** events in the last hour"
  - "**98.9%** delivered first try", in `accent.fg`
  - "**4** failed", in `status.danger`
- **The ranges are named** "the last 15 min", "the last hour", "the last 24 h" and "the last 7 days".
- **Numbers:** `en-US` separators. `deliveredFirstTry` shows one decimal, rounded down, so it reads "100%" only when it is exactly 1.
- **When `deliveredFirstTry` is `null`,** its part is left out. "0 failed" is in `text.muted`, not danger.
- **The stats are hub-wide.** List filters don't change them. They come from `event-stats`, which takes only the range.
- **Range buttons:** the board's segmented control with `aria-pressed`. The range goes in the URL as `range`, and `1h` is left out.
- **Live toggle:** a plain button with no `aria-pressed`. Its visible text is the state, and hidden text names the action, so the accessible name contains the visible label (WCAG 2.5.3):
  - **Live:** shows "Live", spoken "Live, pause". The dot is `accent.fg` with `beat`, and the border is `accent.fg` at `opacity.55`.
  - **Paused:** shows "Paused", spoken "Paused, resume". The dot is still, in `text.disabled`, and the border is `border.control`.
  - **While the stream isn't connected,** the dot stops beating and turns `text.disabled`, even when Live. The shell's banner explains why. Nothing pulses when nothing can arrive.

### Chart

- Bars stack delivered at the bottom, in `accent.fg` at `opacity.B3`, with the newest bar at full `accent.fg`. Failed sits on top in `status.danger`.
- **A third segment,** `border.hover`, shows the bucket's other events: pending, retrying or unmatched. It sits between delivered and failed. The legend shows "other" only when the range has any.
- An empty bucket is a 2px `border.divider` baseline.
- **Axis labels,** from the board's script: "60 min ago · 30 min ago · now", "15 min ago · 7 min ago · now", "24 h ago · 12 h ago · now" and "7 days ago · 3.5 days ago · now".
- **Title:** "Events per minute", "per 15 seconds", "per 24 minutes" or "per 3 hours".
- **For screen readers,** the chart is `role="img"`, named "Events per minute over the last hour: 512 events, 4 failed". Each bar has a `title`, such as "19:02 · 9 events, 1 failed". Bars are not focusable.
- **Motion:** `grow` runs once, on the first load. Later refreshes, every 5 s at most, ease to the new heights over 500 ms. Neither runs under reduced motion.

## 3. The list

### Rows

- **Height:** fixed at 44px (`--height-event-row`, the board's row pitch). Columns follow the board: 70px, `1.6fr`, `0.8fr`, 60px, 120px.
- **TIME:** "19:03:20" in local 24-hour time.
- **EVENT:** `{app}.{event}`.
- **FROM:** the app id.
- **RULES:** the number of deliveries. "0" for unmatched, "–" for an event that broke its contract.
- **Date dividers:** when the local date changes between two rows, a 44px divider row reads "Yesterday" or "Thu, Dec 3", in 12px `text.subtle`. Dividers are `aria-hidden`. An option from an earlier day starts its name with the date.
- **Long ids:** one line with an ellipsis, and the full text in `title`.
- **States:** hover is `bg.hover`. Selected is `bg.hover` with a 2px `accent.fg` left edge, as on the board.

### Merging, holding and leaving

These follow ADR-0015 §11. What a person sees:

- **Live and scrolled to the top:** new rows appear at the top, and the list holds the newest 500.
- **Live and scrolled down:** new rows are added above, but the view stays anchored, so the rows on screen don't move. A floating "↑ 37 new events" button appears at the top of the list (§3, "The new-events button").
- **A row whose status changes** updates its pill in place, with no animation, and isn't announced.
- **A row that stops matching the status filter** leaves at the next render while Live, unless it is selected. A selected row stays until something else is selected.
- **Scrolling near the bottom** loads older rows: `loadOlder()` starts when the last 10 rows render. While it loads, the last row is a skeleton row. If it fails, the last row reads "Couldn't load older events." with a Retry button.
- **The end of the list:** when `next` is `null`, the last row reads "Nothing older. Events are kept for 7 days.", in 12px `text.subtle`, centred.

### What Pause freezes

Pause freezes the list's **order and membership.** It doesn't freeze the facts.

| While paused                                                   | Does it change?                                                                                                                                   |
| -------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| New rows                                                       | No. They are counted (`newCount`) and not added                                                                                                   |
| Rows leaving: the hold limit, or no longer matching the filter | No                                                                                                                                                |
| A shown row's status pill                                      | **Yes, in place.** A stale "✕ failed" on a row that was delivered would send a debugger the wrong way, and a pill changing in place moves nothing |
| The detail panel                                               | Yes. It refetches when the selected row's `changes` grows                                                                                         |
| The header stats and the chart                                 | Yes. They aren't the list                                                                                                                         |
| A reconnect or a `gap`                                         | The rows stay. The count becomes unknown ("New events · Resume")                                                                                  |
| Changing a filter, the search or the range                     | The rows reset to the new first page, and the page stays paused                                                                                   |

- **Resume** resets to the first page (ADR-0015 §8), scrolls to the top, and keeps the selection.
- **For the engineer:** `EventFeed` defers the refetch reset while paused. That one rule is new to ADR-0015 §11.
- **On Overview,** the Event stream's Pause works the same way.

### The new-events button

- **Placement:** it floats centred, 8px below the column header, over the rows, so it never shifts them.
- **Style:** height 28px (`--height-compact`), padding `0 12`, radius `pill`, `bg.raised`, 1px `border.control`, 12px `text.secondary`.

| State               | Text                     | What it does       |
| ------------------- | ------------------------ | ------------------ |
| Live, scrolled down | "↑ 37 new events"        | scrolls to the top |
| Paused              | "37 new events · Resume" | resumes            |
| Paused, after a gap | "New events · Resume"    | resumes            |

- **Counts:** "1 new event". From 1,000 it reads "999+ new events".
- **Announcing:** it isn't a live region, so a busy hub can't flood a screen reader.

### The new-row animation

These are ADR-0015 §9's limits: no timer per row, nothing moves more often than a message arrives, and reduced motion turns it off.

- **A batch is the rows one `activity` message adds at the top.** It animates as one, only while Live and scrolled to the top, and only when it has **5 rows or fewer.** At 50 events a second, a message brings 13 to 40 rows and the list turns over 4 times a second. A highlight then adds flicker and helps nobody, so busy batches just appear.
- **The animation:** opacity from 0 to 1, and a background from `accent.default` at `opacity.14` to transparent. It runs `.5s cubic-bezier(.2,.8,.2,1)`, the board's `riseA` timing, named once as `--animate-row-in`. It uses CSS, keyed by the batch, with no JavaScript timers.
- **The board's 6px slide is dropped.** The rows below already jump down by a row as the batch arrives, and a second movement on top of that reads as jitter.
- **Never animated:** status changes, the selected row, rows loaded by paging or a refetch, and anything under `prefers-reduced-motion`.
- **On Overview,** the Event stream and Live events lines follow the same rule.

## 4. Filters

### Toolbar

As on the board: the search box, then the status chips. The app and rule filters add a second row, and only when set.

**Search** sets `q`:

- 250 ms after typing stops. `maxlength` is 100. Escape clears it, as a native search input does.
- The placeholder stays "Filter by event, app or id". It matches `<app>.<event>` text, or an exact event or call id (ADR-0015 §4). The label stays visually hidden: "Filter events".

**Status chips are toggles:**

- All, Delivered, Retrying, Paused and Failed, styled as on the board. Each is a button with `aria-pressed`. Pressed is a `text.primary` fill with `bg.canvas` text. Failed pressed is `status.danger-fill` with `text.on-accent`, which passes in both themes. Paused (ADR-0022) sits before Failed, next to Retrying, the other state that is still waiting.
- **All** is pressed when no other chip is. Pressing it clears the others. Pressing a chip adds it to the set or takes it out.
- **When Delivered, Retrying, Paused and Failed are all pressed,** they reset to All, because pending and unmatched rows would otherwise vanish for no visible reason.
- **`problems` is Retrying and Failed pressed together.** The deep link `/events?app={id}&status=problems` lands with both pressed. Pressing them both by hand writes `status=problems` too, so the URL matches the Apps page's link. A paused call isn't a problem: nothing failed, and the Overview's Needs attention already names the contract that paused it.
- **The URL** holds `problems` or a comma list in this order: `delivered,retrying,paused,failed`. That changes ADR-0015 §11's "one of four values", and this PR updates its line. The API already takes comma lists (§3).

### App and rule filters

The board has no picker for these. P1 has no rules API to fill one, and the board's toolbar has no room for two more controls at 1440px. So they are set from places that already name an app or a rule, and shown as removable chips.

**Where they're set:**

| Where                                                                                                                   | What it does                                                                                                                                                                                                         |
| ----------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The Apps page's "See the failing calls" (`/events?app={id}&status=problems`)                                            | already built in BORG-404                                                                                                                                                                                            |
| **New:** a "See its events →" link in the Apps page's app panel, after the facts (`/events?app={id}`)                   | the app filter, with any status                                                                                                                                                                                      |
| In the detail panel:<br>• the app in "from {app}"<br>• the app of each call step<br>• each rule id in "Matched 2 rules" | the app or rule filter. Each is a text button: `text.secondary`, a dotted underline, solid on hover. The accessible names are "Show only events that involve shop" and "Show only events for rule invoice-to-budget" |

**The filter row** shows when `app` or `rule` is set:

- It sits between the toolbar and the column header, with padding `8 12`, a `border.divider` bottom edge and 12.5px `text.muted`.
- It reads "Only events that involve [shop ×]", then "for rule [invoice-to-budget ×]" when a rule is set, then a "Clear filters" text button.
- Each chip is the board's tag: 1px `border.tag`, radius `6`, padding `3 8`, mono 12px `text.secondary`, with a × glyph. The whole chip is the button, named "Remove filter: app shop". After a removal, focus goes to the next chip, or to the search box when none is left.
- An app or rule id that no longer exists still filters. The chip shows the id, and the list's empty state says so (§6).

**After every filter, search or range change,** a visually hidden `role="status"` reads "37 events" (or "No events"). It speaks only for these changes, never for stream updates.

## 5. The detail panel

Its order follows the board, with the parts it doesn't draw added below the payload.

1. **Header,** as on the board:
   - the id in mono 12px `text.subtle`
   - an h2 `{app}.{event}`, mono 17px, with `overflow-wrap: anywhere` for long names
   - "from **shop** · received 19:03:11", with the app as a filter button (§4)
   - for an earlier day, "received Dec 5, 19:03:11"
2. **Delivery timeline,** with the board's dots and lines. Sub lines are mono 11.5px.

   | Step                         | Title                | Sub line                                                                                                                                              | Dot                                                                    |
   | ---------------------------- | -------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------- |
   | Received, valid              | "Received from shop" | "19:03:11.214 · schema ✓"                                                                                                                             | `accent.fg`, filled                                                    |
   | Received, broke its contract | "Received from shop" | "19:03:11.214 · schema ✗ v1.2.0", in `status.danger`                                                                                                  | `status.danger`, filled                                                |
   | Matched                      | "Matched 2 rules"    | the rule ids, each a filter button                                                                                                                    | `accent.fg`, filled                                                    |
   | Matched none                 | "Matched no rule"    | "No active rule listens for shop.order.paid"                                                                                                          | `text.subtle`, hollow                                                  |
   | Not routed (invalid)         | "Not routed"         | "The payload breaks shop's contract v1.2.0", in `status.danger`, then the event's `problems` as the danger list "Map problems" uses (`path: message`) | `status.danger`, filled                                                |
   | A call, one per delivery     | `{app}.{action}`     | from the table below                                                                                                                                  | as its pill's colour; hollow while sending, queued, paused or retrying |

   The call step's sub line:

   | Delivery                     | Sub line                                                                                                         |
   | ---------------------------- | ---------------------------------------------------------------------------------------------------------------- |
   | delivered on the first try   | "200 OK in 38 ms"                                                                                                |
   | delivered on a later try     | "200 OK in 38 ms · attempt 3 of 5"                                                                               |
   | sending                      | "sending · attempt 1 of 5"                                                                                       |
   | queued                       | "target offline · queued"                                                                                        |
   | paused (ADR-0022)            | "rule paused · held"                                                                                             |
   | retrying                     | "{last attempt} · retry 2 of 5 at 19:04:02". When the app is offline, "target offline" replaces "{last attempt}" |
   | failed: `not_retryable`      | "{last attempt} · attempt 1 of 5"                                                                                |
   | failed: `attempts_exhausted` | "{last attempt} · gave up after 5 of 5"                                                                          |
   | failed: `mapping_error`      | "the rule's map failed · nothing was sent"                                                                       |
   | failed: `expired`            | "expired after 72 h · 3 of 5 attempts made"                                                                      |
   | failed: `outcome_unknown`    | "no record of attempt 2 · not retried, the action isn't idempotent"                                              |
   | failed: `rule_removed`       | "rule removed while paused · nothing was sent", or "· 2 of 5 attempts made" when it was tried before the pause   |

   "{last attempt}" is one of:

   - `ok`: "200 OK in 38 ms"
   - `output_invalid`: "output breaks contract v3.1.0"
   - `input_invalid`: "input breaks contract v3.1.0 · not sent", or "input breaks pinned contract v3.0.2 · not sent" when the rule is pinned (ADR-0022 §5)
   - `app_error`: "app error -32001 in 38 ms"
   - `bad_response`: "bad response (HTTP 502) in 38 ms"
   - `timeout`: "timed out after 10 s"
   - `unreachable`: "unreachable"
   - `interrupted`: "interrupted by a hub restart"
   - `refused`, with its reason: "refused: app not found", "refused: app isn't serving calls", "refused: transport not supported" or "refused: action not in its manifest"

   Failed sub lines are `status.danger`, and the rest are `text.subtle`.

   **The retry time is a clock time** ("at 19:04:02"), not the board's "in 42 s". A countdown would need a timer and would move text every second.

   **Steps animate** with `rise` only when a new event is selected, not when the panel refetches.

3. **Payload,** as on the board:
   - "Payload", with "Copy" on the right
   - the JSON box: `bg.canvas`, 1px `border.row`, radius `10`, padding `12 14`, mono 12px, line height 1.7
   - **Colours:** keys `text.primary`, strings `accent.fg`, numbers, booleans and `null` `text.secondary`, punctuation `text.subtle`
   - Long lines scroll sideways inside the box. The box has `tabindex="0"` and is named "Payload, JSON", so a keyboard can scroll it.
4. **One section per call** (new, because the board stops at the payload). Each is headed by an h3 `{app}.{action}`, 13px, with "rule {rule}" in `text.subtle` beside it.
   - **"Input sent"** is the mapped input as a JSON box with Copy. After a `mapping_error`, it is replaced by "Map problems": a list of `path: message` lines in mono 12px `status.danger`.
   - **A delivery with no input** (ADR-0022: a paused rule's map hasn't run) shows "Input" over one 12px `text.subtle` line:
     - paused: "Not mapped yet. The rule's map runs when the rule resumes."
     - failed (`rule_removed`): "Never mapped. Nothing was sent."
     - otherwise, a held call just released: "Not mapped yet. The rule's map runs just before the call."
   - **"Attempts"** lists one line per call record, oldest first. For example: "1 · 19:03:11.240 · ✕ output breaks contract v3.1.0", using the "{last attempt}" words above. An attempt checked against a pinned version adds " · pinned to v3.0.2" (ADR-0022 §5). After `input_invalid` the line already says "pinned contract", so it isn't added twice.
     - Each line is a disclosure button with `aria-expanded`. The newest attempt starts open.
     - Open, it shows "Response" as a JSON box with Copy, or "No response body" in `text.subtle` for `timeout`, `unreachable`, `refused`, `input_invalid` and `interrupted`. Its `problems` follow as a danger list.
   - **When `calls` is empty** but `attempts` is above 0: "Attempt details were deleted after 7 days."

**Copy:** each Copy button is named "Copy payload", "Copy input" or "Copy response". It copies the formatted JSON and shows "Copied" in `accent.fg` for 1.4 s. The pairing feature's polite announcer says "Copied".

**Large bodies:** over 200 KB, a box shows the first 500 lines, then a "Show all 1.2 MB" button. Copy always copies all of it.

**Refetching:** when the selected row's `changes` grows (ADR-0015 §11), the panel keeps what it shows until the new detail arrives, then swaps it in with no animation. A JSON box the user has scrolled keeps its scroll position.

## 6. States

| State                                                                 | List                                                                                                                                                                        | Detail                                                                                                                                                         | Header and chart                                                                    |
| --------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| **Loading,** first page                                               | nothing for 300 ms, then 8 still skeleton rows (`bg.control` bars, radius `4`), with `aria-busy="true"` on the list                                                         | the hint below                                                                                                                                                 | the stats line is empty, and the bars show as baselines                             |
| **No event selected** (the default)                                   | —                                                                                                                                                                           | centred, in 13px `text.subtle`: "Select an event to see its payload, the input each rule sent and every response."                                             | —                                                                                   |
| **Detail loading**                                                    | —                                                                                                                                                                           | the header from the row right away, then skeleton blocks for the timeline and payload after 300 ms                                                             | —                                                                                   |
| **The hub has no events** (first page empty, no filter)               | an h2 "No events yet", then "Events show up here the moment an app publishes one." and a "How events work" link to `https://koopla.dev/docs`. Toolbar shown, chips disabled | the hint                                                                                                                                                       | "0 events in the last hour · 0 failed" with baselines                               |
| **Nothing matches**                                                   | the board's "No events match these filters." with a "Clear filters" button (clears `q`, `status`, `app` and `rule`)                                                         | the hint, or the selected event if one is open                                                                                                                 | unchanged                                                                           |
| **Nothing matches yet,** with a short page and a `next` (ADR-0015 §3) | keeps reading with "Searching older events…" and the skeleton. After 10 empty pages (50,000 events): "No match in the newest 50,000 events." with a "Search further" button | —                                                                                                                                                              | —                                                                                   |
| **An app or rule that no longer exists**                              | "No events involve "old-crm" in the last 7 days." with "Clear filters"                                                                                                      | —                                                                                                                                                              | —                                                                                   |
| **Error, no rows yet**                                                | "Couldn't load events." with the problem's `title` in `text.muted` and Retry                                                                                                | —                                                                                                                                                              | —                                                                                   |
| **Error, rows showing**                                               | keep the rows. The shell's banner covers disconnects                                                                                                                        | —                                                                                                                                                              | —                                                                                   |
| **Detail error**                                                      | —                                                                                                                                                                           | keep the header from the row. "Couldn't load this event." with the problem's `title` and Retry                                                                 | —                                                                                   |
| **Stats error**                                                       | —                                                                                                                                                                           | —                                                                                                                                                              | the stats line is empty. The chart card reads "Couldn't load the chart." with Retry |
| **Deleted after 7 days** (`?event=` gives `404 event_not_found`)      | the list works as usual, and no row is selected                                                                                                                             | an h2 "This event is gone", then "Events are kept for 7 days, so evt_01J… is no longer on this hub." and a "Show the newest events" button that clears `event` | —                                                                                   |
| **The selected event is deleted** while open                          | its row leaves                                                                                                                                                              | the same "This event is gone"                                                                                                                                  | —                                                                                   |

## 7. Keyboard and screen readers

**Tab order:** range buttons → Live → search → chips → the filter row's chips and "Clear filters" → the new-events button, when shown → the list (one tab stop) → the detail's controls, in reading order.

**The list is a listbox:** `role="listbox"` named "Events", with one `role="option"` per row and `aria-selected`.

| Key                 | Does                                                                                                                |
| ------------------- | ------------------------------------------------------------------------------------------------------------------- |
| ↑ / ↓               | moves focus and selects. The detail loads after 150 ms without a keypress, so holding a key doesn't fetch every row |
| Home / End          | the first or last loaded row                                                                                        |
| Page Up / Page Down | one visible page                                                                                                    |

- **Focus is real,** with a roving `tabindex`. The virtualiser always renders the focused row.
- **New rows never take focus.** The focused row keeps it and stays in view, because the anchoring in §3 holds it. The hold limit never drops the focused or selected row.
- **Each option's name:** "19:03:11, invoicer.invoice.created, from invoicer, 1 rule, failed". A row from an earlier day starts with the date.
- **`aria-posinset`** is set from loaded rows, and `aria-setsize` is `-1` while `next` isn't `null`.
- **The column header** is visual only (`aria-hidden`).
- **No single-key shortcuts** (WCAG 2.1.4). Escape doesn't clear the selection. The URL keeps it as `event`, written with `replace`.
- **The detail** is a `region` named by its h2. The page's h1 still gets focus on navigation, as the shell does. Selecting a row never moves focus to the detail.

## 8. The Overview panels

### Event stream (2 to 8 apps, `Dashboard.dc.html`)

- **Placement:** the row below Live wiring and the app panel, beside the Rules panel (BORG-446), in the columns of the row above, as on the board.
- **Header:**
  - the dot (`beat` while Live and connected, still `text.disabled` when paused or disconnected) and the h2 "Event stream"
  - the All / Problems segmented control, with `aria-pressed`. Problems is `status=problems`.
  - the board's 30px Pause button: "❚❚ Pause" / "▶ Resume", glyphs `aria-hidden`
- **Lines:** the newest 8, one per delivery (§1), with no scrolling. Each line is a link to `/events?event={id}`, plus `&status=problems` under Problems. Its name reads "19:03:20, invoicer.invoice.paid to mailer.send_receipt, delivered in 64 ms". Failed lines carry the board's Replay button (§12.7).
  - The time column shows "19:03:20" for today and "Dec 5" for earlier days, with the full time in `title`.
- **An event that matched two rules** gets two lines, one per delivery, in rule order. Both show the event's time, so each line stands alone when read out, and they stay together because they are written together. Each takes one of the 8 lines.
- **Under Problems,** only the failed or retrying deliveries show, and invalid events. An event's delivered sibling is left out.
- **Empty states:**
  - All: "No events yet. They show up here as apps publish them."
  - Problems: "No failed or retrying calls in the last 7 days." This replaces the board's "in the last few minutes", which the feed can't promise.
- **Loading and error:** loading is 4 skeleton lines after 300 ms. An error reads "Couldn't load events." with Retry.

### Live events (9 or more apps, `OverviewScale.dc.html`)

- **Placement:** a row with Needs attention (`1fr`) on the left and Live events (`1.4fr`) on the right, as on the board. Today Needs attention fills the row alone.
- **Header:** the beating dot, the h2 "Live events", and "All events →" linking to `/events`. No chips and no Pause, as on the board.
- **Lines:** the newest 6, with the same lines, links, two-rule rule, empty, loading and error states as the Event stream.

## 9. Light and dark, and WCAG 2.1 AA

- **No new colours.** The pairs this spec adds, measured in BORG-404 or BORG-403:
  - `text.secondary` and `text.muted` on `bg.surface` and `bg.hover`
  - `accent.fg` and `status.danger` on `bg.surface`
  - `text.on-accent` on `status.danger-fill`
  - `bg.canvas` on `text.primary`, the pressed chips
- **`text.hint` is only for the decorative "→"** in Overview lines, which is `aria-hidden`, as on the board.
- **Colour never carries a status alone:** every pill has a glyph and words, and every dot sits next to text.
- **Targets:** chips, filter chips, the new-events button and text buttons are at least 24px tall.
- **Motion:** under `prefers-reduced-motion`, `beat`, `grow`, the bar transitions, `rise` and `--animate-row-in` are all off. Final states always show.
- **axe** passes in both themes for every state in §6.

## 10. Deviations from the artboards (the PR names these)

1. Hidden: "View contract". The board's "skipped · rule paused" reads "rule paused · held", with a "❚❚ paused" pill and a Paused chip, because the hub holds the call and runs it when the rule resumes (ADR-0022). Replay's own deviations are in §12.10.
2. The status chips are toggles, and `problems` is Retrying and Failed pressed together.
3. A filter row for app and rule, set from the detail, the deep link and the Apps page. The Apps page's app panel gains "See its events →".
4. A new-events button, for paused and scrolled-down lists.
5. Pending and unmatched pills, and the chart's "other" segment.
6. Retries show a clock time, not a countdown.
7. Per-call sections below the payload: Input sent, Attempts and Response.
8. Date dividers in the list. Ids instead of display names ("from invoicer").
9. New rows fade in, with no slide, and only in batches of up to 5.
10. On Overview, the Event stream's lines are links, and Problems promises 7 days, not "the last few minutes".
11. The empty, loading, error, no-match and gone states the board doesn't have.

**Add to "Known issues in the canvas":** the Events board has no empty, loading, error or gone states, no app or rule filter, no pending or unmatched rows, and no input or response. Its Live toggle's name changes with its state.

## 11. What the PR needs for my review and QA

- **Screenshots beside `events.png`,** in both themes at 1440px:
  - the board's state, with a failed event selected
  - a two-rule event
  - retrying
  - an invalid event
  - unmatched
  - `/events?app=budget&status=problems`, with the filter row and both chips pressed
  - paused with "37 new events · Resume"
  - empty hub, no match, loading, error and gone
  - a 63-character app id
  - a 1 MB payload
- **Screenshots beside `overview.png` and `overview-56-apps.png`,** with the panels: All and Problems, paused, and empty.
- **A keyboard log:** chips → list ↑/↓ → detail → a filter button → remove the chip, with focus noted at each step.
- **axe:** 0 violations on each screenshot.
- **The smoothness numbers** from ADR-0015 §13: long tasks, row elements and heap over 60 s at 50 events a second.

## 12. Replay (BORG-410)

[ADR-0024](../../docs/adr/0024-replay-runs-selection-rule-versions-and-audit.md) decides what a replay does: a failed delivery runs again under the same call id, as a new run with a fresh budget, against the rules as they ran (`original`) or the active ones (`current`). Its §11 lists what this section settles. The board draws three things: "↻ Replay now" in the detail, the "Replaying…" and "Replayed by you" steps with the row's "✓ replayed", and a Replay button on the Overview's failed lines. Everything else here is new.

`features/events/replay.ts` holds the decisions below that both pages share (what can be replayed, whether a rule changed, the skip words). `features/events/wording.ts` gains the strings.

### 12.1 Counts read the run

After a replay, every attempt count in §1 and §5 counts the current run, `attempts − replay.base` (ADR-0024 §9): "↻ retrying 2/5" and "attempt 2 of 5" mean the second attempt of this replay. A delivery with `replay: null` has `base` 0, so nothing changes for it.

### 12.2 Words

| Where                   | Before                          | After a replay that delivered                                                                                                             |
| ----------------------- | ------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| Events list pill (§1)   | "✓ 38 ms", "delivered in 38 ms" | "✓ replayed", spoken "delivered on replay", as on the board. Shown when the event is `delivered` and any of its deliveries has a `replay` |
| Overview line pill (§1) | "✓ 64 ms"                       | "✓ replayed", spoken "delivered on replay", as on the board                                                                               |
| Failed again            | —                               | the usual "✕ failed" and "✕ {why}". The detail says it was a replay (§12.4)                                                               |
| In progress             | —                               | the usual "◌ sending", "◌ queued" and "↻ retrying 2/5", counted in the run                                                                |

"✓ replayed" uses the delivered pill's colours. It fits the 120px column.

**"By you."** While the operator is the only person (until BORG-427), whoever is signed in to the dashboard holds the operator's session, so a replay whose `actor` is `operator` reads "by you", as on the board. The Audit page says "Operator" instead, because a log is read later by anyone (`dashboard-audit.md` §3.14). When members exist, "by you" is kept for the viewer's own replays and the others name the member.

### 12.3 Which rules a replay runs with

The page offers `against` only when it matters: **when a failed delivery's rule has changed since the call ran.** Otherwise it sends `original` without asking, the same input under the same id, which is what fits the common fix (the app was down, or its code was fixed).

**"Changed"** means the rule's document in the event's `ruleSet` revision differs from the same rule in the active revision. The page reads the active set from `["rules"]` and the old revision from `GET /api/v1/rules/revisions/{n}`, cached for good because revisions never change, and compares the two rule objects. A new revision that only touched other rules is not a change. Comparing revision numbers alone would ask about nearly every call after any apply.

| A failed delivery                        | What the page does                                                                                                      |
| ---------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| its rule hasn't changed                  | replays with `original`, no choice shown                                                                                |
| its rule has changed                     | shows the choice, **"As it ran" selected**                                                                              |
| `mapping_error`, its rule has changed    | no choice: `original` has no input to send (ADR-0024 §3, `no_input`). The button reads "↻ Replay with the current rule" |
| `mapping_error`, its rule hasn't changed | **no button.** The map would fail the same way. The note says what to do (below)                                        |
| its rule is no longer active             | replays with `original`, no choice shown: `current` would skip it                                                       |

An event with several failed deliveries sends one request, so it gets one choice. The choice shows when any of them changed. A `mapping_error` delivery in an event replayed with `original` is skipped, and §12.5 says so.

**While the rules are loading,** the button shows at once, with `original`. The choice appears when the reads arrive, usually within one frame of the detail. An event whose failed deliveries are all `mapping_error` waits: its button area is a 36px skeleton bar after 300 ms. **If a read fails,** the page behaves as if the rule changed: it shows the choice, or for `mapping_error`, replays with the current rule. The hub's skips explain anything that can't run.

**The choice,** above the button:

- A `fieldset` with the legend "Run with", 12px `text.muted`, then two native radio inputs drawn as the range buttons' segmented control (§2): "As it ran" and "Current rule". Arrow keys move between them, as native radios do.
- Above it, one line in 12.5px `text.secondary`: "**invoice-to-budget** changed since this event arrived." With two: "**2 rules** changed since this event arrived: a, b."
- Under it, a line in 12px `text.subtle` that describes the selected option, tied to the fieldset with `aria-describedby`:
  - As it ran: "Sends the same input again, with revision 8."
  - Current rule: "Maps the payload again with revision 9. The call keeps its id, so an app that already ran it returns its first result."
- The page never remembers the choice. Each event starts on "As it ran".

**The `mapping_error` notes,** in 12.5px `text.muted`, where the button would be:

- Rule unchanged: "Its map failed, and **invoice-to-budget** hasn't changed since, so a replay would fail the same way. Fix the map, apply the rules, then replay."
- Rule no longer active: "Its map failed, and **invoice-to-budget** isn't active any more, so there's nothing to replay it with."

### 12.4 The detail panel

**The button,** where the board puts it, between the timeline and the payload: full width, 36px tall, radius `9`, `status.danger-fill` with `text.on-accent`, 13px weight 600, as on the board.

- **It shows** when any delivery is `failed`, whatever the event's status. A row that is still retrying another call can have one failed call.
- **Its words:** "↻ Replay now" for one failed call, as on the board. "↻ Replay 2 failed calls" for more, so the person knows a click replays all of them. The glyph is `aria-hidden`.
- **It sends** `{ "select": { "ids": [<event id>] }, "against": <choice> }` (ADR-0024 §11).
- **"View contract"** stays hidden until the Contracts page is built (§10).

| State                                           | The replay area                                                                                                                                                                                                                                                                        |
| ----------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Sending the request**                         | the button reads "Replaying…", `aria-disabled="true"`, and keeps focus. A second click does nothing                                                                                                                                                                                    |
| **Started** (`201`)                             | the button is replaced by a line in 12.5px `text.muted`: "Replay started by you at 10:58:00 · 1 call". It has `tabindex="-1"` and takes focus, so focus isn't lost with the button. The polite announcer says "Replaying budget.add_row". The detail refetches as `changes` grows (§5) |
| **Some calls skipped**                          | the started line, then §12.5's notes                                                                                                                                                                                                                                                   |
| **Nothing to replay** (`409 nothing_to_replay`) | the page plans the same request (`POST /api/v1/replays/plan`) to say why. Skips show as §12.5's notes. With no call left in the plan: "Nothing to replay: its calls were replayed from somewhere else." The detail refetches                                                           |
| **Rules changed** (`409 rules_changed`)         | "The rules changed while this started, so nothing was replayed. Check the choice and replay again." in `status.danger`. The page refetches the rules, so the choice is current. The button stays                                                                                       |
| **Any other error**                             | "Couldn't start the replay." and the problem's `title` in `text.muted`, under the button. The button stays and is the retry                                                                                                                                                            |
| **Failed again**                                | the delivery is `failed` again, so the button is back. The started line stays above it until another event is selected                                                                                                                                                                 |

**Announcing the outcome.** For a replay started from this panel, the polite announcer speaks once when each replayed call settles: "budget.add_row delivered on replay" or "budget.add_row failed again: schema mismatch", with §1's why. Only while its event stays selected.

**The timeline.** A delivery with a `replay` gets two steps: its call step, which now tells how the run _before_ the replay ended, and a replay step right after it.

The call step's sub line, for a replayed delivery, reads the attempts up to `base`:

| Before the replay                                 | Sub line                                                            |
| ------------------------------------------------- | ------------------------------------------------------------------- |
| at least one attempt                              | "{last attempt before the replay} · 3 attempts", in `status.danger` |
| no attempts (its map failed, or it expired first) | "nothing was sent", in `status.danger`                              |

The reason of a run before the replay isn't kept (the delivery has one `reason`), so this line says what happened, not why the hub stopped. Its dot is `status.danger`, filled.

The replay step:

| The run                   | Title             | Sub line                                                                                   | Dot                     |
| ------------------------- | ----------------- | ------------------------------------------------------------------------------------------ | ----------------------- |
| `pending`, no attempt yet | "Replaying…"      | "sent by you at 10:58:00", as the board's "sent by you just now"                           | `text.muted`, hollow    |
| queued, its app offline   | "Replaying…"      | "target offline · queued · started by you at 10:58:00"                                     | `text.muted`, hollow    |
| `sending`                 | "Replaying…"      | "sending · attempt 1 of 5"                                                                 | `text.muted`, hollow    |
| retrying                  | "Replaying…"      | §5's retrying line, in the run: "{last attempt} · retry 2 of 5 at 10:58:32"                | `text.muted`, hollow    |
| delivered                 | "Replayed by you" | "✓ 200 OK in 44 ms", as on the board. On a later try: "✓ 200 OK in 44 ms · attempt 3 of 5" | `accent.fg`, filled     |
| failed again              | "Replay failed"   | §5's failed line for its `reason`, in the run: "{last attempt} · gave up after 5 of 5"     | `status.danger`, filled |

- **With the current rule,** the sub line ends "· current rule, revision 9".
- **"10:58:00"** is the replay's `at`, a clock time, for §5's reason: no timers.
- **Only the latest replay** is a step (ADR-0024 §2 keeps one per delivery). Earlier replays show in the attempts (below) and in the audit log.
- The ✓ is `aria-hidden`. The step reads "Replayed by you, 200 OK in 44 ms".

**Input sent,** for a delivery replayed with the current rule: under the heading, in 12px `text.subtle`, "Mapped again by revision 9 when replayed at 10:58:00." The box shows the new input, the one now sent. The input from before isn't kept.

**Attempts:** before the first attempt of the latest replay, a divider line, not a button, mono 11.5px `text.subtle`: "Replayed by you at 10:58:00 · as it ran", or "· with the current rule". Attempt numbers keep counting up across it, as the hub sends them.

### 12.5 Skips on the page

When the hub skips a call (ADR-0024 §3), the replay area lists it under the started line, one note per call, 12.5px `text.secondary`, the action in mono:

| Code                | Note                                                                                                                                                | Action, a text button                                   |
| ------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------- |
| `no_input`          | "**budget.add_row** wasn't replayed: its map failed when it ran, so there's no input to send."                                                      | "Replay with the current rule", when its rule is active |
| `rule_not_active`   | "**budget.add_row** wasn't replayed: **invoice-to-budget** isn't active any more."                                                                  | "Replay as it ran"                                      |
| `rule_not_matching` | "**budget.add_row** wasn't replayed: **invoice-to-budget** no longer listens for shop.order.paid."                                                  | "Replay as it ran"                                      |
| `map_failed`        | "**budget.add_row** wasn't replayed: the current map of **invoice-to-budget** fails on this payload." Then its problems as §5's "Map problems" list | "Replay as it ran", unless its own map failed too       |
| `changed`           | "**budget.add_row** wasn't replayed: it changed just before, perhaps replayed from somewhere else."                                                 | none: the detail refetches                              |

- **The action** replays that one call, `{ "ids": [<call id>] }`, with the other `against`. It follows the button's states above.
- The notes stay until another event is selected.

### 12.6 Replaying a batch from the Events page

**The bar.** When the Failed chip is pressed (alone, or with Retrying as `problems`) and the list has at least one row, a bar shows between the toolbar (or the filter row) and the column header:

- 44px tall, padding `8 12`, a `border.divider` bottom edge, as the filter row.
- On the left, 12.5px `text.muted`: "Fixed the cause? Replay the failed calls in this list."
- On the right, a button in the Retry style (BORG-404), 28px tall: "↻ Replay failed calls…". The ellipsis says a dialog follows.
- It sends the list's own filter: `{ "select": { "app", "rule", "q" } }`, each only when set (ADR-0024 §4). The list has no time window, so neither does the batch. The CLI's `--since` covers that.
- **Not on the Overview,** and not while Retrying alone is pressed: it would replay nothing the list shows.

**Clicking it** plans first (`POST /api/v1/replays/plan`, `against: original`). The button reads "Checking…", `aria-disabled`, while it waits.

| Plan answer            | What shows                                                                                                                                                                                        |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| calls to replay        | the dialog                                                                                                                                                                                        |
| no calls               | in the bar, in place of the left text: "Nothing to replay: no failed calls match now." Its row list refetches                                                                                     |
| `422 replay_too_large` | in the bar, in `status.danger`: "More than 1,000 failed calls match. Narrow the list by app, rule or search, then replay." and in `text.muted`: "For a time window, use `koopla replay --since`." |
| any other error        | "Couldn't check what to replay." and the problem's `title`. The button is the retry                                                                                                               |

**The dialog** is the command palette's dialog (BORG-403): the backdrop, `bg.surface`, 1px `border.default`, radius `16`, `shadow.popover`, at the palette's top offset. 560px wide at most and `100vw − 32px` below that, padding `20`, its body scrolling inside `80vh`. `role="dialog"`, `aria-modal="true"`, named by its h2.

Top to bottom:

1. **h2,** 17px weight 600: "Replay 12 failed calls?" One: "Replay 1 failed call?"
2. **What it takes,** 13px `text.muted`: "Every failed call from the last 7 days that involves **budget**, for rule **invoice-to-budget**, matching "inv"." With no filter: "Every failed call on this hub, from the last 7 days." It names the same filters as the filter row and search box.
3. **Run with,** only when any planned call's rule changed (§12.3, compared per `ruleSet.from`). The fieldset of §12.3, its options worded for many calls, "As they ran" and "Current rules", and their counts in its description: "As they ran · 12 calls", "Current rules · 11 calls, 1 skipped". Picking "Current rules" plans again with `current`. While that plan loads, the list below shows skeleton rows and the confirm button is `aria-disabled`.
4. **The calls,** grouped by target action, as the CLI's plan: one row per action, mono 12.5px `{app}.{action}` in `text.primary`, then "9 calls" in tabular `text.secondary`, then the rule ids in 12px `text.subtle`. Sorted by count, most first. Every action is listed. Calls are counted, not listed one by one: up to 1,000 rows would bury the question.
5. **Won't be replayed,** when the plan has skips: an h3 "Won't be replayed (2)", 13px, then one line per skip code and rule, in 12.5px `text.secondary`, using §12.5's words in the plural: "1 call: its map failed when it ran, so there's no input. The current rules can replay it." For `map_failed`, the first problem follows in mono `status.danger`. No per-call actions inside the dialog.
6. **The guarantee,** 12.5px `text.subtle`: "Each call keeps its id, so an app that already ran it returns its first result instead of running it again."
7. **Buttons,** right-aligned, gap `8`: "Cancel" in the Retry style, then "Replay 12 calls" in the Replay button's style, 36px tall. **Focus starts on Cancel,** as the CLI's `(y/N)` defaults to No. When every call is skipped, the confirm button is `aria-disabled` and reads "Nothing to replay".

**Confirming** sends `POST /api/v1/replays` with the same `select` and the chosen `against`. The button reads "Replaying…".

| Answer                  | What happens                                                                                                                               |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| `201`                   | the dialog closes. The bar shows the progress line (below), which takes focus (`tabindex="-1"`)                                            |
| `409 nothing_to_replay` | in the dialog, above the buttons: "Nothing to replay any more: these calls stopped failing." The confirm button goes; Cancel reads "Close" |
| `422 replay_too_large`  | above the buttons, `status.danger`: "More than 1,000 match now. Close this and narrow the list first."                                     |
| `409 rules_changed`     | above the buttons: "The rules changed. Here is the plan again." and the dialog plans again with the same choice                            |
| any other error         | above the buttons, `status.danger`: "Couldn't start the replay." and the problem's `title`. The confirm button is the retry                |

**Escape, Cancel and the backdrop** close the dialog with nothing sent, and focus returns to the bar's button.

**The progress line** replaces the bar's text while the replay runs, read from `GET /api/v1/replays/{id}`. The page reads it again on each `activity` message, at most every 2 s, until nothing is pending or sending:

- Running: "Replaying 12 calls · 4 delivered · 1 failed again · 7 running". Parts at 0 are left out. "Failed again" is `status.danger`.
- When the hub took a different number than the plan: "Replaying 13 calls (1 failed after the check) · …".
- Settled: "Replayed 12 calls · 11 delivered · 1 failed again", then a "Dismiss" text button that brings the bar back. The polite announcer says it once.
- `untracked`: "· 1 replayed again elsewhere".
- **A read that fails** keeps the last line and adds "· couldn't refresh". The list still updates through `activity`.
- Replayed rows leave the Failed list as they become pending (§3, "Merging, holding and leaving"). Calls that fail again come back.

### 12.7 The Overview's Event stream

The board's Replay button, on each failed line: 26px tall, padding `0 10`, radius `7`, `status.danger-fill` with `text.on-accent`, 12px weight 600, after the pill.

- **The line is no longer one link.** A button can't sit inside a link. The time, the event and the pill stay the link to `/events?event={id}`, and Replay sits after it, outside. The line's layout doesn't change.
- **Its name:** "Replay invoicer.invoice.created to budget.add_row".
- **It sends** `{ "select": { "ids": [<call id>] }, "against": "original" }`. The Overview never offers the choice. The line links to the Events page, which does.
- **Not on `mapping_error` lines** ("✕ map failed"): `original` would skip them. Their link leads to the Events page, which explains (§12.3).

| State                   | The line                                                                                                                                                                                           |
| ----------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| sending                 | the button reads "Replaying…", `aria-disabled`                                                                                                                                                     |
| `201`                   | the button goes. Focus moves to the same line's link. The announcer says "Replaying budget.add_row". The pill follows the delivery through `activity`: "◌ sending", then "✓ replayed" or "✕ {why}" |
| `409 nothing_to_replay` | the button goes. The announcer says "Nothing to replay: it was replayed from somewhere else"                                                                                                       |
| any other error         | the button reads "Retry", in the Retry style, described by the problem's `title`. The announcer says "Couldn't replay budget.add_row"                                                              |

- **Under Problems,** a line replayed from the panel stays, showing its progress and then "✓ replayed", until 8 newer problem lines push it out or the filter changes. The board drops it at once, but a line that vanishes takes the person's focus and their only sign that it worked.
- **Pause** doesn't stop a replay. The paused line's pill still changes in place (§3).
- **Live events** (9 or more apps) has no Replay, as on its board. Its lines link to the Events page.

### 12.8 Keyboard and screen readers

- **Tab order in the detail:** the timeline's filter buttons → "Run with" (one stop, arrows inside) → Replay → the skip notes' buttons → the payload.
- **The dialog** traps Tab, as the command palette does: Run with → Cancel → Replay. Escape closes it. Nothing behind it is reachable.
- **Focus never moves on its own,** except as above: to the started line or the progress line when a button goes away, to the line's link on the Overview, and back to the bar's button when the dialog closes.
- **No single-key shortcuts.** The CLI's `koopla dev` has `r` (P4); the dashboard doesn't.
- **Every glyph** ("↻", "✓") is `aria-hidden`. Names and announcements say the words.

### 12.9 States, odd data, light and dark

- **The event is deleted** while a replay runs: §6's "This event is gone". The progress line counts it as `untracked`.
- **A 63-character app or rule id** wraps anywhere in the notes and the dialog (`overflow-wrap: anywhere`), in `<bdi>`.
- **A batch of 1,000 calls to 40 actions** lists 40 rows in the dialog's scrolling body.
- **No new colours.** `text.on-accent` on `status.danger-fill`, `text.muted` and `text.subtle` on `bg.surface`, and `status.danger` on `bg.surface` were measured in BORG-404 and BORG-405, in both themes. The dialog's backdrop is the palette's.
- **Targets:** Replay buttons, radios and text buttons are at least 24px tall.
- **Motion:** the dialog uses the palette's in and out animation, off under reduced motion. Steps that appear on refetch don't animate (§5).
- **axe** passes in both themes for every state in §12.4 to §12.7.

### 12.10 Deviations from the boards (the PR names these)

1. "Run with" appears when a rule changed since the call ran. The boards have no rule-version choice.
2. "↻ Replay 2 failed calls" for an event with more than one.
3. The call step tells the run before the replay. "Replaying…" says "sent by you at 10:58:00", a clock time, not "just now".
4. Skips, the batch bar, its dialog and its progress line are new.
5. On the Overview, a replayed line stays under Problems, and the line's link stops before Replay.
6. No Replay on `mapping_error` lines, nor on Live events (9 or more apps), as on its board.

### 12.11 What the PR needs for my review and QA

- **Screenshots beside `events.png`,** both themes at 1440px: the board's state; "Run with" on both options; the two `mapping_error` notes; sending, started, each skip note, nothing to replay, rules changed and an error; the timeline replaying, queued, retrying, delivered and failed again; Input sent after a current replay; the Attempts divider; the batch bar; the dialog with a choice and skips; replay too large; the progress line running and settled; a 63-character rule id.
- **Beside `overview.png`:** a failed line with Replay, replaying, "✓ replayed" under Problems, and the Retry state.
- **A keyboard log:** select a failed event → Run with → Replay → the started line; then Failed chip → the bar → the dialog → Cancel → the bar again. Focus noted at each step, and what the announcer said.
- **axe:** 0 violations on each screenshot.

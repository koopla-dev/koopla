# Dashboard: the Contracts page (BORG-413)

The Contracts artboard (`source/Contracts.dc.html`, `artboards/dashboard/contracts.png`) is the target for layout, spacing, type and colour. This spec settles what the board leaves open, the list in [ADR-0023 §12](../../docs/adr/0023-contracts-page-comparisons-diffs-and-rule-use.md#12-delivery): the words and marks for each contract status, including `breaking` with no paused rules, the 40-change case, the schema diff, the rules section and a pin that partly fails, every state the board doesn't draw, keyboard use, and WCAG 2.1 AA.

Token names are `tokens.json` paths, used through `@koopla/design/tailwind.css`. Sizes that aren't tokens go in `dashboard/src/styles/theme.css`, each naming this spec or its artboard. Everything else follows the BORG-403 shell spec, the BORG-404 Overview and Apps spec, [`dashboard-events.md`](dashboard-events.md) and [`dashboard-audit.md`](dashboard-audit.md): the Retry style, the 300 ms loading delay, the focus ring, the polite announcer, app ids instead of display names, tabular numerals, and `ago()` for relative times.

**Contract:** ADR-0023. Each app's status comes from `App.contract` (§4). The comparison is `GET /apps/{app}/compare?from=V&to=W` (§2), grouped by `changes.ts` (§6), drawn by `schemaDiff.ts` (§7), with rule use and rule state from `ruleUse.ts` (§8). A finding has `code`, `effect`, `at`, `path`, `reason` and `rules` (ADR-0020 §6).

**Sample data on the board:** "Budget", "Mira K." and "by the Budget app on deploy" are sample data. The hub knows app ids, not display names or owners, and doesn't store who published a version (ADR-0023 §10).

---

## 1. Statuses: marks and words

One status per app, from `status.ts` (ADR-0023 §4). The list row, the header counts, the card's pill and the current version's dot all draw it the same way.

| Status     | Mark (22px, radius `6`)                                           | List row's second line                    | Card pill                                                                      | Current version's dot |
| ---------- | ----------------------------------------------------------------- | ----------------------------------------- | ------------------------------------------------------------------------------ | --------------------- |
| `paused`   | "✕" in `status.danger` on `status.danger` at `opacity.26` (board) | "4 breaking changes · 18 min ago" (board) | "4 breaking changes", `status.danger`, border at `opacity.66` (board)          | `status.danger`       |
| `breaking` | "!" in `status.warning` on `status.warning` at `opacity.26`       | "4 breaking · nothing paused"             | "4 breaking changes, nothing paused", `status.warning`, border at `opacity.66` | `status.warning`      |
| `passing`  | "✓" in `accent.fg` on `accent.default` at `opacity.1F` (board)    | "passing · changed 2 h ago" (board)       | "Passing", `accent.fg`, border at `opacity.55` (board)                         | `accent.fg`           |
| `first`    | "✓" as `passing`                                                  | "first version · 3 days ago"              | "First version", `text.muted`, border `border.tag`                             | `accent.fg`           |

- **The count** in each `paused` and `breaking` line is `App.contract.breaking`: the breaking findings of the check the publish made. It is the current version's status, so it doesn't change when the page compares another pair (§4).
- **The time** is the current version's `publishedAt` through `ago()`. "changed" stays on `passing`, as on the board. A `breaking` line drops the time: the row has room for about 31 characters, as the board's "4 breaking changes · 18 min ago", and why it isn't red matters more. The time is in its accessible name and on the card.
- **`breaking` with nothing paused** is amber, not coral. It needs a major version, but it stops nothing now: no rule uses the change, or its rules were pinned or resumed. "nothing paused" says why it isn't red without claiming more than the hub knows. The "!" mark is the shape difference from "✕", so colour never carries it alone.
- **Glyphs are `aria-hidden`.** Each row's and pill's name carries the status in words (§10).

### The header counts

"56 apps · 55 passing · 1 breaking · checked on every deploy", as on the board.

- **apps** counts every app. **passing** counts `passing` and `first`. **breaking** counts `paused` and `breaking`: both have a breaking change.
- **The breaking number's colour:** `status.danger` when any app is `paused`, `status.warning` when only `breaking` apps, `text.primary` at 0. The passing number is `accent.fg`, as on the board.
- "checked on every deploy" is copy, not data (ADR-0023 §10).

### The nav badge

The count of `paused` apps, mono 12px `status.danger`, hidden at 0 (ADR-0023 §4), as on the board. It matches Overview's Needs attention, not the header's "breaking": the badge says how many apps stop rules. Its link's name is "Contracts, 1 app pausing rules" ("2 apps pausing rules").

## 2. Layout

Top to bottom, as on the board:

1. **Header:** the h1 "Contracts" and the counts line (§1). **"Contract policy" is not built** (ADR-0023 §10); nothing takes its place.
2. **Two columns,** the app list (300px) and the contract card (`minmax(0, 1fr)`), gap `14`, `align-items: start`.
   - **The list is sticky** at `wide` and above: `position: sticky`, `top` 22px (`main`'s top padding), and `max-height: calc(100dvh - 44px)`. Its rows scroll inside the card below the caption, so a hub of 56 apps keeps the list beside a long diff.
   - The card grows with its content. The page scrolls.
3. **Below `wide`** (780px), one column: the list, then the card. The list shows its first 5 rows in order, plus the selected app's row if it isn't among them, then a full-width "Show all 56 apps" text button (12.5px `text.muted`, padding `11 14`). Open, it reads "Show fewer". The list has no own scroll area there.

### The list card

As on the board: `bg.surface`, 1px `border.default`, radius `16`, `overflow: hidden`. The caption "Problems first, then most recently changed", padding `12 14`, 12px `text.subtle`, 1px `border.row` below.

**A row,** as on the board: padding `11 14`, gap `12`, 1px `border.divider` below, a 2px left edge, transparent unless selected.

| Part        | Style                                                                                                                                                              |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Mark        | §1, `flex: none`                                                                                                                                                   |
| Name        | the app id, 13.5px `text.primary`. One line, ellipsis, the full id in `title`                                                                                      |
| Second line | §1, 12px `text.subtle`, `margin-top: 2px`. One line, ellipsis; the row's accessible name always has it in full                                                     |
| Version     | "v3.1.0", mono 12px `text.muted`, `flex: none`, `max-width: 96px`, ellipsis, the full version in `title`                                                           |
| Selected    | `bg.hover` and the 2px edge in `accent.default`, as on the board. The board's edge is accent for a breaking app too; keep it: the edge marks selection, not status |
| Hover       | `bg.hover`, as the board's `.hov`                                                                                                                                  |

**Order:** ADR-0023 §4: rank, then the current version's `publishedAt`, newest first, then the id.

## 3. The contract card

`bg.surface`, 1px `border.default`, radius `16`, `overflow: hidden`. Top to bottom: the header (§3.1), the versions (§3.2), the changes (§5), the schema diff (§6) and the rules (§7). Sections are separated by a 1px `border.row` line, as on the board.

### 3.1 Header

Padding `18 20`, as on the board.

- **The h2** is the app id, 20px weight 600, `-0.02em`, `overflow-wrap: anywhere`, so a 63-character id wraps instead of widening the card. Then the version, mono 13px `text.muted`, and the pill (§1): padding `3 10`, radius `pill`, 12px.
- **The line below,** 12.5px `text.subtle`, `margin-top: 6`:
  - `paused`, `breaking`, `passing`: "Published 18 min ago · checked against 2 rules"
  - `first`: "Published 3 days ago · used by 2 rules"
  - no rule uses the app: "Published 18 min ago · no rules use it yet"
  - **"Published 18 min ago" is a link** to `/audit?app={app}&kind=contract`, which says who published it (ADR-0023 §10). It keeps the line's colour, with a 1px underline in `border.hover` at offset 3; hover turns it `text.primary`. Its `title` is the full time, "Dec 7, 2026, 11:03".
  - The rule count is every active rule that uses the app (§7), today. "1 rule", "2 rules".
- **"Open manifest →"**, on the right, as on the board: 13px `accent.fg`, hover `accent.hover`. It opens a dialog, so it is a `button` styled as the board's link (§8).

### 3.2 Versions

Padding `18 20 6`, as on the board.

- **The caption** "Versions · click one to compare with v3.1.0", 12px `text.subtle`, as on the board. For `first`: "Versions · this is the first one, so there is nothing to compare yet". After a rollback the current version isn't the newest; the caption then reads "Versions · v3.0.2 is current · click one to compare with it".
- **The line:** each version a 14px dot on the 2px `border.control` track, its version (mono 12.5px) and its time (11.5px `text.subtle`) below, spread with `justify-content: space-between`, the first aligned left and the last right, as on the board. Oldest on the left, by precedence (ADR-0023 §5).

| Dot               | Ring and fill                           | Version text   | Scale |
| ----------------- | --------------------------------------- | -------------- | ----- |
| Current           | ring and fill in the status colour (§1) | `text.primary` | 1.15  |
| `from` (compared) | ring and fill `text.primary` (board)    | `text.primary` | 1.15  |
| Any other         | ring `border.field`, fill `bg.surface`  | `text.subtle`  | 1     |

- **The other dots' ring is `border.field`,** not the board's `#3A3F4A` (`border.hover`): a dot you can pick is a control, and its boundary needs 3:1 on `bg.surface` (WCAG 1.4.11). The track stays `border.control`; it is decoration.
- **The scale** animates as on the board, `.25s cubic-bezier(.3,1.5,.5,1)`, off under reduced motion.
- **At most 6 versions show** (3 below `wide`): the current one, `from`, the publish's `against`, then the newest of the rest. Any version that doesn't show is in a native `select` at the left end of the line, labelled "Earlier versions" visually hidden, its first option "{n} more…", each option "v2.4.0 · 3 months ago". Picking one makes it `from` and puts it on the line, replacing the oldest shown version that isn't current, `from` or `against`. A "⋯" in `text.subtle` sits on the track where versions are hidden, `aria-hidden`.
- **Labels never collide:** with 6 versions, each label has at least 120px at 1440px. A version longer than 12 characters truncates to `max-width: 104px` with ellipsis, the full version in `title` and in the option's name.
- **Comparing other than the publish's pair:** when `from` isn't `contract.against`, a line under the track, 12px `text.subtle`, `margin-top: 12`: "The publish compared v3.0.2 with v3.1.0." followed by a text button "Show that" (`accent.fg`) that clears `from`. The pill and the list keep the publish's status; the changes (§5) are this pair's.

## 4. Which pair the page compares

ADR-0023 §5 and §9: `to` is always the current version. `from` is the URL's `from`, or `contract.against`. An app with no `contract` (`first`) compares nothing: the card shows the current schemas (§6.6) and its rules (§7).

## 5. Changes

Below the versions. This replaces the board's tab row, which fits two actions but not the 40-change case. It keeps the board's look: the same mono 13px tabs with the 2px accent underline.

### 5.1 The toolbar

Padding `14 20 10`, a row, `justify-content: space-between`, `flex-wrap: wrap`, gap `12`.

- **Left:** the h3 "Changes", 14px weight 500, then in 12.5px `text.muted`, gap `10`: "4 breaking · 2 safe · v3.0.2 → v3.1.0". The numbers count the comparison's findings. "breaking" is `status.danger` when any is breaking. With no findings: "no changes · v3.0.2 → v3.1.0".
- **Right: "Breaking only",** a toggle button (`aria-pressed`) in the Audit chips' style: 28px tall, padding `0 10`, radius `8`, 1px `border.control`, 12.5px `text.muted`; pressed, `bg.canvas` text on `text.primary`. It sets `only=breaking` in the URL (ADR-0023 §9), written with `replace`. Disabled with no breaking finding, unless it is already on (§9).

### 5.2 The group tabs

A `tablist` named "Actions and events", padding `0 20`, gap `4`, 1px `border.row` below, as on the board. **It wraps** onto more rows rather than scrolling, so every broken group stays in view: 40 changes across 12 groups take two or three rows.

- **One tab per group with a finding,** in ADR-0023 §6's order: groups with a breaking finding, then groups with only safe ones; actions, then events; by name.
- **A tab:** padding `9 12`, the group's name in mono 13px, as on the board (`text.primary` selected, `text.subtle` otherwise, the 2px underline `accent.default` when selected). Then, gap `6`, its count in mono 11px:
  - breaking > 0: "✕ 3" in `status.danger`
  - otherwise: "✓ 2" in `accent.fg`
- **Events** carry "event" after the name, 11px `text.subtle`, so an event and an action with the same name stay apart. Actions carry nothing, as on the board.
- **Long names** truncate at `max-width: 240px` with ellipsis; the tab's name has it in full.
- **Unchanged groups** fold behind a text button after the tablist, in the same row: "Show 12 unchanged", 12.5px `text.muted`, padding `9 8`, `aria-expanded`. Open, they follow as tabs, after a 1px `border.control` divider 16px tall, with no count, and the button reads "Hide unchanged". They are open by default when no group has a finding, and whenever the URL selects one.
- **Breaking only** shows only the groups with a breaking finding, and hides the unchanged button.
- **The selected group** is the URL's `action` or `event`, or the first tab (ADR-0023 §9). A tab sets it with `replace`. Changing group resets the part (§5.3) and keeps the scroll position of the page.

### 5.3 The part switch

At the top of the tab panel, padding `12 20 0`, for a group that is an action: a segmented control "input" / "output" in the Events range control's style (`bg.control`, radius `8`, mono 12px, the pressed segment `bg.selected` and `text.primary`), each with its count as in §5.2 when it has findings. An event shows "payload" as a 12px `text.subtle` label in the same place, so the panel doesn't jump between kinds.

**The part shown first** is the first of input, output with a breaking finding, then the first with any finding, then input. A finding on the whole action (`at` is `/actions/<name>`) counts in both parts.

### 5.4 The change list

Below the part switch, padding `10 20 14`. Every finding in the group, both parts, in the report's order: the record of what changed, which the diff (§6) then shows in place (ADR-0023 §6).

A line reads like `koopla test`'s (`CliTest.dc.html`), in a grid `16px minmax(0, 1.2fr) minmax(0, 1fr) auto`, gap `12`, row padding `5 0`:

| Column | Shows                                                                                                                                                                          |
| ------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Mark   | "✕" `status.danger` for breaking, "✓" `accent.fg` for safe, `aria-hidden`                                                                                                      |
| Where  | the part and path, mono 12.5px `text.primary`: `input.amount`, `output`, `payload.items.sku`. A whole-action finding shows "action", a whole-event one "event". A button: §5.5 |
| Reason | the finding's `reason`, 12.5px `text.muted`: "number → string", "now required", "removed". It wraps                                                                            |
| Effect | "breaking" mono 12px `status.danger`, or "safe" mono 12px `accent.fg`, as on the CLI board                                                                                     |

- **Rules,** when the finding's `rules` isn't empty: a second line under Where and Reason, 12px `text.subtle`: "used by" then each rule id as a link to `/rules/{id}` (mono 12px `text.muted`, hover `text.primary`), comma-separated. More than 3 fold into "+4 more" (the shared `MoreList`).
- **Paths:** members join with ".". A member that holds ".", a space or is empty prints quoted, as `metadata."a.b"` and `""`, so the path reads one way only. An empty path is the part itself.
- **Long text** wraps with `overflow-wrap: anywhere`; nothing truncates in the change list, because it is the record.

**Folding safe changes** (ADR-0023 §6):

- In a group with a breaking finding, its safe findings **start folded** into one line: "✓ 2 safe changes", the mark in `accent.fg`, the words 12.5px `text.muted`, a button with `aria-expanded`. Open, it reads "Hide 2 safe changes" and the safe lines follow it. The breaking ones are what needs reading; the safe ones are a click away.
- In a group with only safe findings, they **start open**: there is nothing else to read.
- The fold state is kept per group while the page is open, not in the URL.
- **Breaking only** hides the safe lines and their fold line.

### 5.5 From a finding to its line

The Where button switches the part if needed, scrolls the first diff row the finding annotates into view (`block: "nearest"`), and outlines that row in `accent.fg` (1px, inset) for 1.2 s. Focus stays on the button. A finding with no line (§6.4) does nothing more than switch the part, and its button's description says "Not drawn in the diff".

## 6. The schema diff

One part of one group, as `schemaDiff.ts` gives it (ADR-0023 §7).

### 6.1 Columns

As on the board: two equal columns, the left `from` and the right `to`, a 1px `border.row` between them. Each starts with its header, "v3.0.2", mono 12px `text.subtle`, padding `10 16`, 1px `border.divider` below.

**Rows are aligned,** a deviation from the board, which runs each column on its own. A member on one side only leaves a blank cell on the other, filled `bg.inset`, so `amount` faces `amount` however long the schema is. The board's two-column look stays.

### 6.2 Lines

As on the board: mono 12.5px, line height 1.85, padding `0 16`, `white-space: pre`, a 10px mark column then gap `12`. Each column scrolls sideways on its own (`overflow-x: auto`); rows keep one height, so they stay aligned.

| Line                          | Mark                    | Background                               | Text             | Extra                                   |
| ----------------------------- | ----------------------- | ---------------------------------------- | ---------------- | --------------------------------------- |
| Unchanged                     | none                    | none                                     | `text.muted`     | —                                       |
| Breaking, `from` side         | "−" `status.danger`     | `status.danger` at `opacity.14` (board)  | `text.primary`   | a 2px inset left bar in `status.danger` |
| Breaking, `to` side           | "+" `status.danger`     | `status.danger` at `opacity.14` (board)  | `text.primary`   | the same bar                            |
| Safe, `from` side             | "−" `accent.fg`         | `accent.default` at `opacity.12` (board) | `text.primary`   | —                                       |
| Safe, `to` side               | "+" `accent.fg`         | `accent.default` at `opacity.12` (board) | `text.primary`   | —                                       |
| Changed, no finding (neutral) | "−" / "+" `text.subtle` | `bg.hover`                               | `text.secondary` | —                                       |

- **"Removed"** lines carry only the left mark, **"added"** only the right, **"changed"** both, as on the board.
- **The breaking bar** is the shape that tells breaking from safe without colour (WCAG 1.4.1). The board's removed lines are all coral; here a removed line takes its finding's effect, so a safe removal (an optional field an app sent, say) reads green.
- **Neutral lines** are changes the checker ignores, such as a `description` (ADR-0023 §7): shown, so the diff is honest, but quiet.

### 6.3 Folding unchanged lines

- **3 rows of context** show above and below each changed row. A run of unchanged rows that would hide **4 or more** folds into one full-width row: "⋯ 14 unchanged lines", mono 12px `text.subtle`, `bg.inset`, 28px tall, padding `0 16`, a button.
- **Opening it** shows the run and turns the row into "Hide 14 lines" above it, so focus stays on the same button. Opened runs stay open while the part shows.
- **Breaking only** folds safe and neutral rows as if they were unchanged, so only the breaking rows and their context show. A safe row that falls inside the context still draws as safe.
- The board's Budget diff has no run long enough to fold, so it shows whole, as on the board.

### 6.4 What the diff can't show

- **The budget** (ADR-0023 §7.1): when a side stopped inlining, a note above the columns, padding `10 20`, 12.5px `text.muted` with the info glyph in `status.info`: "This schema is too large to expand every shared schema, so the deeper `$ref`s show as written. The change list above has every change."
- **A `$ref` loop** shows as written, with no note: it is the schema's shape.
- **A finding with no line** is still in the change list (§5.4).

### 6.5 Added and removed actions and events

- **Added:** the left column holds one cell, "Not in v3.0.2", 12.5px `text.subtle`, padding `10 16`; the right shows every line as added, with the `action_added` finding's effect.
- **Removed:** the reverse, "Not in v3.1.0" on the right.

### 6.6 One column: unchanged groups and first versions

An unchanged group, or any group of a `first` app, shows the `to` schema in one full-width column, headed "v3.1.0 · unchanged since v3.0.2" or "v1.0.0". Over 80 lines, it shows 60 then "Show all 240 lines", the §6.3 fold row's style.

### 6.7 Below `wide`

The board's `.cols` stacks the columns, which loses the alignment. Below 780px the diff is **one column instead,** unified: each changed row shows its `from` line, then its `to` line; unchanged rows show once. The header reads "v3.0.2 → v3.1.0". Marks, colours, the bar and folding are the same.

## 7. Rules

Padding `18 20 20`, 1px `border.row` above, gap `12`, as on the board.

- **The title,** 14px weight 500: "Rules affected (2)" when any rule is paused at this app, pinned at this app or in the comparison's `affected`; otherwise "Rules using this contract (5)" (ADR-0023 §8). It is an h3.
- **A row,** as on the board: padding `10 12`, 1px `border.default`, radius `10`, gap `12`. The 8px dot, the rule id (mono 12.5px, a link to `/rules/{id}`, `text.primary`, hover underline), and the state on the right, 12px.
- **A second line** under the id for a rule in the comparison's findings, 12px `text.subtle`: "uses amount, currency": the rule's own map entries, from the findings' `rules[].fields`, comma-separated, up to 3 then "+2 more". Rows without one keep the board's single line.
- **Order** is ADR-0023 §8's. More than 8 rows: the first 8 then "Show all 23 rules", 12.5px `text.muted`.

| The rule's state (ADR-0023 §8)                | Dot              | State text                                                        | Text colour      |
| --------------------------------------------- | ---------------- | ----------------------------------------------------------------- | ---------------- |
| a contract pause at this app                  | `status.danger`  | "paused automatically" (board), then " · 12 held" when `held` > 0 | `status.danger`  |
| pinned at this app, running                   | `accent.fg`      | "pinned to v3.0.2 · running" (board), then the Unpin button       | `text.muted`     |
| pinned at this app, paused for another reason | `status.danger`  | "pinned to v3.0.2 · paused", then Unpin                           | `text.muted`     |
| a manual pause                                | `text.subtle`    | "paused by hand"                                                  | `text.muted`     |
| a contract pause at another app Y             | `status.danger`  | "paused by shop's contract", "shop" a link to `/contracts/shop`   | `text.muted`     |
| running, in the comparison's `affected`       | `status.warning` | "running · uses a breaking change"                                | `status.warning` |
| running otherwise                             | `accent.fg`      | "compatible" (board)                                              | `text.muted`     |

A rule with two reasons reads the first that applies, top to bottom.

**Unpin** is a text button after the state, 12px `text.muted`, hover `text.primary`, 24px tall. It sends `DELETE …/pins/{app}`. Busy, it reads "Unpinning…". If the rule pauses again, its row turns to "paused automatically" and the announcer says "invoice-to-budget is paused again: v3.1.0 still breaks it."

**No rules use the app:** in place of the rows, 13px `text.muted`: "No rules use budget yet. A rule that calls its actions or listens to its events shows here."

### 7.1 Pin

Below the rows, `margin-top: 4`, as on the board.

- **When:** at least one rule has a contract pause at this app, or this page made pins on this app that can still be undone.
- **The button,** as on the board: 36px tall, padding `0 14`, radius `9`, 13px weight 600, `status.danger-fill` with `text.on-accent`.
  - "Pin rules to v3.0.2" (board), "Pin the rule to v3.0.2" for one rule.
  - **Pauses with different `good` versions** get one button each, with their counts so they can be told apart: "Pin 2 rules to v3.0.2", "Pin 1 rule to v2.9.0". Usually there is one.
- **Below the buttons,** 12.5px `text.subtle`, `margin-top: 8`, and the buttons' description: "A pinned rule keeps running against v3.0.2 until the rule changes or a new version of budget works with it again."
- **"Notify app owner" is not built** (ADR-0023 §10).

**Pinning** sends one `PUT` per rule (ADR-0023 §8):

| State                        | The button                                                                               | The rows                                                                            | Announced                                                                            |
| ---------------------------- | ---------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| Sending                      | "Pinning 2 rules…", disabled, `aria-busy`                                                | unchanged                                                                           | —                                                                                    |
| All pinned                   | "✓ Pinned to v3.0.2 · undo" (board): `text.primary` fill, `text.on-accent` text          | "pinned to v3.0.2 · running"                                                        | "2 rules pinned to v3.0.2 and running."                                              |
| **Some pinned, some failed** | "✓ Pinned 2 of 3 rules to v3.0.2 · undo", the board's pinned style; undo removes those 2 | each failed rule keeps "paused automatically", with the callout below under its row | "2 of 3 rules pinned to v3.0.2. invoice-to-budget couldn't be pinned."               |
| None pinned                  | the pin button again, with its count of rules still paused                               | each failed rule's callout                                                          | "No rules were pinned. invoice-to-budget and expenses-to-budget couldn't be pinned." |
| Undoing                      | "Undoing…", disabled                                                                     | unchanged                                                                           | —                                                                                    |
| Undone                       | the pin button again                                                                     | "paused automatically"                                                              | "Pins removed. 2 rules are paused again."                                            |

**The failure callout,** under the failed rule's row, inside its border: padding `10 12`, `bg.danger-subtle`, 1px top `status.danger` at `opacity.40`, 12.5px.

- **422 `rule_incompatible`:** "Couldn't pin: v3.0.2 doesn't fit this rule either." in `status.danger`, then each of the problem's `problems` as a line, mono 12px `text.secondary`, its pointer in `text.subtle`, then "Open the rule →" to `/rules/{id}`. No Retry: it would fail the same way. The pin button no longer counts this rule.
- **404 `rule_not_found`:** "expenses-to-budget was removed, so it wasn't pinned." The row leaves on the next `rules` refetch.
- **422 `pin_current`, 404 `manifest_not_found`, or another problem:** "Couldn't pin: {problem.title}." with Retry, which retries this rule only.
- **A network error:** "Couldn't reach the hub." with Retry.
- A callout stays until the rule's state changes or the person leaves the app. A successful Retry folds that rule into the pinned count.

**Undo** deletes the pins this click made, kept in page state (ADR-0023 §8). Undo is gone after a reload or a change of app; each pinned row's Unpin does the same job then. A failed delete shows the same callout with "Couldn't undo the pin: {problem.title}." and Retry, and the button counts only the pins it still holds.

**Focus** stays on the button through every state: it is the same element with new words. When it is replaced by nothing (the last pin made elsewhere), focus moves to the rules h3.

## 8. Open manifest

"Open manifest →" opens a modal `dialog` with the `to` version's canonical document, from the query the diff already holds (ADR-0023 §9).

- **Size:** `min(880px, 100vw - 32px)` wide, `max-height: 85dvh`, `bg.surface`, 1px `border.default`, radius `16`, the shell palette's shadow.
- **Header,** padding `16 20`, 1px `border.row` below: the h2 "budget v3.1.0", then 12px mono `text.subtle`, the `digest` with the middle elided ("sha256:9f2c…41ab"), its full value in `title`. On the right "Copy JSON" (the shared `CopyButton`) and a close button "✕" named "Close".
- **Body:** the document pretty-printed with 2 spaces, mono 12.5px, line height 1.7, `text.secondary`, padding `16 20`, scrolling inside the dialog both ways.
- **While the document loads:** 12 skeleton lines after 300 ms. **Error:** "Couldn't load the manifest." with the problem's `title` and Retry.
- Escape and the close button close it; focus returns to "Open manifest →".

## 9. States

| State                                                  | List                                                                                                                    | Card                                                                                                                                                                                |
| ------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Loading** (`apps`)                                   | nothing for 300 ms, then 6 skeleton rows: a 22px block and two bars (50%, 70%) in `bg.control`, radius `4`. `aria-busy` | the same delay, then a title bar, 4 dots on the track, 2 tab bars and 8 skeleton lines in each column. The header counts are empty                                                  |
| **No apps**                                            | not shown                                                                                                               | the shared `NoApps` card ("No apps yet" and the pairing card), full width, in place of both columns. The header line reads "0 apps"                                                 |
| **Apps failed**                                        | —                                                                                                                       | in place of both columns: "Couldn't load contracts." with the problem's `title` in `text.muted` and Retry                                                                           |
| **An app that doesn't exist** (`/contracts/old-crm`)   | as usual, nothing selected                                                                                              | the h2 "No app called old-crm", then 13px `text.muted` "It may have been removed, or the link has a typo." and "Show {first app} →"                                                 |
| **Versions loading or failed**                         | —                                                                                                                       | the version line's skeleton, or "Couldn't load versions." with Retry. The rest of the card carries on                                                                               |
| **Comparison loading**                                 | —                                                                                                                       | the toolbar's numbers and the tabs show skeletons after 300 ms. The versions and rules show                                                                                         |
| **Comparison failed**                                  | —                                                                                                                       | in place of §5 and §6: "Couldn't compare v3.0.2 with v3.1.0." with the problem's `title` and Retry. The rules section shows, without the comparison's `affected`                    |
| **Schemas loading** (the comparison is in)             | —                                                                                                                       | the change list shows; the diff shows 8 skeleton lines per column (ADR-0023 §3)                                                                                                     |
| **Schemas failed**                                     | —                                                                                                                       | the change list shows; in place of the diff, "Couldn't load the schemas." with Retry                                                                                                |
| **Rules or rule state failed**                         | —                                                                                                                       | the rules section: "Couldn't load rules." with Retry; no Pin. The header line drops the rule count                                                                                  |
| **First version**                                      | "first version · 3 days ago"                                                                                            | the pill "First version"; one dot; no toolbar, counts or breaking only; tabs for every group with no counts, and §6.6's single column; rules titled "Rules using this contract (n)" |
| **No changes** (a new version with the same schemas)   | `passing`                                                                                                               | the toolbar reads "no changes · v1.1.0 → v1.2.0"; under it, 13px `text.muted`: "These versions declare the same actions and events." Then the unchanged tabs, open                  |
| **Only safe changes**                                  | `passing`                                                                                                               | as usual; "Breaking only" is disabled, with the title "No breaking changes between these versions"                                                                                  |
| **Breaking only, nothing breaking** (an older `from`)  | —                                                                                                                       | "No breaking changes between v2.9.0 and v3.1.0." with a "Show all changes" button that clears `only`                                                                                |
| **No actions or events** in either version             | —                                                                                                                       | in place of the tabs: "This version declares no actions or events."                                                                                                                 |
| **An invalid search value** (`from`, `action`, `only`) | —                                                                                                                       | falls back to its default, silently (ADR-0023 §9), and the URL is rewritten with `replace`                                                                                          |
| **A publish while open** (`apps`)                      | the row moves to its new rank                                                                                           | the line gains the version. A `from` in the URL stays; otherwise the page moves to the new `against`. The announcer says "budget v3.2.0 was published."                             |
| **A pause, pin or apply elsewhere** (`rules`)          | —                                                                                                                       | the rules section updates in place. Not announced                                                                                                                                   |

**Long and odd data:**

- **A 63-character app id:** one line with ellipsis in the list; the h2 wraps.
- **A long version** (`10.12.3-beta.4+build.77`): ellipsis in the list (96px) and on the line (104px), whole in the h2 line and the column headers, which wrap.
- **40 changes across 12 groups:** two or three rows of tabs, the broken ones first; each group's safe changes folded; the diff folded to the changed rows and their context. This is the e2e case (ADR-0023 §11).
- **500 versions:** 6 on the line, the rest in the select.
- **A group name of 64 characters:** the tab truncates at 240px.
- **A reason of 200 characters** and **a path 12 members deep:** both wrap in the change list.
- **A finding used by 30 rules:** 3 links and "+27 more".
- **A schema of 5,000 lines:** folded; with the budget note when inlining stopped.
- **A string value of 2,000 characters** (a long `pattern`): the column scrolls sideways.
- **Property names with ".", spaces or no characters:** quoted in paths (§5.4).

## 10. Keyboard and screen readers

**Tab order:** the list (one tab stop) → "Show all 56 apps" (narrow) → the Published link → Open manifest → the versions (one tab stop) → the earlier-versions select → "Show that" → Breaking only → the tabs (one tab stop) → the unchanged button → the part switch → the change list's Where buttons, fold buttons and rule links, in reading order → the diff's fold rows → the rules' links and Unpin buttons → Show all rules → the pin buttons → each callout's links and Retry.

**The app list is a listbox,** as the Events list: `role="listbox"` named "Apps", one `role="option"` per row with `aria-selected`.

| Key        | Does                                                                                                       |
| ---------- | ---------------------------------------------------------------------------------------------------------- |
| ↑ / ↓      | moves focus and selects; the URL changes with `replace` and the card loads after 150 ms without a keypress |
| Home / End | the first or last app                                                                                      |

- **An option's name:** "budget, v3.1.0, 4 breaking changes, 2 rules paused, published 18 min ago". The rule count comes from `contract.paused`; `breaking` says "nothing paused", `passing` "passing", `first` "first version".
- **The versions are a `radiogroup`** named by the caption, one `radio` per version other than the current one, `aria-checked` on `from`. Arrow keys move and choose, with a roving `tabindex`. A radio's name: "v3.0.2, published 2 weeks ago". The current version is text in the line, read as "v3.1.0, current, published 18 min ago".
- **The tabs** follow the WAI-ARIA tabs pattern with automatic activation: ← / → move and select, Home / End. The tab's name: "add_row, action, 3 breaking and 1 safe change"; an unchanged one: "add_row, action, unchanged". The panel is a `tabpanel` labelled by its tab.
- **The part switch** is two buttons with `aria-pressed`, named "input, 1 breaking change".
- **The change list** is a `ul` named "Changes in add_row". A line reads "input.amount, number → string, breaking, used by invoice-to-budget". The Where button's name is the part and path; it is described as "Show in the diff".
- **The diff is a `table`** named "add_row input, v3.0.2 compared with v3.1.0", two column headers (the versions). A changed cell starts with visually hidden text: "removed, breaking:", "added, safe:", "changed, not checked:". A blank cell reads "not in this version". A fold row is one cell spanning both columns, holding its button.
- **Headings:** h1 "Contracts", h2 the app id, h3 "Changes" and "Rules affected (2)". The dialog has its own h2.
- **The announcer** (polite) says the pin and unpin results (§7.1), a publish (§9) and, after Breaking only, "Showing 4 breaking changes in 2 actions."
- **Focus never moves on its own,** except as §6.3, §7.1 and §8 say. Choosing an app, a version or a tab keeps focus where it is.
- **No single-key shortcuts** (WCAG 2.1.4). Escape closes the dialog and nothing else.

## 11. Light and dark, and WCAG 2.1 AA

- **New pairs** to measure in both themes, and to add to `design/test/themes.test.ts` if they aren't there:
  - `status.warning` on `bg.surface`, and on `status.warning` at `opacity.26` over `bg.surface` (the `breaking` mark)
  - `text.primary` on `status.danger` at `opacity.14` and on `accent.default` at `opacity.12`, each over `bg.surface` (the diff's tinted lines)
  - `status.danger` and `accent.fg` marks on those tints
  - `text.secondary` on `bg.hover` (neutral lines)
  - `border.field` on `bg.surface` (the version dots, 3:1)
- **Already measured:** `text.muted` and `text.subtle` on `bg.surface`; `accent.fg` and `status.danger` on `bg.surface`; `text.on-accent` on `status.danger-fill` (the pin button) and on `text.primary` (the pinned button); `status.danger` on `bg.danger-subtle` (callouts).
- **The tints in light:** `status.danger` is `#A8321F` there, so the breaking tint is a pale red, not coral. If `text.primary` or the marks fall under 4.5:1 on either tint, raise the tint to the next opacity token and name it in the PR.
- **Colour never carries meaning alone:** each status has its glyph and words, each finding says "breaking" or "safe", breaking diff lines have the bar, and each rule's dot sits next to its state in words.
- **Targets:** tabs, the toggle, the part switch, fold rows, text buttons and the version radios (dot and label together) are at least 24×24. The change list's rule links keep their line height (19px) and pass by spacing, as Audit's tags do (`dashboard-audit.md` §11).
- **Motion:** under `prefers-reduced-motion`, the dots' scale, the 1.2 s outline (§5.5) and every `rise` are off. Final states always show.
- **axe** passes in both themes for the board's state, the 40-change case, each state in §9 and each pin state in §7.1.

## 12. Deviations from the artboard (the PR names these)

1. **App ids,** not display names ("budget", not "Budget"), as on every page.
2. **Not built:** "Contract policy" and "Notify app owner" (ADR-0023 §10).
3. **The published line** drops "by the Budget app on deploy"; "Published 18 min ago" links to the audit entry, which says who (ADR-0023 §10).
4. **The `breaking` status** with nothing paused: amber "!", its own words (§1). The board has none.
5. **The changes toolbar,** with counts and "Breaking only" (§5.1).
6. **The tabs** wrap, carry counts, mark events, and fold unchanged groups (§5.2).
7. **The part switch** for an action's input and output (§5.3). The board shows one schema per action.
8. **The change list** above the diff, with safe changes folded (§5.4).
9. **The diff's rows are aligned,** with blank cells; a removed line takes its finding's effect instead of always being coral; breaking lines get a bar; checker-ignored changes are neutral; long unchanged runs fold; below 780px it is one unified column (§6).
10. **Version dots** you can pick have a `border.field` ring; more than 6 versions fold into a select; "Show that" returns to the publish's pair (§3.2).
11. **Rule rows** add held counts, the fields each uses, the other states of ADR-0023 §8 and Unpin (§7).
12. **Pin** counts its rules when they differ or partly fail, and shows a callout under each rule it couldn't pin (§7.1).
13. **The manifest dialog** (§8).
14. **The sticky list** at `wide`, and a shortened list below it (§2).
15. The loading, empty, error, not-found, first-version, no-change and live states the board doesn't have (§9).

**Add to "Known issues in the canvas":** the Contracts board has one tab per action and no counts, filter or folding, so it can't show 40 changes; its diff columns aren't aligned; it has no `breaking`-without-pauses or first-version app, no part switch, no pin failure, and no empty, loading or error states. Its unpicked version dots fail 3:1. "by the Budget app on deploy" and "Notify app owner" need data the hub doesn't keep.

## 13. What the PR needs for my review and QA

- **Screenshots beside `contracts.png`,** in both themes at 1440×980, from the e2e hub (ADR-0023 §11):
  - the board's state: Budget, `add_row`, v3.0.2 → v3.1.0, both rules paused
  - Budget after "Pin rules to v3.0.2", with "✓ Pinned to v3.0.2 · undo"
  - a pin where one of three rules fails with `rule_incompatible`, with its callout
  - Budget compared with v2.9.0, showing "The publish compared v3.0.2…"
  - **the 40-change app:** the default view, Breaking only, a group with its safe changes open, and a long part with folded runs
  - a `breaking` app with nothing paused, a `passing` app with only safe changes, a `first` app, and an unchanged group
  - the manifest dialog
  - loading, no apps, apps failed, comparison failed, and `/contracts/old-crm`
  - a 63-character app id, a long version, and a schema past the inlining budget
- **At 760px:** the shortened list, and the unified diff.
- **A keyboard log:** Tab into the list → ↓ to Budget → Tab to the versions → → to v2.9.0 → Breaking only → the tabs → → to `sync_row` → a Where button → a fold row → Pin → undo, with focus and announcements noted at each step.
- **axe:** 0 violations on each screenshot.

# Dashboard: the Rules page (BORG-412)

The Rules artboard (`source/Rules.dc.html`, `artboards/dashboard/rules.png`) is the target for layout, spacing, type and colour. This spec settles what the board leaves open, and what [ADR-0026](../../docs/adr/0026-rules-page-drafts-preview-and-read-model.md) leaves to the Designer:

- what replaces the six things the board draws that v0.1 can't do (ADR-0026 §11)
- the words for each rule status, and the pinned and draft marks
- editing as a form, drafts, stale drafts and export
- the preview's event picker and its fallback to a sample
- the pause-reason panel and the pin picker
- the states the board doesn't draw, keyboard use, and the Overview and Rule lanes changes

Token names are `tokens.json` paths, used through `@koopla/design/tailwind.css`. Sizes that aren't tokens go in `dashboard/src/styles/theme.css`, each naming this spec or its artboard. Everything else follows the BORG-403 shell spec, the BORG-404 Overview and Apps spec and [`dashboard-events.md`](dashboard-events.md): the Retry style, the 300 ms loading delay, the focus ring, ids instead of display names, tabular numerals, the JSON box, Copy and "Copied", and the listbox.

**Contract:** ADR-0026 for drafts, the preview, revisions and the page's reads; ADR-0022 for pauses, pins and held events; ADR-0017 for how rules reach the hub. **The one rule the whole page follows:** only `koopla rules apply` changes what runs. Every edit is a draft, and the page says so wherever a person could think otherwise.

**Sample data below** reuses the board's rules. Apps show by id (`shop`, `invoicer`), never display names, as everywhere else in the dashboard.

---

## 1. Statuses and marks

### The four statuses

One function, `features/rules/status.ts`'s `ruleStatus` (ADR-0026 §6), gives the status. One more, `features/rules/wording.ts`, gives every string in this section, and the Rules page, Overview's Rules panel and Rule lanes all use both.

| Status     | Dot                     | List meta (mono 11.5px)       | Detail pill                                  | Pill text and border                             |
| ---------- | ----------------------- | ----------------------------- | -------------------------------------------- | ------------------------------------------------ |
| `active`   | `accent.fg`, filled     | "148/m", in `text.subtle`     | "Active · 148 runs/min"                      | `accent.fg`; `accent.fg` at `opacity.55`         |
| `retrying` | `text.muted`, filled    | "↻ retrying", in `text.muted` | "Retrying"                                   | `text.muted`; `border.tag`                       |
| `failing`  | `status.danger`         | "failing", in `status.danger` | "Failing"                                    | `status.danger`; `status.danger` at `opacity.66` |
| `paused`   | `text.disabled`, filled | "❚❚ paused", in `text.muted`  | "Paused" (by hand) or "Paused by a contract" | `text.muted`; `border.tag`                       |

- **The runs per minute** use `features/apps/format.ts`'s `perMinute`: "148/m", "0.4/m". While traffic loads, the meta is "–".
- **An active rule that has never run** (`lastCall` is `null`): the meta reads "no runs", and the pill "Active · no runs yet".
- **An active rule with 0 runs a minute that ran before:** the meta reads "0/m", and the pill "Active · last ran 3 h ago", with the full time in `title`.
- **"↻ retrying"** in the list replaces the board's rpm for a retrying rule, so the list says why its dot is grey. The THEN card says what's being retried (§4.4).
- **Glyphs are `aria-hidden`.** The row's accessible name says the status in words (§12).

### Marks: pinned and draft

`pinned` and `draft` are not statuses: a pinned rule runs, and a draft runs nothing. They are tags beside the status.

| Mark        | Tag text              | Style                                                                                                 |
| ----------- | --------------------- | ----------------------------------------------------------------------------------------------------- |
| Pinned      | "pinned"              | the Audit log's tag: mono 11px, padding `2 7`, radius `5`, 1px `border.tag`, `text.muted`             |
| Draft       | "draft"               | the same tag                                                                                          |
| Stale draft | "draft · out of date" | the same tag in `status.warning`, with a `status.warning` at `opacity.55` border                      |
| New rule    | "new · draft"         | the draft tag. The row's dot is hollow (`mark-hollow`), because the rule doesn't exist on the hub yet |

- **In the list,** tags sit after the rule id on its line, and the id truncates first.
- **In the detail,** tags sit after the status pill. The pinned tag reads "pinned to invoicer v3.0.2" there.

## 2. Layout and header

Top to bottom, as on the board: the header, then two columns, the list (`340px`) and the detail (`minmax(0, 1fr)`), with a gap of `14`.

- **Both columns run to the bottom of the viewport,** leaving `main`'s 32px bottom padding, and scroll on their own, as on Events. They are never shorter than 480px. Below that, the page scrolls.
- **In the list,** the toolbar and the footer stay put, and the rows scroll. **In the detail,** the header, the panels above the tabs, and the tab bar stay put, and the tab's content scrolls. In edit mode the edit bar (§6.3) stays put at the bottom.
- **Below the `wide` breakpoint,** the columns stack, as the board's `.cols` does: the list is `50vh` tall and the detail follows it. The WHEN / MAP / THEN strip stacks too: three cards, with the wires hidden.
- **The URL** is `/rules?rule=&filter=&tab=&q=&version=`, as ADR-0026 §10 lists, plus `version=draft` (§4.2) and `new=1` (§6.5). Defaults are left out. Selecting a rule, a tab or a filter writes the URL with `replace`.

### Header

- **h1** "Rules", as on the board.
- **Stats line** (13px `text.muted`, gaps of 14, numbers in `text.primary`):
  - "**212** rules from git". One rule: "**1** rule from git".
  - the set's `commit` in mono, "main@4f2a91c", with "Deployed {time ago} by `koopla rules apply`" in `title`. With no `commit` (applied outside git, ADR-0017 §3), it's left out. A `-dirty` commit shows as sent.
  - "**3** paused", when above 0
  - "**1** failing", with the number in `status.danger`, when above 0
  - "**1** retrying", when above 0
  - "**2** drafts", when above 0. "**1** stale" follows in `status.warning` when any draft is out of date.
  - Parts at 0 are left out, so a healthy hub reads "212 rules from git · main@4f2a91c".
- **"Sync from git" becomes "Deploy from git"** (§2.1). Same place, size and style as the board's button, with a git-commit icon in place of the refresh arrows, so nothing promises a sync the hub can't do.
- **"+ New rule"** as on the board (§6.5).

### 2.1 "Deploy from git"

The hub can't reach the repository (ADR-0026 §11), so the button doesn't sync. It opens a panel that says how rules get to the hub, and which drafts haven't got there.

- **The button** has `aria-expanded` and `aria-controls`. When drafts exist, a count follows its label, in the nav's count style (mono 12px, `text.subtle`): "Deploy from git 2". Its accessible name is "Deploy from git, 2 drafts not in git yet".
- **The panel** is a non-modal popover anchored under the button's right edge: width 400px, `bg.raised`, 1px `border.control`, radius `12`, padding `16`, the ⌘K palette's shadow. Escape or a click outside closes it, and focus goes back to the button.
- **Its content:**
  1. An h2 "Rules run from git", 14px semibold.
  2. "The hub can't read your repository. A change runs once you commit it and apply it:" in 13px `text.muted`.
  3. The command box: `npx koopla rules apply`, mono 12.5px on `bg.canvas`, 1px `border.row`, radius `10`, padding `10 12`, with Copy, named "Copy command".
  4. "Last deployed 2 h ago from main@4f2a91c." in 12.5px `text.subtle`. With no apply yet: "Nothing deployed yet."
  5. **When drafts exist:** an h3 "Not in git yet", 13px, then one row per draft, newest saved first: the rule id in mono 13px, its tag (§1), and "saved 10 min ago" in `text.subtle`. Each row is a link to `/rules?rule={id}&version=draft&tab=yaml`, which closes the panel. After 8 rows, "and 4 more" opens the list with the Drafts filter (§3.1).
  6. **When there are none:** "No drafts. Edits you save here wait as drafts until they're in git." in 12.5px `text.subtle`.

## 3. The list

### 3.1 Toolbar

The board has only the chips. A hub has up to 1,000 rules, so a search box comes first.

- **Search** sets `q`: a search input, 32px tall, the Events toolbar's style, full width with padding `12 12 0`. The placeholder is "Filter by rule, app, event or action". The label is visually hidden: "Filter rules". It matches any part of the rule id, `on` or `call`, without case, 150 ms after typing stops (the list is in memory). `maxlength` 100. Escape clears it.
- **Chips,** as on the board, single choice, each a button with `aria-pressed`: All, Active, Paused, Failing. Failing shows `failing` and `retrying`, as on the board. **Drafts** joins them only while any draft exists, and shows rules with a draft and new-rule drafts.
- The filter goes in the URL as `filter`, and `all` is left out.

### 3.2 Rows

As on the board: the dot, the rule id (mono 13px), the flow "`on` → `call`" (12px `text.subtle`, one line, ellipsis), and the meta on the right.

- **Height:** fixed at 61px (`--height-rule-row`, the board's row pitch), because the list is virtualised (ADR-0026 §6).
- **Order:** new-rule drafts first, newest saved first, so a rule just started is easy to find. Then every rule busiest first, by `callsPerMinute`, then by id.
- **States:** hover is `bg.hover`. Selected is `bg.hover` with a 2px `accent.fg` left edge, as on the board.
- **Long ids** and flows: one line with an ellipsis, and the full text in `title`.
- **A rule that changes status** updates in place and isn't announced. It keeps its place until the order next changes (a filter, a search or a traffic refresh), and a selected row never leaves the list while selected.

### 3.3 Footer

The board's "Showing the busiest 8 of 212" can't stay: the list hides nothing (ADR-0026 §11).

- "212 rules · busiest first", 12px `text.subtle`, as on the board.
- With a filter or search: "3 of 212 rules".
- After every filter or search change, a visually hidden `role="status"` reads the same text. It never speaks for live updates.

## 4. The detail

Top to bottom:

1. the header (§4.1)
2. the pause panel, only while paused (§10)
3. the draft bar, only while the rule has a draft (§4.2)
4. the WHEN / MAP / THEN strip (§4.4)
5. the tabs: Mapping, YAML, Test run, History, as on the board
6. in edit mode, the edit bar (§6.3)

The detail is a `region` named by its h2. Selecting a rule never moves focus to it.

### 4.1 Header

As on the board: the h2 rule id (mono 18px, `overflow-wrap: anywhere`), the pill (§1), the tags, and the sub line.

**The sub line** (12.5px `text.subtle`):

- "Defined in `rules/invoice-on-order.yaml` · deployed 2 h ago from main@4f2a91c"
- **The source path** is mono `text.muted`, as on the board, followed by a 24px icon button that copies it, named "Copy file path". It shows "Copied" for 1.4 s, as Copy does on Events.
- **"deployed 2 h ago from main@4f2a91c"** comes from the rule's newest revision (ADR-0026 §6), not the set's. The time has the full date in `title`. With no `commit`: "deployed 2 h ago". While revisions load, that part is left out rather than shown as a skeleton.
- **A new-rule draft:** "Not in git yet · will be `rules/{id}.yaml`", from the draft's `source`.

**Actions,** right-aligned as on the board:

- **"❚❚ Pause rule"** / **"▶ Resume rule"**: the board's secondary button. Its glyph is `aria-hidden`. Hidden for a new-rule draft.
- **"Open in git →" becomes "✎ Edit rule"**, in the same place and the same text-button style (34px, padding `0 12`, 13px `text.muted`, `text.primary` on hover). It reads "✎ Edit draft" when the rule has a draft. In edit mode it is hidden. The link into the repository is left out until an apply sends a repository URL (ADR-0026 §11), and the copyable path stands in for it.

### 4.2 The draft bar

Shown when the selected rule has a draft and the page isn't in edit mode. It sits between the header (or the pause panel) and the strip, with margin `16 20 0`, padding `12 14`, radius `12`, 1px `border.control`, `bg.raised`.

**Left:** one line of 13px text. **Right:** the buttons, 30px tall, wrapping below the text when narrow.

| Draft                                  | Text                                                                                                               | Buttons                                              |
| -------------------------------------- | ------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------- |
| Saved, current                         | "**Draft** saved 10 min ago. It runs nothing until it's in git."                                                   | the version switch · Export · Discard draft          |
| Stale: the rule changed in git         | "**Draft out of date.** invoice-on-order changed in git after you saved it: deployed 5 min ago from main@9c1e0aa." | the version switch · Keep my version · Discard draft |
| Stale: the rule was removed in git     | "**Draft out of date.** invoice-on-order was removed in git after you saved it."                                   | Save as a new rule · Discard draft                   |
| Stale: a new rule whose id git now has | "**Draft out of date.** A rule called invoice-on-order arrived from git after you saved this one."                 | the version switch · Rename… · Discard draft         |
| A new rule, current                    | "**Draft** saved 10 min ago. It runs nothing until it's in git." (the same)                                        | Export · Discard draft                               |

- **Out-of-date bars** use `status.warning` for the bold words and a `status.warning` at `opacity.55` border. Nothing is red: the draft is safe, it's just behind.
- **The version switch** is a two-button segmented control, the Events range style, with `aria-pressed`: "Deployed" and "Draft". It sets `version=draft` in the URL. The strip and every tab then show that version. It starts on **Deployed**, because the page is about what runs. A link from the Deploy panel or a save lands on Draft.
- **Export** shows the draft's YAML tab (§7).
- **Keep my version** saves the draft again with the active digest as its new `base` (ADR-0026 §2), and the bar turns back to current. It's the same as §6.4's "Keep my version".
- **Save as a new rule** saves it again with `base` `null`, so `koopla rules apply` will add it back.
- **Rename…** opens edit mode with the rule id field focused (§6.5).
- **Discard draft** turns the bar into a confirmation, the Settings `ConfirmRow` pattern: "Discard this draft? It can't be brought back." with **Discard** (danger) and **Cancel**, focus on Cancel. Discard sends `DELETE`. A `404 draft_not_found` is treated as done.

**While the Draft version shows,** what differs from the deployed rule is marked:

- **A changed or added map row** gets a 2px `accent.fg` left edge and a tag after its target field: "changed" or "added".
- **Removed rows** are listed under the table: "Removed: lines, notes", in 12.5px `text.subtle`.
- **A changed WHEN, THEN or retry** gets the "changed" tag at the top right of its card.

**When an apply lands the draft** (it disappears, and the active digest equals the draft's), the bar turns, once, into "✓ **Your draft is deployed** from main@9c1e0aa." with a × to close it. It's announced politely. The version switch goes back to Deployed.

### 4.3 What a stale draft compares with

"Out of date" never asks the person to merge. The bar's "Deployed" side shows what git has now, the "Draft" side their version, and the row marks compare the draft with what's deployed now. They choose to keep theirs or discard it.

### 4.4 The WHEN / MAP / THEN strip

As on the board, with padding `20`, the dashed WHEN card, the MAP card, the THEN card and the two wires.

| Card | Line 1 (mono 13.5px)      | Line 2 (12px `text.muted`)                                                                     |
| ---- | ------------------------- | ---------------------------------------------------------------------------------------------- |
| WHEN | `shop.order.paid`         | "from shop"                                                                                    |
| MAP  | "4 fields" (sans)         | "retry 5×, backoff". With `attempts: 1`: "no retries". "1 field", "no fields" for an empty map |
| THEN | `invoicer.create_invoice` | "on invoicer"                                                                                  |

**Line 2 changes with the rule's state.** The note goes on the side it's about:

| State                                  | Card        | Note                                                                                                    | Card border                     |
| -------------------------------------- | ----------- | ------------------------------------------------------------------------------------------------------- | ------------------------------- |
| Paused by a contract on the `call` app | THEN        | "invoicer v3.1.0 breaks it", in `status.danger`                                                         | `status.danger` at `opacity.88` |
| Paused by a contract on the `on` app   | WHEN        | "shop v2.0.0 breaks it", in `status.danger`                                                             | the same, still dashed          |
| Failing                                | THEN        | "last call: {why}", from Events' failure words (`dashboard-events.md` §1), in `status.danger`           | the same                        |
| Retrying, the app offline              | THEN        | "invoicer is offline · retrying"                                                                        | `border.tag`                    |
| Retrying, the app online               | THEN        | "retrying the last call"                                                                                | `border.tag`                    |
| Pinned (and running)                   | either side | "on invoicer · pinned to v3.0.2"                                                                        | `border.tag`                    |
| The app or event doesn't exist         | that side   | "no app shop" in `status.danger`. A missing event is named on Mapping, and in edit mode on the card too | `status.danger` at `opacity.88` |

**The wires,** as on the board: `accent.fg`, marching, while the rule runs; `status.danger`, still, when failing; `border.hover`, still, while paused or for a draft. Under reduced motion they never march.

## 5. The Mapping tab

As on the board: TARGET FIELD, FROM EVENT, SAMPLE and TYPE, the row grid, and the note at the bottom. The rows follow the map's order as written (ADR-0026 §6, "Key order").

### 5.1 The columns

- **TARGET FIELD:** the input field, mono, `text.primary`.
- **FROM EVENT:** "← {expression}" in `accent.fg`, as on the board. The arrow is `aria-hidden`. A long expression is one line with an ellipsis, and the full text in `title`. A literal shows as written: `"support_ticket"`.
- **SAMPLE:** from the preview's `run.input` (ADR-0026 §4), mono `text.muted`, one line with an ellipsis, the full JSON in `title` (cut at 2,000 characters):
  - strings as JSON, with quotes: `"ana@example.com"`
  - numbers, booleans and `null` as JSON: `129.9`, `true`, `null`
  - arrays: "3 items", "1 item", "no items"
  - objects: "{ 4 fields }"
  - a field in `run.missing`: "nothing", in `text.subtle`
  - no `run` at all (the event or app is missing, or the sample is too large): "–"
- **TYPE:** the JSON type of the sample's value, with a mark:

| The field                                                                            | TYPE                                                                                     | Colour          |
| ------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------- | --------------- |
| gave a value and has no problem                                                      | "✓ string"                                                                               | `accent.fg`     |
| gave a value and has a problem (`type_mismatch`, an input check at `/input/{field}`) | "✕ string"                                                                               | `status.danger` |
| gave nothing, no problem (an optional field)                                         | "– none"                                                                                 | `text.subtle`   |
| failed, or has a problem and no value                                                | "✕ error"                                                                                | `status.danger` |
| is in `check.unchecked`                                                              | "? unchecked", with "Not checked: the expression reads input it doesn't name" in `title` | `text.muted`    |

- **Problems** at a row's field (`/map/{field}` from `check` or `run`, or `/input/{field}…`) show under the row, in its full width, as 12px `status.danger` lines: "✕ {message}", with the code in mono `text.subtle` after it. For example: "✕ The event has no field customer.emial · source_not_found". The row's grid gets `aria-describedby` to them.
- **Problems not at a field** (`/map` for `field_required`, `/on`, `/call`, `/retry`) show above the table in the same style, and `/on` and `/call` also mark their card (§4.4).
- **A problem at `/input` itself** (the input check's required fields, reported at the parent as ADR-0004 does) shows above the table only while no `/map…` problem exists. A failed or missing row leaves its field out of the input, so the input check then only repeats what the row already says. The page never reads a problem's message to find its field. Test run still lists it under step 4, and the edit bar counts only what Mapping shows.
- **The note,** as on the board, becomes: "Expressions are JSONata over the event's payload. Values come from the event above. Every field is checked against both apps' contracts when the rule is deployed." The JSONata link goes to `https://docs.jsonata.org/`.

### 5.2 The event picker

The values come from one event, so the tab says which one. A line sits above the column header, with padding `0 12 12`, 12.5px `text.subtle`:

| Against                                   | The line reads                                                                                                     |
| ----------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| The newest valid event (the default)      | "Values from the newest **shop.order.paid**, received 10:02:11 · **Change**"                                       |
| An event the person picked                | "Values from **shop.order.paid** received 10:02:11 · evt_01M9…HSN1 · **Change**"                                   |
| A picked event that broke shop's contract | the same, then "· breaks shop's contract, so a real one isn't routed" in `status.danger`                           |
| No event in the last 7 days: a sample     | "No shop.order.paid in the last 7 days, so values come from a sample built from shop v2.4.1's schema · **Change**" |
| A sample the person picked                | "Values from a sample built from shop v2.4.1's schema: {sample} · **Change**"                                      |

- **Times** are local 24-hour, with "Dec 5, " before them for an earlier day, as on Events.
- **"Change"** is a text button (`text.secondary`, dotted underline) with `aria-haspopup="listbox"` and `aria-expanded`. It opens a listbox popover, 360px wide, in the Deploy panel's style:
  - **"Recent events"**: the newest 10 from `GET /api/v1/events?on=…&limit=10`, one option each: "10:02:11 · evt_01M9…HSN1", with "breaks contract" in `status.danger` for an invalid one. Invalid events can be picked: they show what the rule would do if the app sent one.
  - **"A sample from the schema"**: three options, from ADR-0010 §5's samples:
    - `one`: "Every field, one item per list"
    - `two`: "Every field, two items per list"
    - `least`: "Required fields only"
  - The chosen option has `aria-selected` and a ✓. ↑ / ↓ move, Enter picks, Escape closes, and focus goes back to "Change".
  - While the events load: "Loading events…". If they fail: "Couldn't load recent events." with Retry, and the samples still work.
- **The choice is the page's,** not the URL's, and stays while the rule stays selected. The Mapping and Test run tabs share it. Changing `on` in the form resets it to the default.
- **When the chosen event is gone** (`404 event_not_found`, past the 7 days), the preview falls back to the newest valid event, or a sample, and the line adds "· the event you picked is gone" for that one render.
- **`422 sample_too_large`:** "shop.order.paid's schema is too large to sample. Pick a recorded event." in `status.danger`. SAMPLE shows "–", and Change offers only events.

### 5.3 While the preview loads

- **The first load** for a rule: nothing for 300 ms, then SAMPLE and TYPE show 60px skeleton bars (`bg.control`, radius `4`). TARGET FIELD and FROM EVENT come from the rule right away.
- **Later loads** (an edit, a new event, a pin): the values on screen stay, in `text.subtle`, until the answer arrives, with no skeleton and no spinner. If it takes over 300 ms, "Checking…" shows at the right of the event line.
- **Error** (network or 5xx): "Couldn't run the preview." with the problem's `title` and Retry, above the table. SAMPLE and TYPE show "–".

## 6. Editing

Editing is a form, not a YAML editor (ADR-0026 §3). It keeps the board's layout: in edit mode the strip's cards and the Mapping rows become fields in place, so editing looks like the rule it changes. SAMPLE and TYPE update as the person types, which is the issue's "done when".

### 6.1 Entering edit mode

- **"✎ Edit rule"** starts from the deployed rule, with `base` its digest. **"✎ Edit draft"** starts from the draft, with the draft's `base`.
- **The page switches** to the Mapping tab, sets the version switch to Draft (hidden while editing), and moves focus to the first expression field.
- **Pause and Resume stay** usable while editing: they act on the deployed rule, not on the edit.

### 6.2 The form

**In the strip:**

- **WHEN** becomes a combobox (ARIA 1.2, list autocomplete) labelled "When this event happens", mono 13.5px, 32px tall, 1px `border.field`, radius `8`, `bg.canvas`. It lists every event in the apps' current manifests, grouped by app, as `shop.order.paid`. A value not in the list is allowed, for an app that isn't paired yet, and the check says so (§4.4).
- **THEN** becomes the same combobox, labelled "Then call this action", listing every action.
- **MAP** gains "Attempts", a number input 56px wide, from 1 to 10, with the placeholder "5". Empty means the rule leaves `attempts` out, so the default applies and the draft doesn't differ for nothing. "exponential backoff" follows as text: it's the only value.
- **A new rule** has a fourth field above the strip: "Rule id", mono, with the hint "Lowercase letters, digits and dashes, like invoice-on-order", and "File" below it, prefilled `rules/{id}.yaml` and following the id until edited.

**In the Mapping table:**

- **TARGET FIELD** becomes a combobox labelled "Target field, row 2", listing the action's input fields from the `call` app's manifest, with "required" in `text.subtle` beside the required ones. A name not in the list is allowed, and the check says `field_not_found`.
- **FROM EVENT** becomes a text input labelled "Expression for billTo", mono 12.5px, with the "←" outside it, `spellcheck="false"`, `autocapitalize="off"` and `autocomplete="off"`. A long expression scrolls inside the input. Its full text stays in the input: nothing is cut.
- **SAMPLE and TYPE** stay read-only and update from the preview, 300 ms after typing stops (ADR-0026 §4).
- **Each row** ends with a 24px "×" button named "Remove field billTo".
- **"+ Add field"** is a text button under the rows. It adds an empty row and focuses its target field. With an action chosen, a new rule starts with one row per required input field, each with an empty expression.
- **Empty rows** (no target field and no expression) are dropped on save. A row with only one of the two shows "Add a target field" or "Add an expression" under it on save, and isn't sent.
- **Two rows with the same target field:** the second shows "billTo is already mapped above", and Save is disabled until it's fixed. A map can't hold a key twice.
- **The note** gains: "A text value needs quotes: `"EUR"`."

### 6.3 The edit bar

At the bottom of the detail, sticky, with padding `12 20`, a `border.row` top edge and `bg.surface`:

- **Left:** 12.5px `text.muted`. "Not saved", "1 problem" or "3 problems" in `status.danger` (each a link to the first problem's field), or "Saving…".
- **Right:** **Cancel** (secondary) and **Save draft** (the board's accent button, 34px). Save draft is disabled only while saving, or with nothing changed, or with a duplicate target field. It's allowed with problems: a draft can fail the check (ADR-0026 §2), and the bar says what `koopla rules apply` will refuse.
- **Below the buttons,** one line in 12px `text.subtle`: "Saving keeps a draft on this hub. It runs nothing until it's in git."
- **⌘S / Ctrl+S** saves while a field in the form has focus. It's a modifier shortcut, so WCAG 2.1.4 doesn't apply.

### 6.4 Saving

| Answer                | What the page does                                                                                                                                                                                                                                                                                                    |
| --------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `200`                 | Leaves edit mode and shows the Draft version with the draft bar. Announces "Draft saved" politely, and focus goes to the draft bar's text (`tabindex="-1"`). A new rule's URL becomes `?rule={id}&version=draft`                                                                                                      |
| `422 rules_invalid`   | Stays in edit mode. Each problem goes on its field by `at` (`/rule/map/billTo` → that row's expression), with `aria-invalid`. The edit bar counts them, and focus goes to the first. `draft_unchanged`: "This is the same as the deployed rule, so there's nothing to save." with **Discard changes** in the edit bar |
| `409 draft_stale`     | Stays in edit mode. The edit bar shows the conflict (below)                                                                                                                                                                                                                                                           |
| `409 too_many_drafts` | "This hub already holds 1,000 drafts. Discard some, then save." in the edit bar, with a link that opens the Drafts filter in a new history entry. The edit stays                                                                                                                                                      |
| Network or 5xx        | "Couldn't save the draft." with the problem's `title` and Try again. The edit stays                                                                                                                                                                                                                                   |

**The `draft_stale` conflict** replaces the edit bar's left side, in `status.warning`:

- "**invoice-on-order changed in git** while you were editing: deployed 1 min ago from main@9c1e0aa. Your edit is still here."
- Removed: "**invoice-on-order was removed in git** while you were editing. Your edit is still here."
- Buttons: **Keep my version** (saves again with the new `base`, or `null` when removed), **Show what's deployed** (a toggle with `aria-pressed`: the strip and table show the deployed rule, read-only, until it is pressed again), and **Discard my edit**. Focus goes to Keep my version.

### 6.5 New rule

- **"+ New rule"** selects an unsaved new rule: a list row at the top, "new rule" in `text.subtle` with a hollow dot and the "new · draft" tag, and the detail in edit mode with an empty form. The URL is `/rules?new=1`. Focus goes to "Rule id".
- **The h2** reads "New rule" until an id is typed, then the id.
- **Until WHEN and THEN are set,** the Mapping table shows "Pick an event and an action to map their fields." in 13px `text.subtle`, and the preview doesn't run.
- **Rule id problems** show under the field: the schema's pattern ("Use lowercase letters, digits and dashes, starting with a letter"), and "invoice-on-order already exists. Edit it instead, or pick another id." with an "Edit it" link, checked in the browser against the active set and drafts before saving.
- **Renaming a saved new-rule draft** saves the new id, then discards the old one. If the discard fails, both stay and the old one shows in the list.
- **Cancel** removes the unsaved row and selects nothing.

### 6.6 Leaving with unsaved edits

Selecting another rule, changing the filter or search so the rule would leave, pressing + New rule, using the nav, or Cancel with changes, opens a modal `alertdialog`:

- Title: "Discard your changes to invoice-on-order?" Body: "They aren't saved as a draft yet."
- **Keep editing** (focused, the default) and **Discard changes** (danger).
- Escape is Keep editing. Focus is trapped in the dialog and returns to where it was.
- Closing or reloading the tab uses the browser's `beforeunload` prompt, which can't be worded.
- With nothing changed since the last save, nothing asks.

### 6.7 What happens outside, while editing

- **An apply lands, and the rule changed:** nothing interrupts. The Save answers `409 draft_stale` (§6.4).
- **The rule is removed or paused** by someone else: the header and pause panel update. The form keeps the person's edit.
- **The apps change:** the comboboxes' lists update. The preview reruns, because its key holds the versions (ADR-0026 §4).

## 7. The YAML tab and export

### 7.1 The YAML box

As on the board: line numbers in `text.disabled`, keys in `text.primary`, `:` in `text.subtle`, values in `accent.fg`, mono 13px, line height 1.8, on `bg.canvas` with 1px `border.row` and radius `12`.

- **It's rendered** from the definition with `yaml`'s `stringify` (ADR-0026 §3), in the definition's key order. A string that needs quoting shows its quotes (`type: '"support_ticket"'`), so what's shown is exactly what Copy gives.
- **Long lines** scroll sideways inside the box, which has `tabindex="0"` and the name "invoice-on-order.yaml, YAML". Line numbers are `aria-hidden`.
- **While `yaml` loads** (it's imported only here): the box shows 10 skeleton lines after 300 ms. If the import fails: "Couldn't load the YAML view." with Retry.
- **In edit mode,** the tab shows the form's YAML, read-only, with "Edit in the Mapping tab. The YAML follows the form." above the box.

### 7.2 Above the box

A line with the file path on the left (mono 12px `text.subtle`) and **Copy YAML** and **Download** on the right, as 30px secondary buttons, for both versions:

- **Copy YAML** copies the text and shows "Copied", announced politely.
- **Download** saves the text as the source's file name (`invoice-on-order.yaml`), as `application/yaml`. A `.json` source still downloads YAML, named `.yaml`, and the export steps say so.

**Under the Deployed version:** "As the hub holds it. Comments in your file aren't sent to the hub, so they aren't here." in 12.5px `text.subtle`.

### 7.3 Export steps (the Draft version)

Above the path line, an ordered list in 13px `text.muted`, numbers in mono `text.subtle`:

1. "Copy or download this draft."
2. "Replace `rules/invoice-on-order.yaml` in your repository with it." A new rule: "Save it as `rules/invoice-on-order.yaml` in your repository."
3. "Commit, then run `npx koopla rules apply`. The apply deploys it and clears this draft." The command has its own Copy, named "Copy command".

Then, for an edit: "Comments in the file in git aren't in this copy. Add back any you want to keep." in `status.warning`.

**Since BORG-484** these steps offer `npx koopla rules pull` first, and the warning reads "Copying or downloading replaces the file, so its comments are lost. `rules pull` keeps them.": [`cli-rules-pull.md` §11](cli-rules-pull.md#11-the-dashboards-export-steps) replaces this section's copy.

## 8. The Test run tab

As on the board: two columns, with the event on the left and the result on the right. The preview has already run (ADR-0026 §4), so the tab shows its result at once. There is no "▶ Run test" button and no running state.

**Left:** "Event · shop.order.paid", or "Sample · shop.order.paid", in 12px `text.subtle`, over `against.payload` in the Events JSON box with Copy ("Copy event payload"). The event picker line (§5.2) sits above both columns, with the same Change.

**Right:** "Preview · nothing is sent to invoicer" in 12px `text.subtle`, over a box (1px `border.default`, radius `12`, padding `14 16`, min height 180px) of steps, then the input:

| Step            | ✓ (`accent.fg`)                                                                                                           | ✕ (`status.danger`)                                                                          |
| --------------- | ------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| 1. The check    | "Passes the check `koopla rules apply` runs"                                                                              | "`koopla rules apply` would refuse it: 2 problems", then each as `/map/billTo: message`      |
| 2. The event    | "Event matched shop.order.paid", or "Sample built from shop v2.4.1"                                                       | "This event breaks shop's contract v2.4.1. A real one isn't routed."                         |
| 3. The map      | "Mapping produced 4 fields". With missing ones: "… · 1 gave nothing: notes"                                               | "Mapping failed on 1 of 4 fields: billTo", then each `mapping_error` message                 |
| 4. The input    | "Input matches create_invoice's schema in invoicer v1.2.0". Pinned: "… in pinned v3.0.2"                                  | "Input doesn't match create_invoice's schema: {message}", one line per problem at `/input/…` |
| 5. Nothing sent | always, with "○" in `text.subtle`: "Nothing was sent to invoicer. Spec 0.1 has no dry run, so a test never calls an app." | —                                                                                            |

- **Steps after a failure** still run where they can, because the preview keeps partial results. A step that couldn't run shows "–" in `text.subtle` and why: "– No input to check: the map failed."
- **A missing app or event** ends at step 1, and steps 2 to 4 read "–".
- **Then "Input"** as a JSON box with Copy ("Copy input"), from `run.input`. With no `run`: "No input: the rule couldn't run on this event."
- **Steps** use the board's `rise`, only when the rule or the event changes, not on every edit's refetch.

## 9. The History tab

Commit messages and authors live only in git (ADR-0026 §11). The tab shows what the hub knows, in two lists, each with an h3 (13px semibold, `text.muted`, margin-bottom `4`).

### Deploys

From `GET /api/v1/rules/revisions?rule=…`, newest first, in the board's row style (padding `12 0`, `border.divider` between).

- **The avatar circle** holds a 14px git-commit icon in `text.muted`, `aria-hidden`, in place of initials.
- **Title** (13.5px): "Changed", "Added" or "Removed". A rule removed and added again reads "Added again".
- **Meta** (12px `text.subtle`): "the operator · 2 h ago · revision 14". The time has the full date in `title`. The operator wording follows ADR-0017 until members exist (BORG-427).
- **Right:** the commit in mono 12px `accent.fg`, as on the board: "main@4f2a91c". With none: "–" in `text.subtle`. A `-dirty` commit shows as sent, and its `title` says "Applied with uncommitted changes".
- **The first row** adds a "deployed" tag, as on the board's meta. A row after a rollback reads as its revision says.
- **20 rows,** then "Show older deploys" loads the next 20 (`limit`, ADR-0026 §6). A new-rule draft shows "Not deployed yet."

### Recent runs

The rule's newest 10 runs, from the event feed for `{ rule }` (ADR-0015), kept current by `activity`:

- **Each row** is a link to `/events?event={id}&rule={rule}`: the time (mono 12px `text.subtle`), the event id cut to "evt_01M9…HSN1", and the delivery's pill from `dashboard-events.md` §1's Overview lines ("✓ 38 ms", "↻ retrying 2/5", "❚❚ paused", "✕ timeout"). The accessible name reads as Events' Overview lines do.
- **"See all runs in Events →"** links to `/events?rule={rule}`.
- **None:** "No runs in the last 7 days." in 13px `text.subtle`.
- **Loading and error:** 4 skeleton lines after 300 ms; "Couldn't load runs." with Retry.

**Then,** in 12.5px `text.subtle`: "Pauses, resumes and pins are in the **Audit log →**", linking to `/audit?kind=rule&q={rule}`.

## 10. Pause, resume and pin

### 10.1 The pause panel

Shown while the rule is paused, between the header and the draft bar, with margin `16 20 0`, padding `14 16`, radius `12`. One block per pause in `RuleState.pauses` (ADR-0022 §9), contract pauses first.

**A contract pause:** `bg.danger-subtle`, 1px `status.danger` at `opacity.40`.

- **Title** (14px semibold, `text.primary`): "Paused automatically".
- **Sentence** (13px `text.secondary`): "**invoicer v3.1.0** breaks this rule, so the hub paused it on Dec 6 at 19:02. It last worked with **v3.0.2**."
- **What broke:** "What broke" (12px `text.subtle`), then one line per finding, in the Audit log's `breaking` line style: the `path` in mono `status.danger`, then the `reason` in `text.secondary`. After 5, "and 3 more" opens the rest in place, as a disclosure with `aria-expanded`.
- **How it ends** (12.5px `text.muted`): "It resumes on its own when invoicer restores what it uses, or when a fix in git is applied."
- **Buttons:** **Pin to v3.0.2…** (the accent button, 30px, opening the pin picker with `good` chosen, §10.3) and **Resume rule** (secondary).

**A manual pause:** `bg.raised`, 1px `border.control`.

- "**Paused by the operator** on Dec 6 at 19:02." (13px)
- The header's Resume rule is its action. The panel repeats nothing.

**Both kinds show the held line,** once, at the end of the panel: "**12** events are waiting. Each is dropped 72 hours after it arrived. Resume sends them." With none: "No events are waiting." In `text.muted`, with the number in `text.primary`, and "events are waiting" linking to `/events?rule={rule}&status=paused`.

**Times** follow Events: "at 19:02" today, "on Dec 6 at 19:02" before, the full date and time in `title`.

### 10.2 Pause and resume

- **Pause rule** pauses at once, with no confirmation: it's undone by Resume, and the held line says what waits. The button shows "Pausing…" while in flight, `aria-disabled`.
- **Resume rule** resumes at once, then the panel goes away and "Resumed. 12 waiting events are being sent." is announced politely.
- **`404 rule_not_found`:** "This rule is no longer on the hub." under the header. The list refreshes, and the detail turns into §11's "removed" state.
- **`422 rule_incompatible`:** the panel stays and adds, in `status.danger`: "It still breaks against invoicer v3.1.0. The rows marked in Mapping need fixing, or pin it." The problems go on the Mapping rows by `at`, as the preview's do, and "Mapping" is a link that opens the tab. Focus moves to that message.
- **Other errors:** "Couldn't pause the rule." or "Couldn't resume the rule." with the problem's `title`, under the buttons.

### 10.3 The pin picker

A disclosure under the panel's buttons (not a popover, so it can hold an error and a problem list), padding `12 0 0`, a `border.row` top edge:

- **The app,** when both of the rule's apps have earlier versions: a segmented control, "Pin invoicer" / "Pin shop", defaulting to the app that broke it. Otherwise "Pin invoicer to" as text.
- **Versions** as a radio group, legend "Version", highest version first, as the hub lists them, without the current one (ADR-0026 §7): "v3.0.2 · published Dec 1 · last worked with this rule" for `good`, then "v3.0.1 · published Nov 20". The `good` version is chosen by default. After 6, the group scrolls inside a 220px box.
- **The note** (12.5px `text.muted`): "The rule runs against v3.0.2 while invoicer stays on v3.1.0. Unpin it once the rule works with the current version."
- **Buttons:** **Pin to v3.0.2** (accent, its label follows the choice) and **Cancel**.
- **Loading:** "Loading invoicer's versions…". **None stored:** "invoicer has no earlier version on this hub to pin to." and the Pin button is hidden.
- **Errors:** `422 pin_current`: "v3.1.0 is invoicer's current version, so there's nothing to pin." `pin_app_unused`: "This rule doesn't use invoicer." **Check problems:** "It doesn't work with v3.0.1 either:" with each problem as `path: message` lines in `status.danger`. Focus goes to the message.
- **On success** the picker closes, the rule resumes on its own if the pin makes it pass (ADR-0022 §8), and "Pinned to invoicer v3.0.2" is announced.

### 10.4 A pinned rule

The detail shows the "pinned to invoicer v3.0.2" tag (§1), and, while it's not paused, a pinned panel in the manual pause style:

- "**Pinned to invoicer v3.0.2** since Dec 6 at 19:05. invoicer is on v3.1.0."
- **Unpin** (secondary, 30px). It asks first, in a `ConfirmRow`: "Unpin? If invoicer v3.1.0 still breaks this rule, it pauses again." with **Unpin** and **Cancel**, focus on Cancel.
- A paused rule that is also pinned (a pin on the other app) shows the pin's line at the end of the pause panel instead.

Pins are made from the pause panel. Pinning a running rule ahead of a break isn't on this page in v0.1: a pin works around a break (ADR-0022), and the pause panel is where one shows.

## 11. States

| State                                                 | List                                                                                                                                                                                                                 | Detail                                                                                                                                           | Header                                      |
| ----------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------- |
| **Loading**                                           | nothing for 300 ms, then 8 skeleton rows (`bg.control` bars, radius `4`), `aria-busy="true"`                                                                                                                         | the hint below                                                                                                                                   | the stats line is empty                     |
| **No rule selected** (the default)                    | —                                                                                                                                                                                                                    | centred, 13px `text.subtle`: "Select a rule to see its mapping, try it on a recent event, or edit it."                                           | —                                           |
| **No rules and no drafts**                            | an h2 "No rules yet", then "Rules live in git, one file each. Add one to `rules/` and run `npx koopla rules apply`, or start one here." with **+ New rule** and a "How rules work" link to `https://koopla.dev/docs` | the hint                                                                                                                                         | "0 rules from git", "Deploy from git" shown |
| **Nothing matches**                                   | "No rules match." with **Clear filters** (clears `q` and `filter`)                                                                                                                                                   | the selected rule, if any, stays                                                                                                                 | unchanged                                   |
| **Paused / Failing / Drafts filter empty**            | "No paused rules.", "No failing or retrying rules.", "No drafts."                                                                                                                                                    | —                                                                                                                                                | —                                           |
| **Error, no rules yet**                               | "Couldn't load rules." with the problem's `title` in `text.muted` and Retry                                                                                                                                          | —                                                                                                                                                | —                                           |
| **Error, rules showing**                              | keep them. The shell's banner covers disconnects                                                                                                                                                                     | —                                                                                                                                                | —                                           |
| **`rules/state`, `traffic` or `rule-drafts` fails**   | rows show without the missing parts: no status (a `text.disabled` hollow dot and "–"), no rpm, or no draft tags                                                                                                      | the part's place reads "Couldn't load {pauses, traffic, drafts}." with Retry                                                                     | counts that need it are left out            |
| **Unknown `?rule=`**                                  | as usual, nothing selected                                                                                                                                                                                           | an h2 "No rule called invoice-on-order", then "It may have been removed in git, or never deployed." with **Show all rules**, which clears `rule` | —                                           |
| **The selected rule is removed** while open, no draft | its row leaves                                                                                                                                                                                                       | the same, with "invoice-on-order was removed in git." and its last deploy from revisions                                                         | —                                           |
| **Removed while editing, or with a draft**            | the row stays, as a new-rule draft                                                                                                                                                                                   | the edit or draft stays, with §4.2's or §6.4's "removed" wording                                                                                 | —                                           |
| **Read-only token**                                   | —                                                                                                                                                                                                                    | not reachable in v0.1: every route is the operator's (ADR-0026 §8). If a write answers `403`, the shell's sign-in panel handles it               | —                                           |

### Long and odd data

| Data                                                  | Shows                                                                             |
| ----------------------------------------------------- | --------------------------------------------------------------------------------- |
| a 63-character rule id                                | the list cuts it with `title`. The h2 wraps anywhere                              |
| a 128-character `on` or `call`                        | the strip's cards cut it with `title`. The form's combobox scrolls                |
| a 2,000-character expression                          | one line with an ellipsis in read mode, the full text in `title` and in the input |
| 100 map fields                                        | every row. The tab scrolls. No virtualising: 100 rows of fixed height are cheap   |
| a sample value of 1 MB                                | SAMPLE cuts it. Test run's JSON boxes use Events' "Show all 1.2 MB"               |
| an emoji or RTL text in a value or expression         | as stored, in `<bdi>`. Nothing is ever read as HTML                               |
| 1,000 rules and 1,000 drafts                          | the list virtualises. The Deploy panel shows 8 drafts and "and 992 more"          |
| a map key that needs quoting in YAML (`"on"`, `"1x"`) | the YAML box shows the quotes `stringify` writes                                  |

## 12. Keyboard and screen readers

**Tab order:** Deploy from git → + New rule → search → chips → the list (one tab stop) → the detail: Copy file path, Edit, Pause or Resume, the pause panel's controls, the draft bar's controls, the strip's fields in edit mode, the tab list, the tab's content, the edit bar.

**The list is a listbox,** as on Events (`dashboard-events.md` §7): `role="listbox"` named "Rules", options with `aria-selected`, a roving `tabindex`, ↑ / ↓ / Home / End / Page Up / Page Down, and the detail updating 150 ms after the last keypress. Each option's name: "invoice-on-order, shop.order.paid to invoicer.create_invoice, active, 148 runs a minute", "…, paused, pinned, has a draft", "new rule, draft, not deployed".

**The tabs** follow the ARIA tabs pattern, as the board marks them: `role="tablist"` named "Rule details", ← / → move and select, Home / End, and each `tabpanel` is named by its tab. The tab goes in the URL as `tab`, and `map` is left out.

**The form:**

- Every field has a visible or programmatic label as in §6.2. Problems are tied with `aria-describedby` and marked `aria-invalid`.
- Comboboxes follow ARIA 1.2: ↓ opens, ↑ / ↓ move, Enter picks, Escape closes and then restores the typed text.
- **Removing a row** moves focus to the next row's target field, or "+ Add field" when none.
- **Cancel** returns focus to "✎ Edit rule". **Save** moves it to the draft bar (§6.4).

**Announcements,** through one polite `role="status"` region for the page: "Draft saved", "Draft discarded", "Copied", "Paused", "Resumed. 12 waiting events are being sent.", "Pinned to invoicer v3.0.2", "Your draft is deployed". The preview's problem count is announced only when it changes, 1 s after typing stops: "2 problems" or "No problems". Live status changes are never announced.

**No single-key shortcuts** (WCAG 2.1.4). ⌘S / Ctrl+S is the only shortcut.

## 13. Overview's Rules panel and Apps › Rule lanes

Both switch to `ruleStatus` and the words in §1 in this PR (ADR-0026 §6), so a paused rule reads paused everywhere.

- **The Rules panel:**
  - **Order:** failing, then paused, then retrying, then the busiest.
  - **Tags after the id:** `failing` keeps its tag. Paused gets a "paused" tag in the §1 tag style, and retrying a "retrying" one.
  - **The right column** reads "paused" in `text.muted` for a paused rule, in place of its rpm.
  - **Each row** becomes a link to `/rules?rule={id}`.
  - **"View all 212"** links to `/rules`.
  - **The empty state** gains "+ New rule", linking to `/rules?new=1`.
- **Rule lanes:**
  - A paused lane draws its wire in `border.hover`, still, and its RUNS / MIN column reads "paused" as a tag.
  - A failing lane is unchanged. A retrying lane uses `text.muted`.
  - A lane's rule id links to `/rules?rule={id}`.
- **An offline target** stays what it is today: a note from the app's health, not a rule status.

## 14. Light and dark, and WCAG 2.1 AA

- **No new colours.** The pairs this page adds are measured already: `status.warning` text on the shell backgrounds, `status.danger` and `text.secondary` on `bg.danger-subtle`, `accent.fg` and `text.muted` on `bg.raised`. If `status.danger` on `bg.danger-subtle` isn't in `design/test/themes.test.ts`, the PR adds it.
- **Colour never carries meaning alone.** Every dot has a word in the meta or the name, every ✓ / ✕ has text, and changed rows have a "changed" tag beside their accent edge.
- **Fields:** 1px `border.field` (3:1 against `bg.canvas` and `bg.surface`, WCAG 1.4.11). The invalid state adds `status.danger` to the border and the ✕ line under it, never only the colour.
- **Targets:** every button, chip, tag button and the row × are at least 24px.
- **Motion:** under `prefers-reduced-motion`, `march`, `rise`, `spin` and the skeleton shimmer are off. Final states always show.
- **axe** passes in both themes for every state in §4 to §11.

## 15. Deviations from the artboard (the PR names these)

1. **"Sync from git" becomes "Deploy from git",** a panel with the apply command and the drafts not in git yet (§2.1).
2. **"Open in git →" becomes "✎ Edit rule".** The source path gets a Copy button (§4.1).
3. **History shows deploys from the hub** (Changed / Added / Removed, the operator, revision and commit) and recent runs, not commit messages and authors (§9).
4. **Test run has no dry-run call and no Run button.** It shows the preview's steps and ends with "Nothing was sent to invoicer" (§8).
5. **The list shows every rule,** virtualised, with a search box and the footer "212 rules · busiest first" (§3).
6. **`invoice-to-budget` reads paused,** with the contract's reason in the pause panel, not failing (§10). Its THEN note says "budget v3.1.0 breaks it".
7. **`lines`** uses `$.items[].{"sku": sku, "qty": qty, "price": price}` (already a known issue).
8. **Added:** the pinned and draft tags, the draft bar and version switch, edit mode, the event picker line, problem lines under Mapping rows, the pause panel and pin picker, the "Drafts" chip, "retrying" counts and meta, and every state in §11.
9. **Ids, not display names:** "from shop", "on invoicer".
10. **The header's stats** leave out parts at 0 and add retrying and drafts.

**Add to "Known issues in the canvas"** (with ADR-0026 §11's rows): the Rules board has no search, no editing, no drafts, export, event picker, pause panel or pin picker, and no empty, loading, error or removed states. BORG-412 builds them from `specs/dashboard-rules.md`. Replace the Overview Rules-panel known issue ("colours a rule by its last call") with: "BORG-412 gives the panel and Rule lanes the Rules page's statuses; add a paused row to both boards."

## 16. What the PR needs for my review and QA

- **Screenshots beside `rules.png`,** in both themes at 1440px:
  - the board's state: `invoice-on-order` selected, Mapping, from a recorded event
  - `invoice-to-budget` paused by a contract, with findings, held events and the pin picker open
  - a manual pause, and a pinned rule
  - each tab: YAML (Deployed and Draft with export steps), Test run (passing, and failing at the input), History
  - edit mode with `$.customer.emial` showing `source_not_found` on its row before saving (the "done when"), then `$lowercase($.customer.email)` with its SAMPLE
  - a saved draft with the Draft version and changed rows, a stale draft, and the `draft_stale` conflict in the edit bar
  - a new rule, empty, then with an action picked
  - the event picker open, and the sample fallback line
  - the Deploy from git panel, with and without drafts
  - empty hub, no match, loading, error, unknown rule, the discard dialog, and a 63-character id
  - at 760px, stacked
- **Screenshots beside `overview.png` and `apps-rule-lanes.png`** with a paused rule.
- **A keyboard log:** search → chips → list ↑/↓ → Edit → an expression → Add field → remove a row → ⌘S → Export → Copy YAML → Pause → Pin picker → Pin, with focus noted at each step.
- **axe:** 0 violations on each screenshot.

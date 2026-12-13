# Dashboard: the Audit log page, and `koopla audit verify` (BORG-411)

The Audit artboard (`source/Audit.dc.html`, `artboards/dashboard/audit-log.png`) is the target for layout, spacing, type and colour. This spec settles what the board leaves open, the list in [ADR-0019 §11](../../docs/adr/0019-audit-log-hash-chain-verify-export-and-webhook.md#11-the-dashboard): the sentence and Details for each action, the `app` and `kind` filters, "Operator" for people, the footer, the webhook card's states, the states the board doesn't draw, keyboard use, and the copy for `koopla audit verify`, which has no board.

Token names are `tokens.json` paths, used through `@koopla/design/tailwind.css`. Sizes that aren't tokens go in `dashboard/src/styles/theme.css`, each naming this spec or its artboard. Everything else follows the BORG-403 shell spec, the BORG-404 Overview and Apps spec and [`dashboard-events.md`](dashboard-events.md): the Retry style, the 300 ms loading delay, the focus ring, the polite announcer, app ids instead of display names, and tabular numerals.

**Contract:** ADR-0019, and ADR-0038 §7 for members. An entry has `seq`, `id`, `at`, `actor` (`operator`, `member`, `app`, `hub`, or `link` from ADR-0035 §12), `token`, `app`, `apps`, `action` (`<kind>.<verb>`), `kind`, `detail`, `prev` and `hash` (§2, §6).

**Sample data on the board:** the invite, the retention change, the lost contact and the upgrade are actions later issues write (BORG-427). BORG-411 writes the eight actions in §3.1 to §3.8, BORG-408 adds the paused rules and pins (§3.11 to §3.13), BORG-410 adds `replay.started` (§3.14), and BORG-524 adds the `link` actor and its two actions (§3.15, §3.16). The others show through the fallback sentence (§3.9) until their issue adds wording here.

---

## 1. Layout

Top to bottom, as on the board:

1. **Header:** the h1 "Audit log" and its line "Every change to the hub, by people, apps and the hub itself.", then the search box and Export CSV on the right.
2. **Two columns,** the log (`minmax(0, 1fr)`) and the side column (300px), with a gap of `14` and `align-items: start`.
   - The side column holds "This week" (§5) and "Stream to a webhook" (§6). At `wide` and above it is `position: sticky`, with `top` at `main`'s top padding (22px), so the webhook's status stays in view while the log scrolls.
   - The whole page scrolls. The log has no scroll area of its own.
3. **Below the `wide` breakpoint** (780px), one column: **the side cards come first,** then the log. The board's `.cols` puts them after the log, but the log loads more as you scroll, so nothing after it could ever be reached.

**DOM order is header → side column → log at every width.** At `wide` and above, `grid-template-areas` places the side column on the right. That keeps reading and Tab order the same as the narrow layout, and keeps the webhook switch reachable without tabbing through an endless list.

### Header

- **h1** 24px, weight 600, `-0.025em`. The line under it is 13px `text.muted`.
- **Search,** as on the board: 38px tall, padding `0 10`, 1px `border.field`, radius `10`, `bg.surface`, the search icon in `text.subtle`, the input 200px wide at 13px. Below `wide` the controls wrap under the title and the search box grows to fill the row.
- **Export CSV,** as on the board: 38px tall, padding `0 14`, 1px `border.control`, radius `10`, `bg.surface`, 13px `text.primary` (§7).

## 2. The log

### The card

`bg.surface`, 1px `border.default`, radius `16`, `overflow: hidden`, as on the board. Inside, top to bottom: the actor chips (§4), the filter row when `kind` or `app` is set (§4), the entries, and the footer.

### Day headings

- A heading starts each run of entries on the same **local** date: "Today", "Yesterday", then "Thursday, Dec 4", and "Thursday, Dec 4, 2025" outside the current year. Mono 11.5px, `letter-spacing: .05em`, `text.subtle`, padding `16 16 6`. The text is written in sentence case and set in capitals with `text-transform: uppercase`, so screen readers say the words, not letters.
- Each is an `h2` heading a `section` of the log.
- **The log is in `seq` order, never re-sorted by time.** If the hub's clock moved back, a later entry can carry an earlier date, and that date's heading then shows again. The chain's order is the truth, and the list must not hide it.

### An entry

As on the board, one row per entry: padding `12 0` inside the card's `0 16`, a 1px `border.divider` top edge, gap `14`, `align-items: flex-start`.

| Part                | Style                                                                                                                                                                                                                                                                                                                                                                                        |
| ------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Time**            | "11:21", local 24-hour time, mono 12px `text.subtle`, 40px wide, `padding-top: 6px`. A `<time>` with the full `at` in `datetime`, and "Dec 7, 2026, 11:21:40" in `title`                                                                                                                                                                                                                     |
| **Avatar**          | 28px, `aria-hidden`. Operator: a circle, `border.control` fill, "OP" in `text.primary`. App: radius `7`, `accent.default` at `opacity.22`, the app id's first letter in upper case in `accent.fg`. Hub: radius `7`, `bg.control`, "K" in `text.muted`. Link: radius `7`, transparent, 1px `border.control`, the link name's first letter in upper case in `text.secondary`. 11px, weight 600 |
| **Sentence**        | 13.5px, line height 1.5, `text.secondary`. The actor first, in `text.primary` weight 500, then the sentence from §3. `overflow-wrap: anywhere`, so a 63-character id breaks instead of pushing the row wider                                                                                                                                                                                 |
| **Tag** (the kind)  | mono 11px, padding `2 7`, radius `5`, 1px `border.tag`, `text.muted`. A **danger** entry (§3) uses `status.danger` text and a `status.danger` at `opacity.55` border, as the board's paused rules and breaking contract do. The tag is a button that filters by kind (§4)                                                                                                                    |
| **Details**         | a text button after the tag, gap `10`: 12px `text.muted`, "Details" or "Hide details", `aria-expanded` and `aria-controls`. Every entry has one, because every entry has at least its number, id and hash (§3)                                                                                                                                                                               |
| **The Details box** | `margin-top: 10`, padding `10 12`, radius `9`, `bg.canvas`, 1px `border.row`, mono 12px, line height 1.75. One line per fact: the key in `text.subtle` with `min-width: 110px`, the value in `text.secondary` unless §3 says otherwise, `white-space: pre-wrap` and `overflow-wrap: anywhere`                                                                                                |

- **Who** (ADR-0019 §11): the member's name for a member (§3.18), "Operator" for the operator, "Hub" for the hub, the **app id** for an app, and "Link ada" for a link (ADR-0035 §12): the word "Link", a space, then the link's name in `<bdi>`, all in the actor's style. "Link" stays in front because a link's name looks like an app id. ADR §11 says "its manifest's name", but spec 0.1's manifest has no display name, so the page shows ids as Events and Settings do. An app that has since gone still shows its id.
- **Opening** Details doesn't move focus. Open entries stay open across refetches and live updates, keyed by `id`. When the entry's own tag or app button sets a filter, its Details stay open and the old list stays on screen, marked `aria-busy`, until the new page arrives, so focus stays on the button. Other filter changes close them.
- **Exact id search:** when `q` is exactly an entry's `id` and the page has that one entry, its Details start open. That is where `koopla audit verify`'s link lands (§9).
- No hover background. The board has none, and a row isn't a control.

### The footer

As on the board: padding `14 16`, a 1px `border.divider` top edge, 12.5px `text.subtle`.

| State                                     | Footer                                                                                                                       |
| ----------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| `next` isn't `null`                       | "Older entries load as you scroll". **The board's "· kept for 90 days" is dropped:** entries are kept for good (ADR-0019 §9) |
| loading older entries                     | one skeleton entry above the footer, with the footer unchanged                                                               |
| older entries failed                      | "Couldn't load older entries." with Retry                                                                                    |
| `next` is `null`, no filter or search     | "That's every entry since the log began."                                                                                    |
| `next` is `null`, with a filter or search | "No older entries match."                                                                                                    |

**Loading older entries** starts when the footer comes within 600px of the viewport (an `IntersectionObserver` with that `rootMargin`), one page of 50 at a time.

### New entries and motion

- The `audit` topic refetches the first page. New entries appear at the top of the list. When the person has scrolled down, the view stays anchored (`overflow-anchor`), so the entries on screen don't move.
- **Animation:** `rise` (opacity and the board's 8px lift, `.35s`) runs on the first page's first 12 entries with the board's 30 ms stagger, and once on each entry that arrives live. It never runs on paging, refetches or a filter change. `rise` on the Details box (`.25s`) runs when it opens. None of it runs under `prefers-reduced-motion`.
- New entries aren't announced: the log is not a live region. The page's job is to look back.

## 3. Sentences and Details, per action

`pages/audit/describe.ts` holds every string in this section: one function per action that takes an `AuditEntry` and returns `{ sentence, tone, details }`. `tone` is `danger` or `default`. It never throws: a field that is missing or the wrong type drops the part that needs it (§3.10).

- **Numbers:** `en-US` separators, plurals by count ("1 rule change", "2 rule changes").
- **Ids, versions and commits** are written as they are stored, never shortened in a sentence. Each sits in `<bdi>` so right-to-left text in an id can't reorder the sentence.
- **Lists in Details:** one line per item, with the key repeated on each line, as the board's "changed" lines are. After 10 lines for one key, a text button "Show all 212" opens the rest in place.
- **Keys** are lower-case words, as on the board.

**Every entry's Details end with the same lines,** after the action's own:

| Key          | Value                                                                                                                                             |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| `apps`       | each app in `apps` as a filter button (§4), separated by two spaces. Left out when `apps` is empty                                                |
| `credential` | the entry's `token` id, when the action's lines above don't already show the same id. Left out for the hub                                        |
| `entry`      | "#1204 · aud_01KBXC3M8N9P0Q1R2S3T4V5W6X", the `seq` and the full id. This is what `koopla audit verify` names                                     |
| `hash`       | the first 12 hex characters of `hash`, then "…", with the full hash in `title`. A Copy button after it copies the full hash, as Events' Copy does |

### 3.1 `rule.applied`

- **Sentence:** "**Operator** deployed 2 rule changes from main@4f2a91c", as on the board. The count is `added`, `changed` and `removed` together. With no `commit`: "deployed 2 rule changes".
- **Details:** `added`, `changed` and `removed`, one rule id per line, in that order; `unchanged` "10 rules"; `revision` "8, based on 7"; `commit` "main@4f2a91c".
- The board's per-rule wording ("invoice-on-order: map lines with sku, qty, price") and "checks" line aren't in the entry. The full rule sets are the revisions themselves (ADR-0017 §7), so Details list ids only.

### 3.2 `rule.rolled_back`

- **Sentence:** "**Operator** rolled back the rules to revision 7".
- **Details:** as `rule.applied`, with `restores` "revision 7" first.

### 3.3 `contract.published`

| Case                     | Sentence                                                         |
| ------------------------ | ---------------------------------------------------------------- |
| an app, a later version  | "**budget** published contract v3.1.0", as on the board          |
| an app, its first        | "**scanner** published its first contract, v1.0.0"               |
| the operator, for an app | "**Operator** published contract v3.1.0 for budget"              |
| with breaking changes    | "… with 4 breaking changes", as on the board. `tone` is `danger` |

- **Details:** `from` "v3.0.2", or "none, its first contract"; then, when there are breaking changes, one `breaking` line each in `status.danger`, as on the board.
- **Breaking changes** come from the detail's `breaking` count and its `findings` (ADR-0022 §9). The sentence's count is `breaking`, and `tone` is `danger` when it is above 0. Each finding is one `breaking` line, written as the board writes it:
  - "add_row › output.amount number → string": the action or event named in `at`, then " › ", then the part (`input`, `output` or `payload`) and the field `path` joined with ".", then two spaces and the finding's `reason` as stored.
  - "sync_row removed": a finding on a whole action or event has no part or field.
  - JSON Pointer escapes in `at` are undone ("~1" is "/", "~0" is "~").
  - The entry keeps the first 20 findings. When `breaking` is higher, a last `breaking` line reads "and 1,184 more".
  - A finding with no `at` or `reason` is left out.

### 3.4 `app.paired`

- **Sentence:** "**scanner** paired with the hub". The board's "as a desktop app" needs the transport, which v0.1 doesn't record: every app is a web app until P4.
- **Details:** `token` "tok_5be27a10c9d3e865"; `scopes` "actions:serve contracts:publish events:publish", separated by two spaces as on the board; `code` "pc_01KBX…", the code's id.
- Pairing also writes `contract.published` just before it, with the same time. Both show, the pairing on top.

### 3.5 `token.code_created`

- **Sentence:** "**Operator** created a one-time pairing code". When `detail.link` is set (ADR-0035 §4): "**Operator** created a one-time link code for ada". The board's "for Scanner" is dropped: a code isn't tied to an app until it's used (ADR-0007 §4).
- **Details:** `code` the code's id; `scopes` as in §3.4; `expiry` "10 minutes, single use", the minutes from `at` to `expiresAt`. A link code has `link` "ada" in place of `scopes`, first.
- The code itself is a secret and is never in an entry.

### 3.6 `token.revoked`

- **Sentence:** "**Operator** revoked the token kpl_live_3f9a… for shop". The prefix ends in "…" because it is the start of a secret, as the Settings token list shows it. With no app: "revoked the token kpl_live_3f9a…".
- **Details:** `token` the token's id; `prefix` "kpl_live_3f9a".

### 3.7 `token.operator_created`

| `reason`      | Sentence                                                                                                 |
| ------------- | -------------------------------------------------------------------------------------------------------- |
| `first_start` | "**Hub** created the operator token on its first start"                                                  |
| `reset`       | "**Hub** reset the operator token and signed out 3 sessions". With 0: "**Hub** reset the operator token" |

- **Details:** `token` the new token's id; `reason` "first start", or "reset with --reset-operator-token on the hub's machine"; `sessions` "3 signed out", for a reset only.
- `tone` stays `default`. A reset is routine after a lost token, and the sentence already says what happened.

### 3.8 `settings.changed`

For `setting` `audit.webhook`, with `before` and `after` holding `enabled` and the URL's origin:

| Change                     | Sentence                                                                   |
| -------------------------- | -------------------------------------------------------------------------- |
| turned on                  | "**Operator** started streaming the audit log to https://logs.acme.io/…"   |
| turned off                 | "**Operator** stopped streaming the audit log to a webhook"                |
| the URL changed, while on  | "**Operator** moved the audit log's webhook to https://logs.example.org/…" |
| the URL changed, while off | "**Operator** set the audit log's webhook to https://logs.example.org/…"   |

- The origin is shown as stored, ending "/…", so it's clear the path was left out.
- **Details,** as the board's "retention.events 7d → 30d": `webhook` "off → on"; `endpoint` "https://logs.acme.io/… → https://logs.example.org/…", or "none → https://logs.acme.io/…". Only the lines that changed. The value after the arrow is `accent.fg`, as on the board, and the arrow and the value before it are `text.secondary`.
- **Any other `setting`** (later issues): "**Operator** changed {setting}", and one Details line with `{setting}` as the key and "{before} → {after}", each value as compact JSON.

### 3.9 Actions this page doesn't know

`hub.*` and anything else until its issue adds its wording here:

- **Sentence:** "**{actor}** made a {kind} change". The kind is the tag's word.
- **Details:** `action` the full action, such as "replay.started"; then one line per top-level field of `detail`, the key as stored and the value as compact JSON.

### 3.10 Missing or broken data

| Case                                                       | Shows                                                                                                                                          |
| ---------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| `detail` is `null` (no longer valid JSON, ADR-0019 §6)     | the §3.9 sentence. Details start with `detail` "can't be read. koopla audit verify reports this entry." in `status.danger`. `tone` is `danger` |
| a field the sentence needs is missing or the wrong type    | the sentence without that part: "deployed rule changes", "published a contract", "revoked a token". Details leave that line out                |
| a list longer than 10                                      | 10 lines, then "Show all 212" (§3)                                                                                                             |
| a 63-character app id, a long commit, an emoji or RTL text | the text as stored, wrapping anywhere, in `<bdi>`. React escapes it: nothing in an entry is ever read as HTML                                  |

### 3.11 `rule.paused` (BORG-408)

The hub writes it when a contract breaks rules, and the operator when they pause by hand (ADR-0022 §9).

| Case                           | Sentence                                                                                          |
| ------------------------------ | ------------------------------------------------------------------------------------------------- |
| a contract, one to three rules | "**Hub** paused rules expenses-to-budget and invoice-to-budget automatically". `tone` is `danger` |
| more than three rules          | "**Hub** paused 12 rules automatically"                                                           |
| by hand                        | "**Operator** paused rule invoice-to-budget"                                                      |

- **Rule lists in a sentence:** "rule a", "rules a and b", "rules a, b and c". Each id is in `<bdi>`. With more than three, the sentence gives the count and Details list them.
- **Details:** `rules`, one rule id per line; then, for a contract pause:
  - `reason` "budget contract v3.1.0 breaks them" ("breaks it" for one rule), in `status.danger`
  - `resume` "when the contract passes, or pin to v3.0.2". With no `against`: "when the contract passes".
- The board's "breaks add_row" names the action. The entry doesn't record which action broke each rule, so the line names the contract. The `contract.published` entry just below lists the findings.

### 3.12 `rule.resumed` (BORG-408)

- **Sentence:** "**Hub** resumed rule invoice-to-budget, releasing 3 queued calls". With none released, it stops after the rules. Rules are listed as in §3.11.
- **Details:** `rules`, one per line; `reason` from `cause`; `released` "3 queued calls", or "no queued calls".

| `cause`    | `reason`                                    |
| ---------- | ------------------------------------------- |
| `restored` | "its app's new version works with it again" |
| `changed`  | "the rule changed in a deploy"              |
| `pinned`   | "pinned to a version it works with"         |
| `manual`   | "resumed by hand"                           |

An unknown `cause` leaves the line out.

### 3.13 `rule.pinned` and `rule.unpinned` (BORG-408)

- **`rule.pinned`:** "**Operator** pinned rule invoice-to-budget to budget v3.0.2". **Details:** `pin` "none → v3.0.2", or "v3.0.1 → v3.0.2" when it replaced an earlier pin, with the arrow written as in §3.8.
- **`rule.unpinned`:** "**Operator** unpinned rule invoice-to-budget from budget v3.0.2". The hub writes it too, when a pin ends on its own. **Details:** `pin` "v3.0.2 → none"; `reason` from `cause`:

| `cause`      | `reason`                                  |
| ------------ | ----------------------------------------- |
| `deleted`    | "unpinned by hand"                        |
| `compatible` | "its app's current version works with it" |
| `changed`    | "the rule changed in a deploy"            |
| `removed`    | "the rule was removed in a deploy"        |

- With no `rule`: "pinned a rule" and "unpinned a rule". With no `app` or `version`, the " to …" or " from …" part is left out.
- `tone` stays `default` for resume, pin and unpin: each ends or works around a pause.

### 3.14 `replay.started` (BORG-410)

Written when a replay starts ([ADR-0024 §6](../../docs/adr/0024-replay-runs-selection-rule-versions-and-audit.md#6-the-audit-entry)). How it turned out isn't a change, so it has no entry of its own: the `result` line reads it from `GET /api/v1/replays/{id}` when Details opens.

**Sentence,** from `count` and `actions`:

| Case                   | Sentence                                                                                   |
| ---------------------- | ------------------------------------------------------------------------------------------ |
| one action             | "**Operator** replayed 3 failed calls to budget.add_row", as on the board                  |
| one call               | "**Operator** replayed a failed call to budget.add_row"                                    |
| two actions            | "**Operator** replayed 5 failed calls to budget.add_row and mailer.send_receipt"           |
| three or more          | "**Operator** replayed 12 failed calls to 3 actions"                                       |
| with the current rules | the sentence, then " with the current rules": "… to budget.add_row with the current rules" |

- "Operator", not the board's "Alex N." (§12). `tone` is `default`: replaying is routine, and a failure shows in `result`.
- The actions are written `{app}.{action}` as stored, in `<bdi>`, ordered by count, most first.

**Details,** in this order:

| Key        | Value                                                                                                                                                                                                                                                    |
| ---------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `result`   | first, as on the board. Below                                                                                                                                                                                                                            |
| `failed`   | one line per call in the replay's `failures` (up to 10): "budget.add_row · evt_01KC2D… · schema mismatch", with `dashboard-events.md` §1's why. The event id is a link to `/events?event={id}`. Left out when none failed                                |
| `actions`  | one line per action: "budget.add_row · 3 calls"                                                                                                                                                                                                          |
| `with`     | "the rules as they ran", or "the current rules"                                                                                                                                                                                                          |
| `selected` | what the person asked for, one line per part of `select`: "app budget", "rule invoice-to-budget", "search inv", "since Dec 7, 10:00", "until Dec 7, 11:00", and one "id evt_…" line per id (10, then "Show all"). An empty `select`: "every failed call" |
| `skipped`  | "1 call", when `skipped` is above 0                                                                                                                                                                                                                      |
| `replay`   | the replay id, whole                                                                                                                                                                                                                                     |

Then the lines every entry ends with (§3).

**`result`** is read once when Details opens, and again on each `activity` message, at most every 2 s, while Details stays open and calls are still running. Parts at 0 are left out, joined by " · ":

| Replay                 | `result`                                                                                                                                             | Colour           |
| ---------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------- |
| loading                | "checking…"                                                                                                                                          | `text.subtle`    |
| all delivered          | "3 delivered"                                                                                                                                        | `accent.fg`      |
| some failed again      | "3 failed again: schema mismatch", as the board's "3 failed again: contract still breaking", with the distinct whys of `failures`, up to 2, then "…" | `status.danger`  |
| mixed                  | "1 delivered · 2 failed again: schema mismatch, timeout"                                                                                             | `status.danger`  |
| still running          | "2 delivered · 1 running"                                                                                                                            | `text.secondary` |
| `untracked`            | "· 1 replayed again or deleted since"                                                                                                                | as the rest      |
| the read failed        | "couldn't load", then a Retry text button                                                                                                            | `text.muted`     |
| `404 replay_not_found` | "not on this hub"                                                                                                                                    | `text.muted`     |

- The board's "contract still breaking" is sample data. The why comes from the shared words, so the Audit and Events pages say the same thing.
- `result` describes the calls **now**, not as they were when the replay ended: a call replayed again since counts as `untracked`. The line says "since" for that reason.

### 3.15 `link.created` (BORG-524)

Written when a developer's local hub exchanges a link code ([ADR-0035 §12](../../docs/adr/0035-team-hub-link-linked-apps-link-credential-and-dropped-links.md#12-audit)). The actor is the link.

| Case                   | Sentence                                                           |
| ---------------------- | ------------------------------------------------------------------ |
| `replaced` is empty    | "**Link ada** linked a local hub"                                  |
| `replaced` has a token | "**Link ada** linked a local hub, replacing the one linked before" |

- `tone` is `default`. A replacement is routine (a new laptop), and the sentence says it happened.
- **Details:** `token` the new token's id; `prefix` "kpl_hub_3f9a…", ending in "…" as in §3.6; `code` the link code's id; `replaced` one token id per line. Then the lines every entry ends with. `apps` is empty, so its line is left out.

### 3.16 `link.revoked` (BORG-524)

| Actor           | Sentence                              |
| --------------- | ------------------------------------- |
| the operator    | "**Operator** revoked the link ada"   |
| the link itself | "**Link ada** unlinked its local hub" |

- `tone` is `default`: unlinking is routine, and the operator's revoke names what happened.
- **Details:** `tokens` one token id per line. Then the lines every entry ends with: `apps` lists the link's apps ("ada-notes ada-budget-sync") as filter buttons, so "what did ada's apps do" is one click.

### 3.17 Linked apps in other entries

A link acting for one of its apps is that app (ADR-0035 §12), so `ada-notes`'s `contract.published` reads "**ada-notes** published its first contract, v0.3.0", with the app avatar. Its `credential` line shows the link's token id, which is how the two connect. No other change.

### 3.18 People: the `member` actor (BORG-427)

[ADR-0038 §7](../../docs/adr/0038-members-roles-settings-notifications-and-audit.md#7-the-audit-log) adds `actor` `member` and `AuditEntry.member` (`{ id, name, email }` or `null`). Every action above can now have a member as its actor; only the name in front of the sentence changes.

- **Who:** the member's `name`, as the board shows "Alex N.". The operator stays "Operator". A member who has since been removed keeps their name: the hub never deletes members.
- **`member` is `null`** (the lookup failed): "A member", and Details add `member` "unknown (token tok_…)".
- **Avatar:** as the operator's circle (`border.control` fill, `text.primary`), with the member's initials from [`dashboard-settings.md`](dashboard-settings.md) §3.4.
- **Details** for any entry by a member start with `by` "Mira K. · mira@acme.io", then the action's own lines. The `credential` line (§3) still shows the member token's id.
- **Sentences above say "Operator"** in their examples; read them with the actor's name. Nothing else in §3.1 to §3.14 changes.

### 3.19 `member.*` and the new settings (BORG-427)

The emails here are the `detail`'s, written as stored, in `<bdi>`. Roles are lower-case in sentences, with "a" or "an": "as a viewer", "as an editor", "as an owner".

| Action                   | Sentence                                                                                                                                   | Details (then §3's closing lines)                                       |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------- |
| `member.invited`         | "**Alex N.** invited jonas@acme.io as a viewer", as on the board                                                                           | `invite` the id; `role` "viewer"; `expires` "Dec 20, 15:30"             |
| `member.invite_revoked`  | "**Alex N.** withdrew the invite for jonas@acme.io". With `replacedBy`: "**Alex N.** replaced the invite for jonas@acme.io with a new one" | `invite`; `replaced by`, when set                                       |
| `member.joined`          | "**Jonas B.** joined as a viewer". The actor is the new member                                                                             | `member` the id; `email`; `invite`                                      |
| `member.signed_in_again` | "**Mira K.** signed in again with a new sign-in link"                                                                                      | `member`; `invite`                                                      |
| `member.sign_in_reset`   | "**Alex N.** reset the sign-in for mira@acme.io". With tokens revoked: "… and revoked 2 tokens", "1 token"                                 | `member`; `invite`; one `revoked` line per token id                     |
| `member.role_changed`    | "**Alex N.** changed mira@acme.io from viewer to editor"                                                                                   | `role` "viewer → editor", the new value in `accent.fg` as §3.8's arrows |
| `member.removed`         | "**Alex N.** removed mira@acme.io, an editor". `tone` is `default`: removing people is routine, and the sentence says it                   | `member`; `role`; one `revoked` line per token id                       |

**`settings.changed`,** for the settings ADR-0038 adds. §3.8 keeps `audit.webhook`.

| `setting`                                   | Change        | Sentence                                                                                           |
| ------------------------------------------- | ------------- | -------------------------------------------------------------------------------------------------- |
| `hub.name`                                  | any           | "**Alex N.** renamed the hub from hub.local to acme-hub"                                           |
| `events.retention`                          | any           | "**Mira K.** changed event retention from 7 to 30 days", as on the board                           |
| `notifications.email`, `.slack`, `.webhook` | turned on     | "**Alex N.** turned on Slack notifications". Webhook and Slack add " to https://hooks.slack.com/…" |
|                                             | turned off    | "**Alex N.** turned off Slack notifications"                                                       |
|                                             | kinds changed | "**Alex N.** changed what Slack notifications send"                                                |
|                                             | URL changed   | "**Alex N.** moved Slack notifications to https://hooks.slack.com/…"                               |

- More than one change in one entry: the first that applies in the table's order (on, off, URL, kinds), and Details list them all.
- **Details,** with §3.8's arrows and only the lines that changed: `hub.name` "hub.local → acme-hub"; `events.retention` "7d → 30d", as the board's line; `notifications` "off → on"; `sends` "contract breaks → contract breaks, failing rules", or "nothing"; `endpoint` "none → https://hooks.slack.com/…".
- **Channels** read "email", "Slack" and "webhook"; kinds read "contract breaks" and "failing rules".
- **The tags** are `member` and `settings`, as on the board.

## 4. Filters

### Actor chips

As on the board: Everyone, People, Apps and Hub in a row with padding `12 16`, gap `6` and a 1px `border.row` bottom edge.

- **One is always pressed.** Each is a button with `aria-pressed`, in a `role="group"` named "Who made the change". Everyone sets no `actor`, People `operator,member` (ADR-0038 §7), Apps `app`, Hub `hub` (ADR-0019 §11).
- **Style:** radius `pill`, padding `5 11`, 12px. Pressed: `text.primary` fill, `bg.canvas` text, transparent border. Not pressed: transparent, 1px `border.tag`, `text.muted`.
- "People" covers the operator and every member (§3.18).
- **No chip for links** (ADR-0035 §12). Their entries show under Everyone only. The tag "link" filters them by kind.

### Search

- Sets `q`, 250 ms after typing stops. `maxlength` 100. Escape clears it, as a native search input does.
- The placeholder stays "Search changes", and the visually hidden label stays "Search the audit log", as on the board.
- **What it finds:** `q` isn't a full-text search (ADR-0019 §6). It finds ids, versions, commits, scopes and app ids, not the words of a sentence. The input's `aria-describedby` and its `title` say so: "Finds app and rule ids, versions, commits, scopes, and entry or token ids." The no-match state says it too (§8).

### Kind and app filters

The board shows only the actor chips. `kind` and `app` are set from what an entry already shows, and shown as removable chips, as Events' app and rule filters are.

| Where                                | Sets                                                                                                                                                |
| ------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| **The tag** ("rule", "token")        | `kind`, replacing any kind already set. The tag is a button named "Show only rule changes". It keeps the board's look, with `border.hover` on hover |
| **Each app in Details' `apps` line** | `app`. Text buttons in `text.secondary` with a dotted underline, solid on hover, as in Events. Named "Show only changes that involve shop"          |
| **A link to `/audit?app=shop`**      | `app`, for a later "See its changes" link on the Apps page. That link isn't part of BORG-411                                                        |

**The filter row** shows when `kind` or `app` is set:

- It sits between the chips and the first entry, with padding `8 16`, a 1px `border.row` bottom edge and 12.5px `text.muted`.
- It reads "Only [rule ×] changes", "Only changes that involve [shop ×]", or with both, "Only [rule ×] changes that involve [shop ×]". Then a "Clear filters" text button.
- Each chip is the board's tag with a × glyph: 1px `border.tag`, radius `5`, padding `2 7`, mono 11px `text.secondary`. The whole chip is the button, named "Remove filter: kind rule" or "Remove filter: app shop".
- **Focus after a removal** goes to the next chip, or to the search box when none is left. After "Clear filters", to the search box.
- An app that no longer exists still filters, and the empty state says so (§8).
- **"Clear filters"** here clears `kind` and `app` only. The empty states' "Clear filters" also clears `actor` and `q`.

### The URL

`/audit?actor=app&kind=rule&app=shop&q=4f2a91c`, written with `replace`.

- Values the page doesn't know are dropped when the URL is read: an `actor` outside the three, or a `kind` outside rule, contract, replay, app, token, link, member, settings and hub. So a hand-edited URL never reaches the hub as `400 query_invalid`.
- `app` is checked against the id pattern only. It doesn't need to be an app the hub has now.

**After each filter or search change,** a visually hidden `role="status"` reads "12 changes", or "Showing the newest 50 changes" when `next` isn't `null`, or "No changes match". It speaks only for these changes, never for live updates.

## 5. This week

As on the board: padding `18`, `bg.surface`, 1px `border.default`, radius `16`, and an `h2` "This week" at 13px `text.muted`.

- **The week** starts at local midnight on the first day of the person's week: `new Intl.Locale(navigator.language).getWeekInfo().firstDay` (or `.weekInfo`), and Monday where neither exists. The client sends it as `since` (ADR-0019 §6).
- **The total:** "41" at 30px, weight 600, `-0.03em`, then "changes" at 14px `text.subtle`. "1 change", "0 changes".
- **The bar,** 8px tall, radius `4`, gap `2`, as on the board: People `text.primary`, Apps `accent.default`, Hub `text.hint`. Each segment's width is its share of the total. A part with 0 has no segment. With a total of 0 the bar is one `bg.control` track. The bar is `aria-hidden`: the legend has the numbers.
- **The legend,** as on the board: three rows, gap `8`, 13px, an 8px swatch with radius `2`, the label in `text.secondary` and the count in mono `text.muted`. All three rows show, 0 included.
- **Links** (BORG-524) get a fourth part, "Links", only in a week that has link entries: a segment in `border.control` after Hub, and a fourth legend row. With none, the card is the board's three. So the bar and legend always add up to the total, and it never counts links as apps, which the Apps chip wouldn't show.
- **It is hub-wide.** Filters don't change it. The `audit` topic refreshes it.
- **Loading:** after 300 ms the number is a 60×30 skeleton bar and the counts are 16px skeleton bars. **Error:** the card keeps its heading and reads "Couldn't load this week's numbers." with Retry.

## 6. Stream to a webhook

The board's card: padding `18`, gap `14`. The `h2` "Stream to a webhook" at 14px weight 500, "Send every entry to your log system as it happens." at 12.5px `text.subtle`, the switch on the right, then the Endpoint field, the status, and the note under a 1px `border.row` rule.

### The switch

- **`role="switch"` with `aria-checked`,** named "Stream audit entries to a webhook", as the board names it. The board's `aria-pressed` reads as a toggle button, and a switch says on or off.
- **Style,** as on the board: 38×22, radius `pill`. Off: `bg.toggle-off` track, `text.subtle` knob. On: `accent.default` track, `text.on-accent` knob shifted 16px: the board's #0A0B0D in both themes, because `bg.canvas` is near white in the light theme and vanishes on lime. Off adds a 1px `border.hover` ring, since the off track is under 3:1 against `bg.surface`. `transform .3s cubic-bezier(.3,1.4,.5,1)`, off under reduced motion. A 24×24 hit area at least.
- While a save is in flight the switch is `aria-disabled` and doesn't move twice.

### Turning it on and off

| From                           | The person                       | Then                                                                                                                                                                            |
| ------------------------------ | -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| off, no URL saved              | turns the switch on              | the switch shows on, the Endpoint field appears and takes focus, and a "Start streaming" button appears under it. **Nothing is saved yet:** a webhook needs a URL (ADR-0019 §8) |
| off, no URL saved, field shown | presses Start streaming or Enter | `PUT { url, enabled: true }`                                                                                                                                                    |
| off, no URL saved, field shown | turns the switch off             | the field and its draft go. Nothing was saved                                                                                                                                   |
| off, a URL saved               | turns the switch on              | `PUT { url, enabled: true }` with the saved URL, at once. The field shows it                                                                                                    |
| on                             | edits the URL                    | "Save" and "Cancel" text buttons appear under the field. Save or Enter sends `PUT { url, enabled: true }`. Cancel or Escape puts the saved URL back                             |
| on                             | turns the switch off             | `PUT { url, enabled: false }` at once. The field hides, and the URL is kept for next time                                                                                       |

- **The field,** as on the board: the label "Endpoint" at 12px `text.subtle`, the input 34px tall, padding `0 10`, 1px `border.field`, radius `8`, `bg.canvas`, mono 12px, `type="url"`, `maxlength` 2048, `autocomplete="off"`, `spellcheck="false"`. The placeholder stays "https://logs.example.com/koopla".
- **Buttons:** "Start streaming" is the shell's secondary button at 30px. Save and Cancel are text buttons, 12px, at least 24px tall.
- **Checked before sending:** a URL that isn't absolute `http://` or `https://` shows "Enter a full address that starts with https://." under the field, in 12px `status.danger`, linked with `aria-describedby`, and focus stays in the field.
- **Plain http to anything but localhost** saves, with a note under the field in 12px `text.muted`: "The hub sends to plain http only on localhost, unless it runs with --allow-http-apps." The hub decides when it sends (ADR-0019 §8), so the page warns and doesn't refuse.
- **Saving:** the button reads "Saving…" and is disabled. **When the `PUT` fails,** the switch and the field go back to what is saved, and under the field: "Couldn't save. {the problem's title}" in `status.danger`, with focus back in the field.
- **The full URL shows only in this field.** Entries record its origin only, so a key in its path stays out of the log (ADR-0019 §8).

### Its status

One line under the field, at 12.5px, with a 6px dot. Shown only while the webhook is enabled. It is a `role="status"` region, so a change of state is spoken. It doesn't speak when only a time changes.

| `state`                         | Dot                      | Line                                                                                             |
| ------------------------------- | ------------------------ | ------------------------------------------------------------------------------------------------ |
| `live`, `behind` 0, sent before | `accent.fg`, with `beat` | "Streaming · last entry sent at 11:02", in `text.muted`                                          |
| `live`, nothing sent yet        | `accent.fg`, with `beat` | "Streaming · the next change is sent first", in `text.muted`                                     |
| `live`, `behind` above 0        | `accent.fg`, with `beat` | "Sending · 3 entries to go", in `text.muted`                                                     |
| `failing`                       | `status.danger`, still   | "Can't deliver entry #1202 · failing since 11:04", in `status.danger`, then a second line, below |

**The failing state's second line,** 12px `text.muted`, says why and what happens next:

| `lastError.code`  | Why                                                                                                                             |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| `unreachable`     | "The endpoint didn't answer."                                                                                                   |
| `timeout`         | "The endpoint took longer than 10 s to answer."                                                                                 |
| `http_status`     | "The endpoint answered HTTP 503."                                                                                               |
| `url_not_allowed` | "The hub isn't allowed to call this address. It never calls private network addresses, and calls plain http only on localhost." |

Then, in the same line: "3 entries are waiting. The hub keeps trying, at least once an hour, and sends them in order." With `behind` 1: "1 entry is waiting."

- **Times** are local, "11:04", and "Dec 6, 11:04" on an earlier day.
- **Entry #1202** is `sentSeq + 1`.
- Nothing in the sidebar or the shell changes for a failing webhook. Notifications come later, with members.

**Loading:** the switch is `aria-disabled` and off, with no field or status, until the settings arrive. **Error:** under the description, "Couldn't load the webhook settings." with Retry, and the switch stays disabled.

### The note

The board's line, then one sentence more, at 12.5px `text.subtle`, line height 1.6:

> Entries can't be edited or deleted. Each one is hash-chained to the one before, so gaps are detectable. Check the chain with `koopla audit verify`.

`koopla audit verify` is mono 12px `text.secondary`. Without it, the page promises a check and doesn't say how to run one.

## 7. Export CSV

- **A link** to `/api/v1/audit/export` with the page's `actor`, `kind`, `app` and `q` (ADR-0019 §7), with `download`. It keeps the board's button style.
- **With any filter or search,** the label reads "Export filtered CSV", and its `title` "Only the entries that match. Export with no filter for a copy you can verify." An unfiltered export is a full copy of the chain (ADR-0019 §7), and a filtered one isn't, so the button says which one you get.
- **After a click,** the label is the board's "✓ audit-2026-12-07.csv" in `accent.fg` for 4 s, then goes back. The name uses today's date in UTC, as the hub names the file. The announcer says "Downloading audit-2026-12-07.csv".
- **When the log is empty** (§8), it's a disabled button, since there is nothing to export.

## 8. States

| State                                                    | Log                                                                                                                                                                                              | Side column                            |
| -------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------- |
| **Loading,** first page                                  | nothing for 300 ms, then 6 still skeleton entries: a 32×10 time bar, a 28px avatar block, and two text bars (60% and 20% wide) in `bg.control`, radius `4`. `aria-busy="true"` on the log        | each card's own loading (§5, §6)       |
| **The log is empty** (no entries, no filter)             | an `h2` "No changes yet", then "Pairing an app, applying rules or changing a setting adds the first entry." in 13px `text.muted`, centred, padding `28 16`. Chips and search disabled. No footer | "0 changes", the webhook card as usual |
| **Nothing matches**                                      | the board's "Nothing matches." with a "Clear filters" button that clears `actor`, `kind`, `app` and `q`                                                                                          | unchanged                              |
| **Nothing matches a search**                             | "No changes match "invoice paid"." then, in 12.5px `text.subtle`, "Search finds ids, versions and commits, not the words in each line." Then Clear filters                                       | unchanged                              |
| **Nothing matches yet** (a short page with a `next`)     | keeps reading, with "Searching older entries…" and one skeleton entry. After 10 empty reads (50,000 entries): "No match in the newest 50,000 entries." with a "Search further" button            | —                                      |
| **An app that doesn't exist** (`app` set, nothing found) | "No changes involve "old-crm"." with Clear filters                                                                                                                                               | —                                      |
| **Error, nothing shown**                                 | "Couldn't load the audit log." with the problem's `title` in `text.muted` and Retry                                                                                                              | each card loads on its own             |
| **Error, entries showing**                               | keep the entries. A failed refetch shows nothing. The shell's banner covers disconnects                                                                                                          | —                                      |
| **A failing webhook**                                    | unchanged                                                                                                                                                                                        | §6's failing state                     |

The board's empty line, "Nothing matches.", stays for filters, and the others are new.

## 9. `koopla audit verify`

No board. It follows [`cli/OUTPUT.md`](../../cli/OUTPUT.md) and ADR-0019 §5. `cli/src/commands/audit/copy.ts` holds these strings. Samples are pretty mode without ANSI. Styles by role: **bold** subject, _dim_ (bright black) detail, green commands, blue URLs. Each line fits 80 columns, except where an id or a URL is printed whole (OUTPUT.md §8).

### 9.1 Help

In `koopla --help`'s **Hub** group, which this command creates:

```text
  Hub
    audit verify     Check that no audit entry was changed or removed
```

Per-command help: the header `koopla audit verify · Check the audit log's hash chain`, `Usage  koopla audit verify [--hub <url>]`, the Options `--hub <url>  The hub to check (default: KOOPLA_HUB, .env.local, then localhost:7400)`, then `Docs koopla.dev/docs/cli/audit-verify`.

### 9.2 Intact

```text
$ npx koopla audit verify

✓ Verified 1204 entries on hub.local  the chain is intact

    head    #1204 · 2026-12-07 11:21:40
    hash    5e8848a1c0d2

Note the head somewhere else: a later check can show a rewrite against it
```

- **Spinner:** `Checking the audit log on hub.local`.
- **The result line:** `Verified` default fg, `1204 entries` bold, `on hub.local` default fg, two spaces, `the chain is intact` dim. `1 entry`. `hub.local` is the hub's `name`, as `rules apply` uses it.
- **The head** is a key-value block at indent 4 (OUTPUT.md §9.6). `head` is the `seq` and the local time. `hash` is its first 12 hex characters, in **bold**, because noting it is the one thing to act on. Times are local, `YYYY-MM-DD HH:MM:SS`.
- **The closing hint,** dim. ADR-0019 §3: the chain can't show a cut or a rewrite of the newest entries on its own. A head kept elsewhere can.
- **Exit 0.**

**Empty log:**

```text
✓ Nothing to verify  hub.local has no audit entries yet
```

Exit 0, with no head block and no hint.

### 9.3 Broken: `E-AUDIT-CHAIN-BROKEN`

On stderr, as the kit's error block with one group per break (OUTPUT.md §5):

```text

  ✕ The audit log on hub.local is broken in 3 places
    1204 entries checked. Something changed the hub's database outside the hub.

    Entry #42  aud_01KBXC3M8N9P0Q1R2S3T4V5W6X
    · changed after it was written
    · 2026-12-07 10:12:03 · rule.applied

    Entry #58  aud_01KBXD9T2V4W6Y8Z0A1B2C3D4E
    · the entry before it was rewritten, hash included
    · 2026-12-07 10:31:47 · token.revoked

    Entry #97  aud_01KBXF0G2H4J6K8M0N2P4Q6R8S
    · entries #95–#96 are missing
    · 2026-12-07 10:58:11 · contract.published

    Try
    · see the first one: http://localhost:7400/audit?q=aud_01KBXC3M8N9P0Q1R2S3T4V5W6X
    · compare with a copy kept outside the hub: your webhook's log, or a CSV export

  E-AUDIT-CHAIN-BROKEN · koopla.dev/docs/errors/audit-chain-broken
```

- **The headline** counts breaks: "broken in 1 place", "broken in 3 places". It counts `breaks` plus `more`.
- **Each group's title,** at indent 4: `Entry #42` bold, then two spaces and the id in default fg. The first item says what happened in default fg. The second is the time and action, dim.

| `problem`         | What happened                                                                                                          |
| ----------------- | ---------------------------------------------------------------------------------------------------------------------- |
| `entry_changed`   | `changed after it was written`                                                                                         |
| `link_broken`     | `the entry before it was rewritten, hash included`                                                                     |
| `entries_missing` | `entries #95–#96 are missing`, or `entry #95 is missing` for one. At the start of the log: `entries #1–#4 are missing` |

- **More than 100:** after the last group, at indent 4, dim: `… and 12 more · the hub lists the first 100`.
- **The first try** opens the page with that entry's id as the search, which lands with its Details open (§2). The URL is the hub's own, in blue. The second has no command: there is nothing to run, and the person needs to know where the proof lives (ADR-0019 §3).
- **Exit 1.** Nothing goes to stdout.
- **Catalogue summary** for `codes.ts`: "The hub's audit log has entries that were changed, rewritten or removed."

**Plain** uses the kit's group layout (OUTPUT.md §5), with the same words and local times as pretty:

```text
error The audit log on hub.local is broken in 3 places
      why: 1204 entries checked. Something changed the hub's database outside the hub.
      - Entry #42  aud_01KBXC3M8N9P0Q1R2S3T4V5W6X
        - changed after it was written
        - 2026-12-07 10:12:03 · rule.applied
      - Entry #58  aud_01KBXD9T2V4W6Y8Z0A1B2C3D4E
        - the entry before it was rewritten, hash included
        - 2026-12-07 10:31:47 · token.revoked
      - Entry #97  aud_01KBXF0G2H4J6K8M0N2P4Q6R8S
        - entries #95–#96 are missing
        - 2026-12-07 10:58:11 · contract.published
      try: see the first one: http://localhost:7400/audit?q=aud_01KBXC3M8N9P0Q1R2S3T4V5W6X
      try: compare with a copy kept outside the hub: your webhook's log, or a CSV export
      code: E-AUDIT-CHAIN-BROKEN  docs: https://koopla.dev/docs/errors/audit-chain-broken
```

JSON keeps the stored UTC times.

**JSON** (stdout), the same `Result` for intact and broken, as ADR-0019 §5 says, with the kit's fields:

```json
{
  "ok": false,
  "hub": "http://localhost:7400",
  "intact": false,
  "entries": 1204,
  "head": {
    "seq": 1204,
    "id": "aud_01KBY…",
    "at": "2026-12-07T11:21:40.002Z",
    "hash": "5e8848a1c0d2…"
  },
  "breaks": [
    {
      "problem": "entry_changed",
      "seq": 42,
      "id": "aud_01KBXC3M8N9P0Q1R2S3T4V5W6X",
      "at": "2026-12-07T10:12:03.114Z",
      "action": "rule.applied"
    },
    {
      "problem": "entries_missing",
      "seq": 97,
      "id": "aud_01KBXF0G2H4J6K8M0N2P4Q6R8S",
      "at": "2026-12-07T10:58:11.530Z",
      "action": "contract.published",
      "missing": { "from": 95, "to": 96 }
    }
  ],
  "more": 0,
  "error": {
    "code": "E-AUDIT-CHAIN-BROKEN",
    "message": "The audit log on hub.local is broken in 3 places",
    "why": "1204 entries checked. Something changed the hub's database outside the hub.",
    "try": [
      {
        "label": "see the first one",
        "command": "http://localhost:7400/audit?q=aud_01KBXC3M8N9P0Q1R2S3T4V5W6X"
      },
      {
        "label": "compare with a copy kept outside the hub: your webhook's log, or a CSV export"
      }
    ],
    "docs": "https://koopla.dev/docs/errors/audit-chain-broken"
  },
  "warnings": [],
  "next": []
}
```

The `hash` values are full in real output and shortened here, and the sample leaves out the third break. When intact, `ok` is `true`, `breaks` is `[]`, and there is no `error`.

### 9.4 Reused errors and warnings

`E-OPERATOR-TOKEN-MISSING`, `E-OPERATOR-TOKEN-INVALID`, `E-HUB-UNREACHABLE` (exit 3), `E-NOT-A-HUB`, `E-HUB-ERROR` and `W-PLAIN-HTTP` keep their copy from `specs/cli-rules.md`. Only the command named in their tries changes to `koopla audit verify`. A timeout after 60 s is `E-HUB-UNREACHABLE`'s timeout copy.

## 10. Keyboard and screen readers

**Tab order:** search → Export CSV → the side column (This week's Retry when shown, the switch, the field, its buttons, the status's Retry) → the actor chips → the filter row's chips and Clear filters → each entry's tag, Details, and inside open Details the app buttons, Show all and Copy → the footer's Retry.

- **The log** is an `ol` per day `section`, one `li` per entry, so a screen reader can count and skip. Not a listbox: nothing is selected.
- **An entry reads** "11:21, Hub paused rules … automatically, rule". The avatar is hidden. The tag's name, "Show only rule changes", contains its visible word (WCAG 2.5.3).
- **Each Details button** is named by its text and described by its entry's sentence (`aria-describedby`), so a list of buttons all called "Details" can still be told apart.
- **Headings:** h1 "Audit log", then h2s for This week, Stream to a webhook and each day.
- **No single-key shortcuts** (WCAG 2.1.4). Escape only clears the search and cancels an edited URL.
- **Focus never moves on its own,** except as §4 and §6 say: after removing a filter, and to the Endpoint field when the switch first shows it.

## 11. Light and dark, and WCAG 2.1 AA

- **No new colours.** The pairs this page uses were measured in BORG-403, BORG-404 or BORG-405:
  - `text.secondary`, `text.muted` and `text.subtle` on `bg.surface` and `bg.canvas`
  - `accent.fg` and `status.danger` on `bg.surface` and `bg.canvas`
  - `bg.canvas` on `text.primary`, the pressed chip
- **Non-text contrast (1.4.11):** the bar's Hub segment (`text.hint`) and the switch's off track against `bg.surface`. Measure both in the light theme. If either is under 3:1, use `text.subtle` for the segment and its swatch, and give the off track a 1px `border.hover` edge, and name it in the PR.
- **Colour never carries meaning alone:** a danger tag's entry says why in its sentence, and the failing webhook says "Can't deliver" in words beside its dot.
- **Targets:** chips, filter chips, text buttons in Details and the webhook card, and the switch are at least 24×24. **An entry's tag and its Details button keep the board's height** (the tag is about 19px), so the rows keep the board's pitch. They pass WCAG 2.2's 2.5.8 by its spacing exception: each sits 10px from the other and a whole row from the next entry's, and 2.1 AA sets no target size.
- **Motion:** under `prefers-reduced-motion`, `rise`, `beat` and the switch's slide are off. Final states always show.
- **axe** passes in both themes for every state in §8 and each webhook state.

## 12. Deviations from the artboard (the PR names these)

1. **"Operator"** for the operator token, with "OP" in the avatar. Members show by name, as the board's "Alex N." and "Mira K." do (§3.18).
2. **App ids,** not display names: spec 0.1 has none ("budget", not "Budget").
3. **The footer** drops "· kept for 90 days": entries are kept for good (ADR-0019 §9). It also says when the end is reached.
4. **Sentences** follow §3: no "for Scanner" on a pairing code, no "as a desktop app" on a pairing, and rule Details list ids, not each rule's change. A contract pause's reason names the contract, not the board's "breaks add_row" (§3.11).
5. **Kind and app filters:** the tag and Details' app names set them, and a filter row shows them.
6. **Every entry has Details,** ending with its number, id and hash.
7. **The webhook card:** a switch role, Start streaming, Save and Cancel, the status line and the failing state.
8. **The note** adds "Check the chain with `koopla audit verify`."
9. **Export** reads "Export filtered CSV" when filtered.
10. **Below 780px** the side cards come before the log, and they come first in the DOM at every width.
11. The empty, loading, error and no-match states the board doesn't have.

**Add to "Known issues in the canvas":** this PR adds the line for the Audit board.

## 13. What the PR needs for my review and QA

- **Screenshots beside `audit-log.png`,** in both themes at 1440px:
  - the board's state, with a `contract.published` entry open
  - one entry of each action in §3, with Details open
  - `/audit?actor=operator&kind=rule&app=shop`, with the filter row
  - a search with no match, the empty log, loading, error, and the end of the log
  - the webhook: off, the first-time field, live, sending, and failing with each `lastError.code`
  - a 63-character app id, and a `rule.applied` with 40 removed rules
  - a `detail` that can't be read
  - `link.created` (with and without `replaced`), `link.revoked` by the operator and by the link, and a link code's `token.code_created`
  - `replay.started`: one action, three actions, with the current rules, and `result` loading, delivered, failed again, mixed, running and couldn't load
- **At 760px:** the side cards above the log.
- **A keyboard log:** search → the switch → the field → a chip → a tag → Details → an app button → remove the filter chip, with focus noted at each step.
- **axe:** 0 violations on each screenshot.
- **The CLI:** pretty, plain and JSON snapshots for intact, empty, each problem, three breaks and `more`, beside §9's samples.

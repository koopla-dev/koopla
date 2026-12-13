# Site: the docs, the spec page and the changelog (BORG-416)

This spec extends three boards: **Site: Docs** (`source/Docs.dc.html`, `artboards/site/docs.png`), **Site: Spec** (`source/Spec.dc.html`, `artboards/site/spec.png`) and **Site: Changelog** (`source/Changelog.dc.html`, `artboards/site/changelog.png`). It also draws the pages that have no board: the schema reference, a CLI command, an error page, the search dialog and the 404. Those pages are built only from the three boards' patterns, so nothing on them is new to the canvas except where this spec says so.

The decisions are [ADR-0028](../../docs/adr/0028-docs-spec-and-changelog-pages.md) and the site package's [ADR-0027](../../docs/adr/0027-site-package-astro-tokens-demo-and-lighthouse.md): Astro, Markdown with directives, no UI framework, dark only, nothing sent and nothing stored. Section numbers like "ADR §3" in this spec mean ADR-0028 unless they say otherwise.

Token names are `tokens.json` paths, used through `@koopla/design/tailwind.css`. Sizes that aren't tokens go in `site/src/styles/theme.css`, each with a comment that names its board or this spec. Opacity suffixes are the `opacity.*` keys (`/55` is `opacity.55`).

**Rules that hold on every page:**

- **Every page reads in full without JavaScript** (ADR §8). Scripts add search, Copy, tabs, the "On this page" highlight and filters. Without them, those controls are hidden and nothing else is.
- **Every value comes from the tokens.** A colour that the boards use below 4.5:1 for text people need is swapped for the nearest token that passes, and §12 lists each swap.
- **The focus ring is the dashboard's:** `outline-2 outline-offset-2 outline-accent-fg` on `:focus-visible`. Inside a code block's header bar, which clips (`overflow: hidden`), the offset is `-2` so the ring draws inside the button.
- **Motion is only ever decoration.** Every animation sits inside `prefers-reduced-motion: no-preference`, and the resting style is the final state (ADR-0027 §5). Nothing on these pages loops.

**Non-goals:** a light theme, the landing page (BORG-415, `specs/site-landing.md`), email signup and page ratings (§11), and pages for features that don't exist yet (§12).

---

## 1. The shared frame

### 1.1 The header

The Docs, Spec and Changelog boards share one header, and the 404 uses it too. The landing page has its own header (Main board), so this is the `Header` component's docs variant.

```text
┌───────────────────────────────────────────────────────────────────────────────────────┐
│ ◎◎ koopla   Docs  Spec  Changelog  GitHub              [⌕ Search docs        ⌘K] [Get started] │
└───────────────────────────────────────────────────────────────────────────────────────┘
```

- **Frame:** `position: sticky; top: 0`, `bg.canvas` at `/EE` with `backdrop-blur` 10px (theme.css), 1px `border.pane` below. Inner row max 1360px, padding `14` `28`, gap `28`.
- **Logo** links to `/` with the accessible name "Koopla home". The SVG is `aria-hidden`.
- **Nav:** `<nav aria-label="Site">` with Docs, Spec, Changelog, GitHub, 14px, gap `24`. A link is `text.muted`, and `text.primary` on hover and for the current section. The current section has `aria-current="page"` on its exact index page (`/docs/`, `/spec/`, `/changelog/`) and `aria-current="true"` on pages under it. GitHub goes to `https://github.com/koopla-dev/koopla`.
- **Search trigger** (§7): a `<button>` drawn like the board's field. It is `hidden` in the HTML, and `search.ts` shows it.
- **Get started** goes to `/docs/quickstart/`: the board's accent button (`accent.default`, `text.on-accent`, 13px semibold, radius `9`, padding `8` `14`).
- **Skip link:** the first thing in `<body>` is "Skip to content", visually hidden until focused, then shown at the top left on `bg.raised` with a 1px `border.control` and radius `8`. It targets `<main id="content">`.

**Small screens.** At 760px and below, the nav wraps onto a second row under the logo, the search trigger shrinks to a 36×36px icon button with the accessible name "Search docs", and Get started stays.

### 1.2 Code blocks

One renderer draws every code block, in Markdown and in `CodeBlock` (ADR §3). Every block has the board's header bar, so Copy always has a place.

| Part         | Style                                                                                                                                     |
| ------------ | ----------------------------------------------------------------------------------------------------------------------------------------- |
| Box          | 1px `border.default`, radius `12`, `bg.inset`, `overflow: hidden`, margin-top `16`                                                        |
| Header bar   | `bg.surface`, 1px `border.row` below, padding `6` `8`, gap `2`                                                                            |
| Label or tab | Geist Mono 12px, padding `5` `10`, radius `7`. Selected or lone label: `text.primary` on `bg.control`. Other tabs: `text.subtle`, no fill |
| Copy         | Pushed right, Geist Mono 12px, padding `5` `8`, `text.subtle`; "Copied" in `accent.fg`                                                    |
| Code         | Padding `14` `16`, Geist Mono 13px, line-height `175`, `white-space: pre`, horizontal scroll. Colours come from ADR-0027's Shiki theme    |

**The label.** A block's `title="…"` is its label. A block without a title takes its language's name: `console` is "Terminal", `json` "JSON", `yaml` "YAML", `ts` "TypeScript", `js` "JavaScript", `py` "Python", `sh` "Shell", `text` "Text". A lone label is a `<span>`, not a button.

**Tabs.** Consecutive titled blocks are one tabbed block (ADR §3), with ADR-0027's `tabs.ts`:

- `role="tablist"` labelled by the first tab's text and "code", tabs as `<button role="tab" aria-selected>`, panels as `role="tabpanel"`. The board's `aria-pressed` becomes `aria-selected`. ← and → move and select, Home and End go to the ends, and the tablist is one Tab stop.
- Tab groups with the same labels switch together on the page. The choice lasts for this page view only.
- **Without JS**, every panel shows in order as its own block with its own label, and the tablist isn't rendered.

**The scroll region.** The code area is a scroll container, so it has `tabindex="0"`, `role="region"` and the accessible name "<label> code" (axe's `scrollable-region-focusable`). The build can't know which blocks overflow, so every block gets it.

**Terminal blocks** (`console`). The page hides `$ `, as the board does. A command line's first word is `accent.fg`, its flags `text.muted` and the rest `text.primary`. Output lines are `text.muted`, with a leading `✓` in `accent.fg`, `✕` in `status.danger` and `!` in `status.warning`, as `cli/OUTPUT.md` colours them. Each command line is announced as one: the hidden `$ ` stays in the DOM as visually hidden text so a screen reader still hears which lines are commands.

**Copy** (ADR-0027's `copy.ts`, copy text from `data-copy`, ADR §3). The states are the landing page's (landing spec §4.1), so Copy behaves the same everywhere on the site:

| State   | Visible text | Colour           | Announced (polite live region)                                       | Lasts  |
| ------- | ------------ | ---------------- | -------------------------------------------------------------------- | ------ |
| Ready   | Copy         | `text.subtle`    | nothing                                                              |        |
| Hover   | Copy         | `text.primary`   | nothing                                                              |        |
| Copied  | Copied       | `accent.fg`      | "Copied"                                                             | 1600ms |
| Refused | Select it    | `status.warning` | "Couldn't copy. The code is selected: press Ctrl+C, or ⌘C on a Mac." | 3000ms |

- The accessible name starts with the visible word (WCAG 2.5.3): "Copy code: rules/invoice-on-order.yaml". For a `console` block it says what it copies: "Copy command" or "Copy 2 commands". A `console` block with no command line has no Copy button.
- The button keeps its width when the word changes (`min-width` in theme.css, sized for "Can't copy", the longest word), so the bar doesn't jump. When the clipboard refuses, the block's code is selected. A "Copy link" on a schema page has nothing on the page to select: it reads "Can't copy" and announces "Couldn't copy the link."
- Without JS the button isn't shown. Without `navigator.clipboard` it shows and takes the Refused state, as on the landing page.
- A **Usage** block on a CLI page (§8) has no Copy: its `<folder>` placeholders aren't something to paste.

### 1.3 Prose

These are the board's values, for every Markdown page:

| Element                                         | Style                                                                                                                                                                                   |
| ----------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Paragraph                                       | 16px, line-height `170`, `text.muted`, margin-top `12` after a heading and `14` after a block                                                                                           |
| Lead (`description` front matter, under the h1) | 18px, line-height `160`, `text.muted`, margin-top `16`                                                                                                                                  |
| h2                                              | 24px semibold, letter-spacing `-20`, margin-top `48` (`56` for the last section, as "Next steps")                                                                                       |
| h3                                              | 18px semibold, letter-spacing `-10`, margin-top `32`                                                                                                                                    |
| Inline code                                     | Geist Mono, same size as the text around it, `text.primary`, no fill                                                                                                                    |
| Link in text                                    | `accent.default`, underlined, `accent.hover` on hover. Underlined so it never relies on colour (WCAG 1.4.1)                                                                             |
| Lists                                           | 16px, line-height `170`, `text.muted`, markers `text.subtle`, gap `6`                                                                                                                   |
| Tables                                          | The Spec board's field table (§3.3)                                                                                                                                                     |
| Headings' anchors                               | `scroll-padding-top` on `html` is the header's height plus `16`, so a linked heading never hides under the sticky header. Use only this one: a `scroll-margin-top` as well adds the two |

Strong text is `text.primary` semibold. Nothing truncates in prose: long words and URLs wrap with `overflow-wrap: anywhere` in paragraphs, list items and table cells.

### 1.4 Page titles

The `<title>` names the page first: "Quickstart · Koopla docs", "koopla rules apply · CLI · Koopla docs", "manifest-invalid · Errors · Koopla docs", "Koopla Manifest 0.1 · Koopla spec", "manifest.schema.json · Spec 0.1 · Koopla", "Changelog · Koopla", "Page not found · Koopla". Each page has one `h1` and `lang="en"`.

---

## 2. Docs pages (Site: Docs)

### 2.1 Layout

```text
┌ header ─────────────────────────────────────────────────────────────────────────────┐
├──────────────┬──────────────────────────────────────────────────┬──────────────────┤
│ GETTING      │ Getting started / Quickstart                     │ ON THIS PAGE     │
│ STARTED      │ Quickstart                              (h1, 44) │ ▌Before you start│
│ ▌Quickstart  │ Wire two apps together: …               (lead)   │  Run the hub     │
│  …           │ [ⓘ Before you start: …                        ]  │  …               │
│ REFERENCE    │ (1) Run the hub                                  │                  │
│  …           │ [code block]                                     │                  │
│ 240px        │ ≤ 760px                                          │ 210px, sticky    │
└──────────────┴──────────────────────────────────────────────────┴──────────────────┘
```

- Grid `240px minmax(0, 1fr) 210px`, gap `48`, max width 1360px, padding `0` `28` (theme.css: `--width-docs-nav`, `--width-docs-toc`, `--max-width-docs`). The article's max width is 760px.
- **1200px and wider:** three columns, as the board.
- **761px to 1199px:** "On this page" is not shown, and the grid is `240px minmax(0, 1fr)`. Nothing else changes.
- **760px and below:** one column. The sidebar becomes a `<details>` above the article (§2.3), so the page still works without JS.

### 2.2 The sidebar

- `<nav aria-label="Docs">` with padding `32` `0` `60`, groups `22` apart. It scrolls with the page, as on the board.
- **Group title:** a `<p>`, not a heading: Geist Mono 11px, letter-spacing `60`, `text.subtle`, uppercase in the source text (as the board writes it), margin-bottom `8`.
- **Items** sit on a 1px `border.default` line. Each is a link: padding `6` `12`, a 2px left edge, 14px `text.muted`. On hover: `bg.hover`, `text.primary`.
- **The current page** has `aria-current="page"`, the 2px edge in `accent.default`, `text.primary` and weight medium. On a CLI command or error page, the CLI or Errors item gets the same look with `aria-current="true"`.
- Labels wrap. There is no ellipsis anywhere in the sidebar.

**The nav for v0.1**, in `src/nav.ts` (ADR §3, §13):

| Group           | Pages                                            |
| --------------- | ------------------------------------------------ |
| GETTING STARTED | Introduction, Quickstart, Concepts               |
| GUIDES          | Web apps, Desktop apps, MCP servers              |
| REFERENCE       | Manifest, Rules, Contracts, CLI, Errors, Hub API |
| RUNNING KOOPLA  | Self-hosting, Security, Upgrading                |

- The board's Adapters and OS bridges are left out until their features exist (Later). Desktop apps came back with BORG-420, as the board has it.
- Contracts and Errors are new: `koopla test` and every error already link to them.
- "MCP servers" is added last, when #51 has merged (ADR §14). Until then the group holds Web apps alone.
- "Rules" covers rules and JSONata, as the issue names them. "Hub API" links to its own docs page, which points at spec §8 and the `hub-api` schema reference rather than repeating them.
- **Every entry is a real page.** If a page can't be written with real substance for v0.1, its entry goes, rather than shipping a stub.

### 2.3 The sidebar on small screens

At 760px and below the nav is a `<details>` between the header and the breadcrumb:

- **Summary:** a full-width row, height 44px, padding `0` `12`, 1px `border.control`, radius `9`, `bg.surface`, 14px: "Menu" in `text.subtle`, then the current page in `text.primary`, and a chevron (`aria-hidden`) that turns when open. The summary's accessible name is "Docs menu, current page: Quickstart".
- **Open:** the groups as in §2.2, inside the same box, with padding `12`.
- It is closed on load. Following a link loads a new page, so it closes by itself.

### 2.4 The article head

- **Breadcrumb:** `<nav aria-label="Breadcrumb">` with an `<ol>`. 13px. The group name is plain text in `text.subtle` (groups have no page), the `/` separator is `text.subtle` and `aria-hidden`, and the page is `text.secondary` with `aria-current="page"`. Pages under CLI and Errors have three parts: "Reference / CLI / rules apply", where "CLI" links to `/docs/cli/`.
- **h1:** 44px, line-height `105`, letter-spacing `-35`, semibold, margin-top `12`. It wraps; it never truncates.
- **Lead:** the page's `description`, as §1.3.

### 2.5 On this page

- `<nav aria-label="On this page">` in an `<aside>`, sticky at top 80px, padding `32` `0`, 13px. Title "ON THIS PAGE" as the sidebar's group titles, margin-bottom `10`.
- It lists the page's h2s, and its h3s indented by a further `12`. A page with more than 16 entries lists only its h2s.
- Items: padding `5` `12`, a 2px left edge on a 1px `border.default` line, `text.subtle`. Hover: `text.primary`.
- **The current section** (`toc.ts`) has the edge in `accent.default`, `text.primary` and `aria-current="location"`. It is the last heading whose top has passed 96px below the viewport top. Before any heading has passed that line, at the top of the page, it is the first entry, as both boards show. At the bottom of the page it is the last heading. Anchors use one offset, `scroll-padding-top` on `html` (§1.3), so a linked heading lands above the 96px line and is marked current. Clicking an item makes it current at once.
- If the list is taller than the viewport, it scrolls inside its own box (`max-height: calc(100dvh - 80px)`), and the current item is scrolled into view (`block: "nearest"`).
- **A page with no h2** shows no "On this page" at all. The column stays, so the article doesn't change width from page to page.
- **Without JS** it is a plain list of links with no current item.

### 2.6 The foot of the article

The board's "Was this page helpful?" goes (ADR §11). The row stays where it was: margin-top `56`, padding-top `20`, 1px `border.row` above, 13.5px, `space-between`, wrapping.

```text
──────────────────────────────────────────────────────────────────────────
Something wrong or unclear?  Report a problem          Edit this page on GitHub
```

- **Left:** "Something wrong or unclear?" in `text.muted`, then the link "Report a problem" in `text.primary`, underlined. Its accessible name is "Report a problem with this page".
  - It opens `https://github.com/koopla-dev/koopla/issues/new` with the title `Docs: <page title>` and the body `Page: <canonical URL>` and then `What's wrong or unclear:` on its own line, URL-encoded at build time. It opens in the same tab, like every other link.
- **Right:** "Edit this page on GitHub" in `text.muted`, `text.primary` on hover. It opens the page's source file at `main` in GitHub's editor (`/edit/main/<path>`). For a generated page it opens the prose file beside the catalogue: `content/docs/cli/<command>.md` or `content/errors/<slug>.md`.
- Both are links, never buttons, because neither does anything on this site.

### 2.7 States

| State                      | What shows                                                                                    |
| -------------------------- | --------------------------------------------------------------------------------------------- |
| Default                    | The board                                                                                     |
| No JS                      | No search trigger, no Copy, no tabs (every panel shows), no current item in "On this page"    |
| Long title or nav label    | Wraps. Nothing truncates                                                                      |
| Long code line             | The block scrolls sideways; the page never does (WCAG 1.4.10)                                 |
| A linked heading (`#hub`)  | It lands under the header, never behind it (`scroll-margin-top`), and "On this page" marks it |
| 320px wide, or 400% zoom   | One column. Only code blocks and tables scroll sideways                                       |
| A page under CLI or Errors | The sidebar marks CLI or Errors; the breadcrumb has three parts (§2.4)                        |

---

## 3. Directives: the closed set

ADR §3 leaves the set to this spec. It has six names. Anything else fails the build. Each has an HTML rendering and a Markdown rendering for the twin, `llms-full.txt` and the GitHub Release body (ADR §9).

| Directive                       | Kind            | Attributes            | On a board                             |
| ------------------------------- | --------------- | --------------------- | -------------------------------------- |
| `:::note[label]`                | container       | the label is optional | Docs: "Before you start"               |
| `:::tip[label]`                 | container       | the label is optional | Docs: the `.env.local` tip             |
| `:::warning[label]`             | container       | the label is optional | none: needed by Security, Self-hosting |
| `:::steps`                      | container       | none                  | Docs: the numbered h2s                 |
| `:::cards`                      | container       | none                  | Docs: "Next steps"                     |
| `::event[text]{…}`, `:::events` | leaf, container | §3.6                  | Docs: "Watch it run"; Changelog        |

Why `warning` joins the set: the docs have to say things like "the operator token can change every rule, so never put it in an app". `tip` is for advice and is drawn in the accent, so it can't carry a caution. `warning` is the same callout in `status.warning`. No other directive is added. Tabs come from titled code blocks (§1.2), and everything on the spec, CLI and error pages is generated, not written as directives.

### 3.1 Callouts: `note`, `tip`, `warning`

```md
:::note[Before you start]
Docker or the `koopla-hub` binary for the hub. Node 24 or later to run the `koopla` CLI, and Node 22 or later for `@koopla/sdk` in your apps.
:::
```

| Kind    | Icon (18px, `aria-hidden`) | Icon colour      | Border              | Fill               |
| ------- | -------------------------- | ---------------- | ------------------- | ------------------ |
| note    | the board's ⓘ              | `text.muted`     | `border.control`    | `bg.surface`       |
| tip     | the board's bulb           | `accent.default` | `accent.default/55` | `bg.accent-subtle` |
| warning | a triangle with `!`        | `status.warning` | `status.warning/55` | `bg.surface`       |

- The box: flex, gap `12`, padding `14` `16`, radius `12`, margin-top `28` when it follows the lead and `16` otherwise. Text 14px, line-height `160`, `text.secondary`. Inline code `text.primary`.
- **The label** is bold `text.primary`, followed by a colon, at the start of the first paragraph, as the board's "Before you start:". A callout without a label shows none, as the board's tip.
- **For screen readers** the box is `<div role="note">`. When there is no label, a visually hidden "Note:", "Tip:" or "Warning:" starts it, so the kind never relies on the icon or the colour.
- A callout holds paragraphs, lists and inline code. It does not hold code blocks, headings or another directive: the build fails on any of them, because a callout is a short aside.
- **Markdown:** `> **Before you start:** Docker or …`, or `> **Tip:** …` when there's no label.

### 3.2 Steps

```md
:::steps

## Run the hub

The hub is a single binary. …

## Add the SDK

:::
```

- Every h2 inside is a step, numbered from 1 in order. Text between steps belongs to the step above it. A `steps` block without an h2 fails the build, and so does a second `steps` block on one page.
- **The heading:** flex, gap `12`, centred. The number is a 28×28px box, radius `8`, `accent.default` fill, `text.on-accent`, Geist Mono 14px, centred. The box holds a visually hidden "Step " before the digit, so the heading reads "Step 1 Run the hub".
- **The id** is the heading text's slug without the number (`run-the-hub`), so adding a step never breaks a link to another. "On this page" lists the steps by their text, without numbers, as the board.
- An h3 inside a step is an ordinary h3.
- **Markdown:** `## 1. Run the hub`.

### 3.3 Cards

```md
:::cards

- [Manifest spec](/spec/) Every field an app can declare.
- [Rules and JSONata](/docs/rules/) Map an event's fields onto an action.
- [Contract tests](/docs/contracts/) Catch breaking changes in CI.

:::
```

- The content is one list. Each item is a link (the card's title) and then plain text (its description). Anything else fails the build. The build also fails on fewer than 2 or more than 6 cards.
- **Layout:** grid of 3 equal columns, gap `12`, margin-top `16`. At 760px and below, one column.
- **A card** is one `<a>`: padding `18`, 1px `border.default`, radius `12`, `text.primary`. The title 15px semibold, the description 13px, line-height `150`, `text.muted`, margin-top `6`. Hover: `bg.hover`, as the board's `.hov`. The whole card is the link, and its accessible name is the title and then the description.
- Cards are internal links only. An external URL fails the build.
- **Markdown:** a list, `- [Manifest spec](https://koopla.dev/spec/): Every field an app can declare.`

### 3.4 What the quickstart's cards are

The board's three: Manifest spec (`/spec/`), Desktop apps (`/docs/desktop-apps/`) and Contract tests (`/docs/contracts/`), with the board's copy. Until BORG-420 brought desktop apps, Rules and JSONata (`/docs/rules/`) stood in for Desktop apps.

### 3.5 Why no other directives

Each candidate was checked against the boards and the pages in the issue's scope:

- **Tabs** are titled code blocks (§1.2): a tab directive would let prose sit inside tabs, which the twin can't express.
- **Badges** (RFC 2119, breaking) are generated from the spec and the release files, never written by hand.
- **Usage, flags and error headers** are generated from the catalogues (§8, §9).
- **Images and diagrams.** None of the docs pages needs one for v0.1. The spec's one diagram is generated (§4.4).

### 3.6 Events

These draw what the hub's dashboard shows, as samples in prose. The Docs board has one call row. The Changelog board has a panel of two rows that shows a breaking change being caught.

```md
::event{time="11:42:07" on="shop.order.paid" call="invoicer.create_invoice" status="ok" ms="38"}

:::events
::event[Budget published contract v3.1.0 with 4 breaking changes]{kind="breaking" time="11:20"}
::event[Hub paused `invoice-to-budget` until it is fixed or pinned]{kind="paused" time="11:21"}
:::
```

| `kind`           | Attributes                                                      | Row                                                                                                                    |
| ---------------- | --------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| `call` (default) | `time`, `on`, `call`, `status` (`ok` or `failed`), `ms` when ok | `11:42:07  shop.order.paid → invoicer.create_invoice` and, pushed right, a pill: `✓ 38 ms` (ok) or `✕ failed` (failed) |
| `breaking`       | `time`; the label is the text                                   | `✕` in `status.danger`, the text, the time                                                                             |
| `paused`         | `time`; the label is the text                                   | `❚❚` in `text.muted`, the text, the time                                                                               |

- **A call row** (Docs board): flex, gap `14`, padding `12` `16`, 1px `border.default`, radius `12`, `bg.surface`, Geist Mono 12.5px, wrapping. The time `text.subtle`, the event `text.primary`, the arrow `text.subtle` (the board's `#4A4F5A` fails 4.5:1, §12), the action `text.muted`. The ok pill: padding `3` `8`, radius `6`, 1px `accent.default/55`, `accent.fg`. The failed pill: the same in `status.danger`.
- **A breaking or paused row** (Changelog board): flex, gap `12`, padding `10` `12`, radius `10`, 13px sans, the time in Geist Mono 12px `text.subtle` pushed right. Breaking: 1px `status.danger/55`, `bg.danger-subtle`. Paused: 1px `border.control`, no fill. Inline code in the text is Geist Mono.
- **`:::events`** holds only `::event` leaves (2 to 6). It is the board's panel: padding `18`, 1px `border.default`, radius `14`, `bg.surface`, rows `10` apart, margin-top `20`. A lone `::event` outside it is drawn bare, as on the Docs board.
- **For screen readers** each row is one sentence. The glyphs and the arrow are `aria-hidden`, with visually hidden words in their place: "11:42:07, shop.order.paid to invoicer.create_invoice, succeeded in 38 ms"; "11:20, breaking: Budget published contract v3.1.0 with 4 breaking changes"; "11:21, paused: Hub paused invoice-to-budget until it is fixed or pinned". A panel is a `<ul>` with `aria-label="Example events"`.
- **The times are illustrative.** They are plain text, never `<time>`, and never the build's clock.
- **Markdown:** a `text` code block with one line per row, as the CLI would print it: `11:42:07  shop.order.paid → invoicer.create_invoice  ✓ 38 ms`, `11:20  ✕ Budget published contract v3.1.0 with 4 breaking changes`, `11:21  ❚❚ Hub paused invoice-to-budget until it is fixed or pinned`.

### 3.7 The quickstart's Python tabs (BORG-422)

The board's quickstart has Python beside JavaScript: Python 3.11+ in "Before you start", a `pip` tab under "Add the SDK" and a Python tab beside TypeScript. v0.1 dropped them because there was no SDK (§12, item 2). [ADR-0033](../../docs/adr/0033-python-sdk-api-schemas-transports-packaging-and-init.md) brings the SDK and `examples/invoicer-py`, so they come back. The page keeps its v0.1 shape (two example apps, code from `examples/` by `file=`) and adds Python wherever the board has it. Only the parts that change are below; everything else on the page stays as it is.

**Before you start:**

> **Before you start:** Docker or the `koopla-hub` binary for the hub. Node 24 or later to run the `koopla` CLI, in Python apps too. In your apps, Node 22 or later for `@koopla/sdk`, or Python 3.11 or later for `koopla`.

The board's "Node 20+ or Python 3.11+ for your apps" keeps its Python half. The CLI is an npm package (ADR-0033 Consequences), so a Python reader needs to know about Node before they start, not at step 2.

**The intro:** `The apps on this page are the examples in the repo: a Next.js shop that publishes order.paid, and an invoicer whose create_invoice action bills the customer, in Express or in FastAPI. Neither knows about the other. One rule connects them.`

**Add the SDK**, in order:

1. The first paragraph's last sentence becomes `It reads Next.js (app router), Express, FastAPI and Flask apps.`
2. The install block gets the board's `pip` tab and a `uv` tab, after `npm` and `pnpm`:

   ```console title="pip"
   $ pip install koopla
   $ npx koopla init
   ```

   ```console title="uv"
   $ uv add koopla
   $ npx koopla init
   ```

   The board's pip tab runs `koopla init`. There is no `koopla` command on PyPI: `koopla` is the SDK, and the CLI is the npm package, so it's `npx koopla init`, as in the npm tab. `uv` is added because init adds the SDK with uv in a uv project (ADR-0033 §12), and a uv user shouldn't be told to use pip.

3. Under the install block, one paragraph for Python:

   > In a Python app, run init with the app's virtual environment active. It imports the app to read its routes and type hints, as uvicorn does, so the app's packages need to be installed. With pip, also add `koopla` to `requirements.txt`: pip doesn't record it.

4. The declaration block splits in two, so each app's code has its own group. `Then declare what the app can do. Each action and event gets a schema, which becomes the app's contract. The shop publishes an event:` and then `shop/src/koopla.ts` as a lone block. Then:

   > The invoicer serves an action. The repo has it twice, with one contract: in TypeScript for Express, and in Python for FastAPI, where init builds the schema from the type hints:

   and a tab group of `invoicer/src/koopla.ts` (`file="examples/invoicer/src/koopla.ts"`, as now) and `invoicer/actions.py` (`file="examples/invoicer-py/invoicer/actions.py"`).
   - **Why not the board's `TypeScript` and `Python` labels:** the page names each block after its file, so the reader knows where the code goes (§12, item 2), and the extensions already say the language. A third tab in the old group would mix "which app" with "which language".
   - The Python file's `# noqa` comment shows as it is, since `file=` copies the file. If the Engineer finds it distracting at the page's width, move it off the signature line in the example, not in the page.

5. The serving paragraph becomes `The hub sends calls to the path in koopla.json's transport.url, so one line serves them: a route file in Next.js, a handler mounted before express.json() in Express, a router in FastAPI and a blueprint in Flask:`. Its tab group gains two blocks after `src/server.ts`:

   ```py title="invoicer/main.py"
   from koopla.fastapi import router

   api.include_router(router(app))  # POST /koopla
   ```

   ```py title="app.py"
   from koopla.flask import blueprint

   flask_app.register_blueprint(blueprint(app))  # POST /koopla
   ```

   Excerpts, like `src/server.ts`: the FastAPI line is the one in `examples/invoicer-py/invoicer/main.py`.

6. The step's last paragraph: `The shop publishes the event when an order is paid, with await orderPaid.publish(payload). In Python it's order_paid.publish(payload), or await order_paid.apublish(payload) in async code. Web apps covers connecting, publishing and errors.`

**Watch it run:** after `Start both apps`, one sentence: `The Python SDK doesn't read .env.local, so start the FastAPI invoicer with it loaded: uvicorn invoicer.main:api --env-file .env.local.` uvicorn's `--env-file` needs `python-dotenv`. The Engineer runs the command as written against `examples/invoicer-py`, and adds `python-dotenv` to its dependencies if it fails.

**Labels and tabs:** `pip` and `uv` are titles, so §1.2's label rule is unchanged. The `console` blocks keep §1.2's terminal colours and Copy: "Copy 2 commands". The `py` blocks get ADR-0027's Shiki theme; the Engineer checks that Shiki's Python grammar is loaded, since no page used it before.

**Web apps** (`/docs/web-apps/`) gets a Python section in the same PR (ADR-0033 §15, commit 7). It's prose and code blocks in this spec's frame, with no new component:

- An h2 `Python apps` after `Tokens and .env.local` and before `Errors`, so the page's errors stay last. Its h3s: `Describe the app` (the `pip` and `uv` tabs above, what init finds in FastAPI and Flask, that it imports the app, and `--target`), `Declare actions and events` (`invoicer/actions.py` by `file=`, then input types from hints or `@app.action(name, Input)`), `Serve calls` (a tab group of `FastAPI`, `Flask` and `Django`, where Django's block shows a `POST` view that calls `app.serve`), `Publish events` (`publish` and `apublish`), and `Configuration` (the same `KOOPLA_*` variables, and no `.env` files).
- The page's description becomes `Add Koopla to a web app with @koopla/sdk, or koopla in Python. Describe the app, declare its actions and events, serve the hub's calls and publish events.`
- The h3s appear in "On this page" under `Python apps`, as any h3 does (§2.5).

---

## 4. The spec page (Site: Spec)

### 4.1 Layout

- Grid `250px minmax(0, 1fr)`, gap `64`, max width 1240px, padding `0` `28`. The article's max width is 820px, padding `40` `0` `100`.
- **At 760px and below:** one column. The contents become a `<details>` above the article, as the docs sidebar (§2.3), with the summary "Contents" and the current section.

### 4.2 The head

Everything here is parsed from the README's header line (ADR §4).

```text
SPECIFICATION                                                   (Geist Mono 12, accent.fg)
Koopla Manifest                                                 (h1, 52)
[Draft] [version 0.1] [Apache-2.0]  Last updated 7 December 2026     Edit on GitHub  JSON Schema ↓
```

- **Eyebrow:** "SPECIFICATION", Geist Mono 12px, letter-spacing `60`, `accent.fg`.
- **h1:** the README's title, 52px, line-height `100`, letter-spacing `-40`, semibold, margin-top `12`.
- **The badge row:** margin-top `20`, gap `8`, wrapping, 12.5px.
  - **Status:** a pill, padding `4` `10`, radius `pill`, weight medium. "Draft" is `status.warning` on `status.warning/22`. Any other status is `text.secondary` with a 1px `border.tag`, like the other pills.
  - **Version:** "version 0.1", Geist Mono, a 1px `border.tag` pill, `text.secondary`. When the site has more than one spec version, this pill is the version menu (§4.7).
  - **Licence:** a 1px `border.tag` pill, `text.secondary`.
  - **Date:** "Last updated 7 December 2026" in `text.subtle`, in a `<time datetime="2026-12-07">`.
  - **Links**, pushed right, gap `14`, `text.muted`, hover `text.primary`: "Edit on GitHub" (`spec/README.md` at `main`) for the draft, or "View on GitHub" (at the release tag) for a frozen version; and "JSON Schema ↓", which downloads `manifest.schema.json` (`download` attribute). Its accessible name is "Download manifest.schema.json". At 760px and below the links wrap onto their own line.
- **The lead** is the README's first paragraph: 18px, line-height `165`, `text.secondary`, margin-top `28`.
- **The RFC 2119 paragraph** is the board's quote: margin-top `16`, padding `14` `16`, a 2px left border in `border.tag`, 14px, line-height `160`, `text.muted`. Its keywords are Geist Mono `text.primary` with no badge, because there they're being named, not used. It is the paragraph whose link goes to RFC 2119, and the build fails if the README has none.

### 4.3 Sections

- **h2:** 28px, letter-spacing `-25`, semibold, margin-top `56`. The section number (`1`, `A`) is a separate span: Geist Mono 18px, `text.subtle`, margin-right `12`. Its id is GitHub's slug (ADR §4), so `#6-versioning-and-compatibility` works on GitHub and on the site.
- **h3:** 20px semibold, letter-spacing `-20`, margin-top `36`.
- **Prose:** 16px, line-height `170`, `text.muted`. Lists as in §1.3.
- **RFC 2119 keywords** used in the text (a `<strong>` that is only MUST, MUST NOT, SHOULD, SHOULD NOT or MAY) become the board's badge: Geist Mono 13px, padding `1` `6`, radius `5`, `bg.control`, `text.primary`. The element stays `<strong>`, so a screen reader still hears the stress.
- **Lists whose items each start with a keyword** ("**MUST** declare an `input` …") are drawn as the board's §3 list: no marker, flex, gap `12`, 15px, line-height `160`, `text.secondary`, the badge 12px with padding `2` `7`. Other lists are ordinary.
- **Tables** are the board's field table:
  - The box: 1px `border.default`, radius `12`, margin-top `18`. Inside, the table has `min-width: 620px` and the box scrolls sideways. The box is a focusable region (`tabindex="0"`, `role="region"`) named after the section's heading: "Document structure, table".
  - **Header row:** `bg.surface`, Geist Mono 11px, letter-spacing `50`, uppercase, `text.subtle`, padding `10` `16`.
  - **Rows:** padding `11` `16`, 1px `border.divider` between, 14px, baseline-aligned. A cell that is only inline code is Geist Mono 13px `text.primary`. A column whose header is "Type" is Geist Mono 12.5px `status.info`. A cell that is exactly "yes" or "no" in a column headed "Required" is 12.5px, `text.primary` or `text.subtle`. Other cells `text.muted`, line-height `150`.
  - The column widths come from the browser. Only the board's manifest table has fixed widths, and the generic table doesn't copy them.
- **Code blocks** and their tabs are §1.2. The README's §7 blocks get titles (Request, Response, Error), so they become the board's tabs (ADR §4).

### 4.4 The overview diagram

The README's one `mermaid` block (ADR §4) becomes the board's three boxes:

- An `<ol aria-label="How a manifest reaches the hub">` with one `<li>` per node. Each box: padding `16`, 1px `border.control`, radius `12`, centred. The label 14px semibold `text.primary`, the second line Geist Mono 12px `text.muted`, margin-top `4`.
- **The highlighted node** is the one with Mermaid's class syntax, `hub["…"]:::accent`: 1px `accent.default` and `bg.accent-subtle`. The README adds `:::accent` to the hub node; GitHub ignores an undefined class. Any other class fails the build.
- **Connectors** between boxes are a 2px dashed line in `accent.default` (the board's 12px dash pattern), 40px wide, `aria-hidden`. They don't move: the board's `march` loop goes (§12).
- **At 760px and below** the boxes stack, and each connector turns vertical, 24px tall.

### 4.5 The compatibility table

README §6's "Change | Kind" table, whose second column holds only `breaking · major` and `safe · minor`, gets the board's treatment.

- It stays a `<table>`, without visible column headers (they are visually hidden: "Change", "Kind"). The box: 1px `border.default`, radius `12`, margin-top `12`. Rows: padding `12` `16`, 1px `border.divider` between, 14.5px `text.secondary`, the badge pushed right.
- **The badge:** Geist Mono 12px, padding `3` `9`, radius `6`. Breaking: `status.danger` on `status.danger/22`. Safe: `accent.fg` on `accent.default/1F`.
- **The chips** above it, margin-top `18`, gap `6`: All changes, Breaking, Safe. `filter.ts`'s `aria-pressed` buttons in a `role="group"` named "Show changes". A chip: padding `5` `12`, radius `pill`, 12.5px. Unpressed: 1px `border.tag`, `text.muted`. Pressed: no border, `text.on-accent` on `text.primary` (All), `status.danger` (Breaking) or `accent.default` (Safe).
- Pressing a chip hides the other rows, and a polite live region says "Showing 8 breaking changes" or "Showing all 15 changes".
- **Without JS** the chips are hidden and every row shows. The rows don't animate in (§12).
- The build fails if the table's Kind column holds any other value, so a new kind needs a decision here first.

### 4.6 Contents

- `<nav aria-label="Specification contents">`, sticky at top 80px, padding `40` `0`, 13.5px, items gap `2`. Title "CONTENTS", as the docs sidebar's group titles, margin-bottom `10`.
- One item per h2, in order, generated. The label is the heading's full text: "Versioning and compatibility", not the board's "Versioning". Short labels would be a second, hand-kept list.
- An item: flex, gap `10`, padding `6` `10`, radius `8`. The number Geist Mono, 18px wide, `text.subtle` (the board's `#4A4F5A` fails, §12). The label `text.muted`.
- **The current section** (`toc.ts`, as §2.5): `bg.hover`, `text.primary`, the number in `accent.fg`, `aria-current="location"`.
- Its own scroll when taller than the viewport, as §2.5.

### 4.7 Versions

There is one version today. This is how the page behaves once there are two:

- **The version menu:** the version pill becomes a `<details>`. Its summary reads "version 0.2" and a chevron, and its accessible name is "Spec version 0.2, choose another". Open, it is a list of links, newest first, each with its status: "0.2 · Draft", "0.1 · Final". The current one has `aria-current="page"` and a `✓`. Panel: `bg.raised`, 1px `border.control`, radius `12`, padding `6`, `shadow.popover`. It is a plain `<details>`, so it needs no script. Build it when the second version arrives, not for v0.1.
- **An older version** has a banner under the header row and above the eyebrow: a note callout (§3.1) with the label "Older version" and the text "This is spec 0.1. The current version is 0.2." with a link to `/spec/`.
- **The draft, when a stable version exists:** the same banner with the label "Draft" and "This draft can still change. The current version is 0.1."

### 4.8 States

| State                                 | What shows                                                                                  |
| ------------------------------------- | ------------------------------------------------------------------------------------------- |
| Default                               | The board, with the real README's nine sections and appendix                                |
| No JS                                 | No search, no Copy, every tab's block, every compatibility row, no current item in Contents |
| A link to `x.schema.json#/$defs/Name` | Goes to the reference page's anchor (§5)                                                    |
| A long section (§8 The hub's API)     | No folding. Contents stays sticky with its own scroll                                       |
| An older or draft version             | §4.7's banner                                                                               |

---

## 5. The schema reference (no board)

`/spec/<version>/schemas/<name>/`, one page per schema (ADR §4). It uses the spec page's layout, head style, tables and code blocks.

```text
┌ header ───────────────────────────────────────────────────────────────────────────┐
├──────────────────────┬────────────────────────────────────────────────────────────┤
│ SCHEMAS              │ SPECIFICATION 0.1 · SCHEMA                                 │
│  manifest            │ manifest.schema.json                       (h1, mono 34)   │
│  call                │ The manifest an app publishes. §2 of the spec.            │
│  …                   │ $id https://koopla.dev/spec/0.1/manifest.schema.json [Copy]│
│ DEFINITIONS          │ Download ↓   Back to the spec                              │
│ ▌Root                │                                                            │
│  action              │ Root                                          (h2)        │
│  event               │ [json: the root, with "$defs": { … 23 definitions below }] │
│  …                   │                                                            │
│                      │ action                       #/$defs/action  Copy link    │
│                      │ An action other apps may call.                             │
│                      │ Used by  Root · actionMap                                  │
│                      │ [json]                                                     │
└──────────────────────┴────────────────────────────────────────────────────────────┘
```

### 5.1 The head

- **Eyebrow:** "SPECIFICATION 0.1 · SCHEMA", as the spec page's eyebrow. "SPECIFICATION 0.1" links to `/spec/0.1/`.
- **h1:** the file name, Geist Mono 34px, letter-spacing `-20`, semibold, `text.primary`, `overflow-wrap: anywhere`.
- **Lead:** the schema's root `title` and `description` when present, 16px `text.muted`, then "Described in §2 of the spec." linking to the README section that links to this schema (the first one, found at build time). When the schema has neither, only the link line shows.
- **The `$id` row:** "`$id`" in `text.subtle` 13px, the URL in Geist Mono 13px `text.secondary`, and a Copy button (§1.2's states, accessible name "Copy $id"). The URL is text, not a link: it is the page's own JSON.
- **Links:** "Download ↓" (the published file, `download`, accessible name "Download manifest.schema.json") and "Back to the spec" (`/spec/<version>/#a-json-schema-for-manifests`), 13px `text.muted`, gap `14`.

### 5.2 The sidebar

- `<nav aria-label="Schema reference">`, sticky, own scroll as §2.5, 13.5px.
- **SCHEMAS:** the version's five schemas as links (`manifest`, `call`, `event`, `rule`, `hub-api`), the spec Contents' item style without numbers. The current one has `aria-current="page"` and the Contents' current look.
- **DEFINITIONS:** "Root", then every `$defs` name in file order (ADR §4), Geist Mono 13px, `overflow-wrap: anywhere`. `toc.ts` marks the current one.
- `hub-api` has about 100 definitions. The list is long and scrolls; search (§7) finds a name faster, and that's enough for v0.1.
- **At 760px and below:** a `<details>` with the summary "Definitions", as §4.1.

### 5.3 A definition

- `<section>` with the id `/$defs/<name>` (ADR §4: the fragment is the JSON Pointer), `scroll-margin-top` as §1.3. Sections are `48` apart.
- **h2:** the name, Geist Mono 20px semibold. On the same line, pushed right: the pointer `#/$defs/<name>` in Geist Mono 12px `text.subtle`, then "Copy link", a text button in 12px `text.subtle` that copies the absolute URL with the fragment (§1.2's states; accessible name "Copy link to <name>").
- **Description:** the `description`, 15px `text.muted`, line-height `165`, as plain text. When there is none, nothing shows: no placeholder.
- **Used by:** 13px, "Used by" in `text.subtle`, then links to each definition (or "Root") that `$ref`s this one, comma-separated, in file order. From another schema: "rule.schema.json › mapping". A definition nobody references shows no line.
- **The JSON:** a code block (§1.2), label "JSON", the definition's value pretty-printed with two spaces. Every `$ref` value is a link: `accent.default`, always underlined (1px, offset 2px), because the strings around it are `accent.fg` too and colour alone can't tell them apart. A local `$ref` goes to the anchor on this page; one into another schema goes to that schema's page and anchor. Copy copies the definition's JSON.
- **The current definition:** when the fragment targets a section (`:target`), its h2 gets a 2px `accent.default` left edge with padding-left `12`. No animation.

### 5.4 Root

- The first section, "Root", has the id `/`, the JSON Pointer of the whole document, so `#/` lands on it like any other pointer.
- Its JSON shows the schema without the definitions' bodies: `"$defs": { … }` stays as one line, followed by a comment line in `text.subtle`: `// 23 definitions below`. Copy on the root copies the **whole file**, and its accessible name says so: "Copy the whole schema".

### 5.5 States

| State                           | What shows                                                                                           |
| ------------------------------- | ---------------------------------------------------------------------------------------------------- |
| Default                         | §5.1 to §5.4                                                                                         |
| A schema with no `$defs`        | Root only; DEFINITIONS lists only "Root"                                                             |
| A very long definition          | Shown whole. The code block scrolls sideways, never vertically                                       |
| A long name                     | Wraps in the sidebar and the h2                                                                      |
| A fragment that matches nothing | The page shows from the top; no error. The output test already fails on such a link in our own pages |
| An older version                | §4.7's banner                                                                                        |
| No JS                           | No Copy, no current item in the sidebar. Everything else is static HTML                              |

---

## 6. The changelog (Site: Changelog)

### 6.1 Layout and the head

- One column, max width 1040px, padding `64` `28` `100`.
- **The head row:** `space-between`, aligned to the bottom, gap `24`, wrapping.
  - **h1** "Changelog", 56px, line-height `100`, letter-spacing `-45`, semibold.
  - **Lead** "New in the hub, CLI, SDKs and spec.", 18px `text.muted`, margin-top `14`.
- **Follow** (the Subscribe replacement, §11): see §6.6.
- **Chips**, margin-top `36` (§6.4).
- **"Coming next"**, margin-top `36` (§6.5).
- **Releases**, margin-top `24`, newest first (§6.2).

### 6.2 A release

```text
───────────────────────────────────────────────────────────────────────────────
v0.2.0              Rules from folders
7 January 2027      Rules are now applied from a folder …
[Latest] [Breaking]
                    ┌ BREAKING CHANGES ─────────────────────────────────────────┐
                    │ [cli]  `koopla rules apply` takes the folder, not a file  #52 │
                    │        Migrate: Pass `rules/` instead of each file.       │
                    └───────────────────────────────────────────────────────────┘
                    ADDED
                    [hub]  Contract checks on every publish …                #45
                    CHANGED
                    [cli]  `koopla rules apply` takes the folder …  breaking  #52
```

- `<section>` with the id `v0-2-0` (the board's anchor), `aria-labelledby` both the version and the title. Grid `190px minmax(0, 1fr)`, gap `32`, padding `36` `0`, 1px `border.pane` above.
- **The version column**, sticky at top 90px:
  - The version: "v0.2.0", Geist Mono 15px `text.primary`. It is a link to its own anchor (`#v0-2-0`), so a release can be shared, with no underline until hover.
  - The date: 13px `text.subtle`, margin-top `6`, `<time datetime="2027-01-07">`, written "7 January 2027".
  - **Latest:** the newest release only. A pill, margin-top `10`, padding `3` `9`, radius `pill`, `accent.default`, `text.on-accent`, 11.5px semibold.
  - **Breaking:** any release with a breaking change (§6.3). The same pill shape in `status.danger` on `status.danger/22`, next to Latest with gap `6`.
- **h2:** the title, 26px, letter-spacing `-25`, semibold.
- **The summary:** the body's Markdown, 16px, line-height `165`, `text.muted`, margin-top `10`. It may hold the docs' directives, such as the board's `:::events` panel.
- **Groups**, in this order, each only when it has items: ADDED, CHANGED, DEPRECATED, REMOVED, FIXED, SECURITY. The group title: Geist Mono 11.5px, letter-spacing `60`, `text.subtle`, margin `22` `0` `8`. It is an h3, so a screen reader can jump between groups.
- **A change:** a `<li>`, flex, gap `12`, baseline, 15px, line-height `155`, `text.secondary`.
  - The area tag: 64px wide, Geist Mono 11.5px, padding `1` `0`, centred, radius `5`, 1px `border.tag`, `text.muted`. It reads `hub`, `cli`, `sdk` or `spec`.
  - The text, with inline Markdown (code in Geist Mono `text.primary`).
  - The PR, when present: "#45" in 13px `text.subtle`, margin-left `8`, linking to the pull request on GitHub, accessible name "Pull request 45".

### 6.3 Breaking changes (ADR §5)

A breaking change shows in three places. Colour never carries it alone: each place says "breaking" in words.

1. **The marker:** the Breaking pill in the version column (§6.2).
2. **The box**, after the summary and before ADDED:
   - Margin-top `20`, padding `16` `20`, radius `12`, 1px `status.danger/55`, `bg.danger-subtle`.
   - The title: "BREAKING CHANGES", an h3 in the group-title style, but in `status.danger` (8.1:1).
   - Each change: the area tag and text as §6.2, in `text.secondary`. Under it, indented to the text's start (76px): "Migrate:" in `text.primary` semibold 14px, then the `migrate` line in 14px `text.muted`, line-height `155`, margin-top `4`. Changes are `12` apart.
3. **The badge** on the same change in its usual group: "breaking", after the text, margin-left `8`, Geist Mono 11.5px, padding `1` `6`, radius `5`, `status.danger` on `status.danger/22`. It comes before the PR number.

**The feed and the GitHub Release** (`release-notes`) list breaking changes first in the same words:

```md
## Breaking changes

- **cli:** `koopla rules apply` takes the folder, not a file (#52)
  Migrate: Pass `rules/` instead of each file.

## Added

- **hub:** Contract checks on every publish, with automatic rule pausing (#45)

## Changed

- **cli:** `koopla rules apply` takes the folder, not a file (breaking, #52)
```

The RSS item's description is the same Markdown, rendered to HTML, after the summary.

### 6.4 The area filter

- `filter.ts` (ADR §8): All, Hub, CLI, SDKs, Spec as `aria-pressed` buttons in a `role="group"` named "Filter changes by area". The chip style is the board's: padding `6` `14`, radius `pill`, 13px. Unpressed: 1px `border.tag`, `text.muted`. Pressed: `text.on-accent` on `text.primary`. Gap `6`, wrapping.
- **Pressing a chip** shows only that area's changes, in the groups and in the breaking box. A group with nothing left is hidden, and so is the box. A release with nothing left keeps its version column, title and summary, and shows "No CLI changes in this release." in 14px `text.subtle`, margin-top `18` (the board's state). "SDKs" maps to `sdk`.
- The summary, including any `:::events` panel, always shows. It describes the release, not one area. (The board hides its panel for non-hub filters; §12.)
- A polite live region says "Showing CLI changes: 7 in 3 releases" or "Showing all changes".
- The choice lasts for the page view. It is not put in the URL or in storage.
- **Without JS** the chips are hidden and every change shows.

### 6.5 Coming next

From `src/data/next.yaml` (ADR §5). Not shown when the file is absent.

- The board's card: margin-top `36`, padding `22` `24`, 1px dashed `border.tag`, radius `16`, flex, gap `24`, wrapping, centred.
- **Left** (flex 1, min 260px): "COMING NEXT · v0.2" in Geist Mono 12px, letter-spacing `50`, `text.subtle`; the title 20px semibold, letter-spacing `-20`, margin-top `8`; the summary 14.5px, line-height `160`, `text.muted`, margin-top `6`. The title is an h2, so the releases' h2s follow it in the outline.
- **Right** (min 240px): a `<ul>` of items, `10` apart. Each: the label 12.5px `text.secondary` and the percentage Geist Mono `text.subtle`, `space-between`; under them, margin-top `5`, a 4px bar, radius `2`, `bg.control`, with the fill in `accent.default`.
- **For screen readers** each item reads "Local daemon, about 70% done". The bar is `aria-hidden`, since the text already says it. It isn't a `progressbar`: it's an estimate, not a measurement.
- The fill's `growX` entrance runs only under `no-preference`, and the fill rests at its width.
- More than 5 items: the file fails the schema. A long label wraps.

### 6.6 Follow, instead of Subscribe (ADR §11)

```text
                                        [RSS feed]  [Releases on GitHub ↗]
                                        For email, watch the repo on GitHub and choose Releases.
```

- Two links, gap `8`, drawn as the board's RSS button: height 38px, padding `0` `12`, 1px `border.control`, radius `9`, 13px `text.muted`, `text.primary` on hover.
  - **"RSS feed"** links to `/changelog/rss.xml`. The page's `<head>` also has `<link rel="alternate" type="application/rss+xml" title="Koopla changelog" href="/changelog/rss.xml">`.
  - **"Releases on GitHub"** links to `https://github.com/koopla-dev/koopla/releases`. The `↗` is `aria-hidden`, and the link's accessible name is "Releases on GitHub".
- **Under them**, right-aligned, margin-top `8`, 13px `text.subtle`: "For email, watch the repo on GitHub and choose Releases." GitHub sends the email, so the site still stores nothing.
- No accent button: the accent stays for "Get started", and nothing here is a primary action.
- At 760px and below, the links and the line sit under the lead, left-aligned.

### 6.7 States

| State                                        | What shows                                                                                                                                                                                                                                                                           |
| -------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Default                                      | The board, with the real releases (ADR §13: the board's v0.0.7 to v0.0.9 are sample data)                                                                                                                                                                                            |
| **No releases yet** (main before 0.1.0)      | The head, the follow links and "Coming next" if present. Then, where releases go: "No releases yet." 18px `text.primary`, and under it "The first, v0.1.0, is on its way. Follow it with the RSS feed or on GitHub." in 15px `text.muted`. No chips. The feed is valid with no items |
| A release with a breaking change             | §6.3                                                                                                                                                                                                                                                                                 |
| A release with no changes of the chosen area | "No CLI changes in this release." (§6.4)                                                                                                                                                                                                                                             |
| Many changes (40 in one release)             | All shown. No folding                                                                                                                                                                                                                                                                |
| Long text, long title                        | Wraps                                                                                                                                                                                                                                                                                |
| No `next.yaml`                               | No card                                                                                                                                                                                                                                                                              |
| No JS                                        | No chips; everything shows                                                                                                                                                                                                                                                           |
| 760px and below                              | The version column sits above the content, not sticky, with the pills on one line                                                                                                                                                                                                    |

---

## 7. The search dialog (no board)

Pagefind through `search.ts`, loaded on first open (ADR §7). It looks like the site, not like Pagefind's UI.

### 7.1 The trigger

- The header's field from the board, as a `<button>`: height 36px, padding `0` `10`, 1px `border.field`, radius `9`, `bg.surface`, gap `8`. Inside: the search icon (14px, `aria-hidden`), "Search docs" in 13px `text.subtle`, 180px wide, and the shortcut in a `<kbd>`: Geist Mono 11px, padding `2` `6`, 1px `border.control`, radius `5`, `text.subtle`.
- The shortcut reads "⌘K" on Apple platforms and "Ctrl K" elsewhere, set by `search.ts` (it is the script that shows the button, so the text is never wrong). The button has `aria-keyshortcuts="Meta+K Control+K /"` and the accessible name "Search docs".
- `hidden` in the HTML; `search.ts` shows it. Hover: `border.hover`.
- `search.ts` may start loading Pagefind when the pointer enters the button or it gets focus, so the first open feels instant. Nothing loads on a page where nobody goes near it.

### 7.2 Opening and closing

- **Opens on:** a click on the trigger; ⌘K or Ctrl+K anywhere, even in a field; `/` when focus isn't in a text field, a `<select>` or a `contenteditable`.
- **It is a modal `<dialog>`** opened with `showModal()`, so the page behind is inert and focus stays inside. It has `aria-label="Search docs"`. Focus goes to the input. The query of the last search in this page view is kept, selected, so typing replaces it.
- **Closes on:** Escape; a click on the backdrop; the Esc button; following a result. Focus goes back to the trigger, or to the heading a same-page result points at.
- ⌘K or Ctrl+K while open closes it.

### 7.3 Layout

```text
┌──────────────────────────────────────────────────────────────┐
│ ⌕  manifest inv|                                       [Esc] │ 52px
├──────────────────────────────────────────────────────────────┤
│ DOCS                                                         │
│ ▌Manifest is invalid                                         │ ← active
│   Errors › What to try                                       │
│   …koopla.json fails the spec's checks: the <manifest> …     │
│  Manifest                                                    │
│   Reference › Checking a manifest                            │
│ SPEC                                                         │
│  Koopla Manifest 0.1 › 2. Document structure                 │
│ CHANGELOG                                                    │
│  v0.1.0 First public preview                                 │
├──────────────────────────────────────────────────────────────┤
│ ↑↓ move   ↵ open   esc close                     7 results  │
└──────────────────────────────────────────────────────────────┘
```

- **The dialog:** width `min(640px, 100vw - 32px)` (`--width-search` in theme.css), max height 70dvh, 12dvh from the top, `bg.raised`, 1px `border.control`, radius `14`, `shadow.popover`, no padding. The backdrop: `base.black/66`.
- **The input row:** height 52px, padding `0` `16`, gap `10`, 1px `border.divider` below. The icon 16px `text.subtle`. The input: 16px (no zoom on iOS), `text.primary`, no border of its own, and the standard focus ring with offset `-2` so it draws inside the row, and padding `0` `8` so the text never touches the ring. Placeholder "Search docs, spec and changelog" in `text.subtle` (4.9:1). "Esc" is a `<button>` styled as the trigger's `<kbd>`, accessible name "Close search (Esc)": it contains the visible word, as WCAG 2.5.3 asks.
- **The results:** a scrolling `role="listbox"`, padding `8`.
  - **A group label** for each section that has results, in order Docs, Spec, Changelog (Pagefind's `data-pagefind-filter`, ADR §7): Geist Mono 11px, letter-spacing `60`, uppercase, `text.subtle`, padding `10` `12` `6`. Each group is `role="group"` with `aria-labelledby` its label. CLI and error pages are in Docs.
  - **An option**, `role="option"`: padding `10` `12`, radius `8`. Line 1: the page title, 14px medium `text.primary`. Line 2: where it is, 12.5px `text.muted`: "Errors › What to try", the page's group or section and then the heading the hit is under. Line 3: the excerpt, 13px `text.muted`, line-height `150`, two lines at most (`line-clamp: 2`). Pagefind's `<mark>`s are `accent.fg` with no fill.
  - **The active option:** `bg.hover` and a 2px `accent.default` left edge, `aria-selected="true"`. The pointer moving over an option makes it active.
  - **Per page:** the page's best hit is one option; up to 2 more of its headings follow as smaller options (line 1 only, `text.secondary`, indented `12`). At most 20 options in all, ranked as Pagefind ranks them within each group.
- **The footer:** padding `8` `12`, 1px `border.divider` above, 12px `text.subtle`: the keys as `<kbd>`s ("↑↓ move", "↵ open", "esc close") on the left, `aria-hidden` because the dialog's description says the same; the count on the right ("7 results", "20 of 43 results. Add a word to narrow them.").
- **At 760px and below:** the dialog fills the screen (inset `0`, radius `0`, max height 100dvh), the Esc button becomes a text button "Cancel" in 14px `text.muted`, whose accessible name is its text with no `aria-label`, and the key hints are not shown.

### 7.4 Keyboard and screen readers

The WAI-ARIA combobox with listbox pattern (ADR §7):

- The input: `role="combobox"`, `aria-autocomplete="list"`, `aria-controls` the listbox, `aria-expanded` true when it has options, `aria-activedescendant` the active option. Its description (`aria-describedby`, visually hidden): "Use up and down to move through results, Enter to open."
- **↓ and ↑** move the active option and wrap at the ends. The active option scrolls into view (`block: "nearest"`). Focus stays in the input the whole time, so typing never stops.
- **Enter** opens the active option. The first option is active whenever results change. Enter with no options does nothing.
- **Escape** closes the dialog. **Tab** moves between the input, the Esc button and, in the error state, Retry, and wraps inside the dialog.
- **Opening a result** navigates to its URL with the heading's fragment. If it's on the current page, the dialog closes, the page scrolls to the heading, and the heading gets focus (`tabindex="-1"`).
- **A live region** in the dialog (polite, visually hidden) says the outcome once the results settle: "7 results", "No results for manifest inv", "Loading search", "Search couldn't load". It doesn't speak on every key press: it waits for the 120ms debounce.

### 7.5 States

| State                     | When                                            | What shows                                                                                                                                                                                                                                                                                               |
| ------------------------- | ----------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Empty query**           | On open with no query, or the query is cleared  | A group "START HERE" with four fixed options: Quickstart, Manifest spec (`/spec/`), CLI reference, Error codes. Each has line 1 only. The footer shows no count. The site keeps no history (ADR-0027 §6), so there is no "Recent"                                                                        |
| **Loading**               | Pagefind hasn't loaded yet and there is a query | After 300ms (the dashboard's loading delay), one row in place of the results: a 14px spinner (`aria-hidden`, still under reduced motion: a static ring) and "Loading search…" in 13px `text.muted`. Before 300ms, nothing changes, so a fast load never flashes                                          |
| **Typing**                | The query changes                               | Searches 120ms after the last key. The previous results stay until the new ones arrive, so the list never blanks between keys                                                                                                                                                                            |
| **Results**               | Pagefind returns hits                           | §7.3                                                                                                                                                                                                                                                                                                     |
| **Many results**          | More than 20 options                            | The first 20; the footer says "20 of 43 results. Add a word to narrow them." There is no results page                                                                                                                                                                                                    |
| **No results**            | Pagefind returns none                           | Padding `24` `16`: "No results for “manifest inv”." in 14px `text.primary`, then 13px `text.muted`: "Try a command (rules apply), an error code (manifest-invalid) or a schema name (ManifestSummary)." with links under it to the CLI reference and Error codes                                         |
| **Index failed**          | `import()` or a search call throws              | Padding `24` `16`: "Search couldn't load." 14px `text.primary`, then "Check your connection, then try again." 13px `text.muted`, and a **Retry** button (secondary: 1px `border.control`, radius `8`, height 30px, 13px `text.primary`). Retry loads again and repeats the query. The input stays usable |
| **Odd queries**           | Only spaces, or very long                       | Trimmed; only spaces is the empty state. The input takes at most 200 characters (`maxlength`)                                                                                                                                                                                                            |
| **On an older spec page** | Reading `/spec/0.1/` when 0.2 exists            | Results come from the newest spec only (ADR §7), as everywhere. No special state                                                                                                                                                                                                                         |

---

## 8. CLI pages (no board)

Both are docs pages (§2) with generated parts from `koopla/reference` (ADR §6). The sidebar marks "CLI".

### 8.1 A command: `/docs/cli/<command>/`

```text
Reference / CLI / rules apply
koopla rules apply                                         (h1, Geist Mono 34)
Check rules against the hub's apps, then apply them.      (lead: the registry's summary)

┌ Usage ────────────────────────────────────────────────┐
│ koopla rules apply <folder> [flags]                   │
└───────────────────────────────────────────────────────┘
Output  [text] [json]

## Arguments
┌ ARGUMENT ── REQUIRED ── DESCRIPTION ───────────────────┐
│ folder       yes         The folder of rule files       │
└─────────────────────────────────────────────────────────┘
## Flags
┌ FLAG ───────────── DESCRIPTION ───────────────────────┐
│ --hub <url>          The hub's address. Default: …     │
│ --dry-run            Check and show the plan only       │
└─────────────────────────────────────────────────────────┘
▸ Global flags (5)

## Examples                     ← from content/docs/cli/rules-apply.md
## What it prints
```

- **h1:** "koopla " and the command path, Geist Mono 34px, letter-spacing `-20`, semibold. The lead is the registry's `summary`.
- **Usage:** a code block (§1.2) with the label "Usage" and no Copy. The line is `koopla rules apply <folder> [flags]`, `koopla` in `accent.fg`, placeholders in `text.muted`, the rest `text.primary`, exactly as `commandHelp` prints it.
- **Output:** "Output" in 13px `text.subtle`, then one area-tag-style chip (§6.2) per format the command takes. Not shown when it takes only text.
- **Arguments** and **Flags** are h2s with the spec table (§4.3). The Flags table's first column is the flag with its short form and value (`-n, --dry-run`, `--hub <url>`), Geist Mono 13px `text.primary`; the description is the flag's help line, and a default, when there is one, ends it: "Default: `http://localhost:7400`". A command with no arguments has no Arguments section; one with no flags of its own has no Flags table.
- **Global flags:** a `<details>` under Flags, its summary "Global flags (5)" in 14px `text.muted` with a chevron, open showing the same table. It's closed by default so each page leads with its own flags.
- **The prose** from `content/docs/cli/<command>.md` follows, as ordinary h2 sections. It should have "Examples" and "What it prints"; the content test only requires the file (ADR §6).
- "On this page" lists Usage (the block has the id `usage`), Arguments, Flags and the prose's h2s.

### 8.2 The index: `/docs/cli/`

- h1 "CLI reference". Lead: "Every `koopla` command. Run `koopla <command> --help` for the same in your terminal."
- An install block (a `console` code block from the quickstart's own install command, so they can't differ).
- One h2 per help group, in `koopla --help` order: Start, Rules, Contracts, Hub. Under each, a `<dl>`-like list as `--help` prints it: the command (Geist Mono 14px, a link to its page) and its summary (14px `text.muted`), in a grid of `200px minmax(0, 1fr)`, gap `8` `24`. At 760px and below the summary goes under the command.
- An h2 "Global flags" with the flags table.

---

## 9. Error pages (no board)

### 9.1 One page: `/docs/errors/<slug>/`

```text
Reference / Errors / manifest-invalid
[Error]  E-MANIFEST-INVALID   manifest_invalid
Manifest is invalid                                           (h1, 44)
koopla.json isn't JSON, or fails the spec's checks.           (lead)

┌ CODE ────────────────── KIND ─── SENT BY ──── EXIT / HTTP ── ┐
│ E-MANIFEST-INVALID       Error    CLI          exit 1         │
│ manifest_invalid         Error    Hub, SDK     HTTP 422       │
└───────────────────────────────────────────────────────────────┘

## Why it happens
## What to try
```

- **The h1** is the body's `title` front matter: a short, plain-language name in sentence case ("Manifest is invalid"). The content collection requires it, so the page is never titled with a code alone.
- **Above the h1**, margin-bottom `12`: a kind pill and the codes. The pill is the spec's status pill shape: "Error" in `status.danger` on `status.danger/22`, or "Warning" in `status.warning` on `status.warning/22`. A page whose codes mix both shows both pills. The codes: Geist Mono 13px `text.secondary`, gap `12`.
- **The lead** is the first code's catalogue summary.
- **The facts table** (§4.3's style), generated: Code (Geist Mono `text.primary`), Kind, Sent by ("CLI", "Hub", "SDK", "Hub, SDK"), and "Exit / HTTP" ("exit 1", "HTTP 422"). Each row has the code as its id (`#E-MANIFEST-INVALID`, `#manifest_invalid`), so a link can point at one code.
- **The body** from `content/errors/<slug>.md`: h2 "Why it happens" and h2 "What to try", which may hold code blocks and callouts. The content test fails without the file (ADR §6); this spec asks for both headings, and the Engineer may make the content test check them.
- "Edit this page on GitHub" opens the body file (§2.6).

### 9.2 The index: `/docs/errors/`

- h1 "Error and warning codes". Lead: "Every code the CLI prints and the hub and SDK send. Each one links here."
- Two h2s: "CLI" (the `E-` and `W-` codes) and "Hub and SDK" (the problem codes). Each a table (§4.3's style): Code (a link to its page and row, Geist Mono), Kind (the pill, smaller: padding `1` `6`, 11.5px), Summary. Sorted by code.
- About 55 and 40 rows. No folding, no filter: search finds a code, and the table is one scroll.

---

## 10. The 404 (no board)

`404.astro` builds `404.html` (ADR-0027 §3). One page serves every missing URL, so it can't know which one was asked for at build time.

```text
┌ header (§1.1) ──────────────────────────────────────────────────────┐
│                                                                     │
│                 404                         (Geist Mono 12, accent.fg) │
│                 This page doesn't exist      (h1, 44)               │
│                 The link may be old, or the address mistyped.       │
│                 [⌕ Search the docs]                                 │
│                 Docs  ·  Quickstart  ·  Spec  ·  Changelog          │
│                                                                     │
└─────────────────────────────────────────────────────────────────────┘
```

- One column, max width 560px, centred, padding `100` `28`.
- **Eyebrow** "404", the spec eyebrow's style. **h1** "This page doesn't exist", the docs h1 style. **Text** "The link may be old, or the address mistyped." 18px `text.muted`, margin-top `16`.
- **"Search the docs"** opens the dialog (§7). It's the secondary button style (§7.5's Retry, height 38px, 14px), margin-top `28`, `hidden` until `search.ts` shows it.
- **Links**, margin-top `20`, 14px, underlined `accent.default`, separated by `·` in `text.subtle` (`aria-hidden`): Docs, Quickstart, Spec, Changelog.
- `<title>` "Page not found · Koopla". It isn't indexed by Pagefind and has `<meta name="robots" content="noindex">`.
- **No-JS** shows the same page without the search button.

---

## 11. Feedback and Subscribe, replaced (ADR §11)

| Board                                 | Becomes                                                                                              | Spec |
| ------------------------------------- | ---------------------------------------------------------------------------------------------------- | ---- |
| Docs: "Was this page helpful? Yes No" | "Something wrong or unclear? Report a problem", a link that opens a GitHub issue for the page        | §2.6 |
| Changelog: email field and Subscribe  | "RSS feed" and "Releases on GitHub", with "For email, watch the repo on GitHub and choose Releases." | §6.6 |

Neither sends anything from the site or stores anything in the browser. If the owner later picks a service for email or ratings, it's a new issue and a board change.

---

## 12. Where the build differs from the boards

The build PR adds each of these to "Known issues in the canvas" in `design/README.md` (ADR §13), and they're fixed on the canvas at its next edit.

**Content (ADR §13):**

1. **Docs nav:** no Adapters or OS bridges (Desktop apps since BORG-420); Contracts and Errors added; MCP servers when #51 merges (§2.2).
2. **Quickstart:** "Before you start" says Node 24+ for the CLI and Node 22+ for the SDK (BORG-495), and Python 3.11+ for the SDK (BORG-422). The `pip` tab runs `npx koopla init`, not `koopla init`, and a `uv` tab joins it; the code tabs are named after their files, not `TypeScript` and `Python` (§3.7). "Add the SDK" shows the line that serves calls; Docker and binary commands use BORG-418's names, not `koopla/hub:0.1`; the cards are the board's since BORG-420 (§3.4). Code comes from `examples/` (`file=`), so it may differ from the board's sample.
3. **Spec:** the `koopla.yaml` tab goes (`E-MANIFEST-YAML`). The page renders the real README, so it has nine sections and appendix A, and §6's table has 15 rows, not 7.
4. **Changelog:** the board's v0.0.7 to v0.0.9 are sample data. The page starts at the first real release, and shows §6.7's empty state until then.
5. **Feedback and Subscribe:** §11.

**Accessibility and states (this spec):**

6. **Contrast.** The board's `#4A4F5A` (`text.disabled`, 2.4:1 on `bg.canvas`) carries text in three places: the spec Contents' numbers, the breadcrumb's `/` and the event row's `→`. Each becomes `text.subtle` (5.2:1).
7. **Code tabs** use `aria-selected` in a tablist, not `aria-pressed` buttons (§1.2).
8. **The search field** is a button that opens a dialog, not an input in the header (§7.1). It shows "Ctrl K" off Apple platforms.
9. **Motion.** The overview's connectors don't march; the compatibility rows and releases don't `rise` in on filter or load. The Coming next bars grow only under `no-preference`. Nothing on these pages loops, so they need no pause control.
10. **The changelog's summary panel** stays visible under every area filter (§6.4); the board hides it for non-hub areas.
11. **Copy on terminal blocks** copies only the commands (ADR §3); the board copies the output too.
12. **The spec Contents** use each heading's full text ("Versioning and compatibility"), not the board's short labels.
13. **Breaking changes** in a release get the marker, the box and the badge (§6.3). No board shows a breaking release yet: add one to the Changelog board.
14. **New pages**: the schema reference, a CLI command, an error page, the search dialog and the 404 have no boards. Add boards for them from §5, §7, §8, §9 and §10.

**Settled in BORG-495, visible on the spec page:** the board's appendix A shows `npx koopla validate koopla.json`, and the CLI has no `validate` command ("Known issues in the canvas" lists it for the board). 0.1 won't add one, so the README's appendix A checks a manifest with a JSON Schema validator and the CLI's `init`, `pair` and `test` instead, and `test:dist` fails when any page shows a `koopla` command the CLI's registry doesn't have.

---

## 13. Accessibility checklist (WCAG 2.1 AA)

Lighthouse's accessibility audit (axe) must score 95 on the four URLs, and 100 is the target (ADR-0027 §9). These are the parts axe can't check:

- **Landmarks:** `header`, `nav` (Site, Docs or Contents, Breadcrumb, On this page), `main#content`. Each `nav` has a distinct label.
- **Headings:** one h1. Steps, sections, releases and definitions are h2s; groups, sub-sections and the breaking box are h3s. No level is skipped.
- **Keyboard:** everything works with the keyboard alone, in reading order: skip link, header, sidebar, article, "On this page". The only shortcuts are ⌘K, Ctrl+K and `/` (§7.2); `/` never fires in a field (WCAG 2.1.4).
- **Focus** is always visible (the rules at the top of this spec), and never hidden under the sticky header: `scroll-padding-top` on `html` keeps every focused element and target heading clear of it (§1.3).
- **Names:** every icon-only control has a name (§1.1, §7.1). Copy's name starts with "Copy" (2.5.3). Links named the same go to the same place.
- **Status messages** (4.1.3): Copy, filters and search results are announced through polite live regions, and never move focus.
- **Colour** never carries meaning alone: breaking, keywords, current items, kinds and callouts all have words (1.4.1). Every text pair in §14 passes 4.5:1, and the field and focus-ring boundaries pass 3:1 (1.4.11).
- **Reflow** at 320px and **text spacing**: no fixed heights on text containers; pills and buttons grow with their text.
- **Motion:** §12 item 9.

---

## 14. New colour pairings

Add these to `design/test/themes.test.ts`'s contrast table (ADR §10). Measured in the dark theme, which is the site's only theme. If the table needs a light value for a pair, the Engineer adds the matching light pair too, since the dashboard may reuse them.

| Text             | On                                         | Ratio | Where                                     |
| ---------------- | ------------------------------------------ | ----- | ----------------------------------------- |
| `text.primary`   | `bg.control`                               | 14.4  | RFC 2119 keyword badge, selected code tab |
| `status.danger`  | `status.danger/22` over `bg.canvas`        | 7.1   | `breaking · major`, Breaking pill, badge  |
| `status.danger`  | `status.danger/22` over `bg.danger-subtle` | 6.5   | the breaking badge inside the box         |
| `accent.fg`      | `accent.default/1F` over `bg.canvas`       | 11.9  | `safe · minor`                            |
| `status.warning` | `status.warning/22` over `bg.canvas`       | 9.5   | Draft pill, Warning pill                  |
| `status.danger`  | `bg.danger-subtle`                         | 8.1   | "BREAKING CHANGES" title                  |
| `text.muted`     | `bg.danger-subtle`                         | 7.2   | migrate line                              |
| `text.secondary` | `bg.accent-subtle`                         | 11.7  | tip callout                               |
| `text.subtle`    | `bg.raised`                                | 4.9   | search placeholder, group labels, footer  |
| `text.muted`     | `bg.hover`                                 | 6.9   | active search option's lines 2 and 3      |
| `text.subtle`    | `bg.surface`                               | 5.0   | Copy, tabs, `<kbd>`                       |
| `text.on-accent` | `accent.default`                           | 15.3  | step numbers, Latest                      |
| `text.on-accent` | `status.danger`                            | 8.6   | pressed Breaking chip                     |
| `border.field`   | `bg.surface` (non-text, 3:1)               | 3.2   | search trigger                            |

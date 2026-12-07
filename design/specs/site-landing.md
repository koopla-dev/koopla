# Site: the koopla.dev landing page (BORG-415)

The Main artboard (`source/Main.dc.html`, `artboards/site/landing.png`, 1440 wide) is the target for layout, spacing, type, colour and copy. This spec covers what the board leaves open, and what [ADR-0027](../../docs/adr/0027-site-package-astro-tokens-demo-and-lighthouse.md) §13 leaves to the Designer:

- the breaking change the issue asks for, added to the terminal as more steps (§7)
- the reduced-motion final state, and the pause control for looping motion (§6, §12)
- what the hub graph does on small screens (§5)
- the line-number contrast (§7.6)
- the footer's "Hub dashboard" link, and the links to pages BORG-416 hasn't built yet (§3)
- the states the board doesn't draw, keyboard use and WCAG 2.1 AA (§12 to §14)

Token names are `tokens.json` paths, used through `@koopla/design/tailwind.css`. Sizes that aren't tokens go in `site/src/styles/theme.css` (ADR-0027 §4), each naming this spec or the Main artboard. The canvas's values are already tokens wherever this spec doesn't name one.

**Two rules for the whole page:**

1. **Say only what works.** Where the board's copy claims something v0.1 doesn't ship, the copy changes. This is the same rule as the README spec (BORG-417, `specs/readme.md` §2.3), so the site and the README say the same thing.
2. **The HTML is the final state** (ADR-0027 §5). Motion is decoration on top of a page that's complete without it.

---

## 1. What changes from the board, and why

| Where                    | Board                                                        | Build                                                                              | Why                                                                                                                                                            |
| ------------------------ | ------------------------------------------------------------ | ---------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Hero install command     | `$ npx koopla init`                                          | `$ npm i -D koopla`                                                                | Installs the CLI first, as the README does (README spec §2.3). The package is `koopla` since ADR-0029 §10 renamed `@koopla/cli`. Installed, `npx koopla` works |
| Header and footer links  | Docs, Spec, Changelog to their artboards                     | GitHub until BORG-416 lands (§3)                                                   | ADR-0027 §3                                                                                                                                                    |
| Footer                   | "Hub dashboard"                                              | removed                                                                            | Every hub serves its own dashboard. A public site has no dashboard to link to (§3)                                                                             |
| "Get started" (×2)       | `#start`, the closing section                                | the quickstart                                                                     | `#start` only offers "Read the quickstart". One hop fewer                                                                                                      |
| Graph, a traced app      | other chips at `opacity: .42`                                | other chips in `text.subtle`, dot `border.hover`                                   | 42 % opacity drops their names to about 2.6:1. They're still buttons people press (§5.3)                                                                       |
| Graph below 1024 px      | scales down until 760 px, then hides                         | hides below 1024 px                                                                | At 760 px its `cqw` text is 8.7 px (§5.4)                                                                                                                      |
| Terminal                 | `init` and `pair`, then a prompt                             | `init`, `pair`, `rules apply`, a commit, then `koopla test` failing                | The issue: "two apps being connected by a rule, then a breaking change being caught" (§7)                                                                      |
| Terminal lines           | the board's own wording                                      | the CLI's wording, per its specs                                                   | ADR-0027 §7. `✓ paired as invoicer` and `● online` aren't lines the CLI prints (§7.2)                                                                          |
| `koopla.json` tab        | shorthand manifest                                           | the example's own manifest, cut                                                    | The shorthand fails the spec (Known issues). ADR-0027 §7                                                                                                       |
| Rule tab                 | `rules/invoice.yaml`, with `backoff`                         | `rules/invoice-on-order.yaml`, the example's file                                  | The real file. ADR-0027 §7                                                                                                                                     |
| `koopla test` tab        | `$ koopla test`, three `✓` lines in an older shape           | the CLI's no-change output for invoicer 1.2.0                                      | `specs/cli-test.md` §4.1                                                                                                                                       |
| Code line numbers        | `#4A4F5A` text, 2.3:1                                        | the same colour, drawn by CSS counters and hidden from assistive tech              | §7.6                                                                                                                                                           |
| Pause control            | none                                                         | "Pause animations", under the graph                                                | WCAG 2.2.2 (§6)                                                                                                                                                |
| Describe card            | `actions create_invoice · void_invoice`                      | `actions create_invoice`                                                           | The invoicer has one action                                                                                                                                    |
| Trust card               | `✓ 3 passed · contract v1.2.0`; "one-click replay"           | `✓ No changes · 2 passed · 0.4s`; "one-click replay in the dashboard"              | A real summary line. The issue asks the page to cover the dashboard; the board has no section for it, so the Trust card names it                               |
| Works with               | "Web and desktop today."                                     | "Web apps today, desktop apps in v0.2." and a tag on each card                     | Desktop apps are v0.2; adapters and OS bridges later (README spec Roadmap)                                                                                     |
| Open source: packages    | `koopla-dev/spec`, `…/hub`, `…/sdk-*`, `…/adapters`, `…/cli` | `spec/`, `hub/`, `sdk-js/`, `cli/`, `examples/`                                    | One repo with folders (Known issues). No Python, Go or .NET SDK, and no `adapters/`, yet                                                                       |
| Open source: command     | `docker run -p 7400:7400 koopla/hub`                         | `docker run -p 127.0.0.1:7400:7400 ghcr.io/koopla-dev/hub:0.1`, with a Copy button | The image BORG-418 publishes. Bound to localhost, as the README does: the board's `-p` exposes the hub to every network                                        |
| "freeze →" pill, stacked | `→`                                                          | `↓` when the cards stack                                                           | The arrow points at the next card                                                                                                                              |

Package names and the image name follow BORG-473 and BORG-418 (ADR-0027 §7). If either changes `koopla` (the CLI, `@koopla/cli` until ADR-0029 §10) or `ghcr.io/koopla-dev/hub`, the page changes with it.

## 2. Page structure

```text
<a> Skip to content                       visually hidden until focused
<header>   logo · <nav aria-label="Main"> · Star on GitHub · Get started
<main id="main">
  <section id="top">           hero, graph, pause control, ticker       h1
  <section id="workflow">      The workflow: terminal and code tabs     h2
  <section id="how">           Describe. Wire. Trust. + Works with      h2, h3
  <section id="agents">        Prototype with an agent                  h2
  <section id="open-source">   Self-host it                             h2
  <section id="start">         Wire your first two apps together        h2
</main>
<footer>   koopla.dev · <nav aria-label="Footer"> · Open source, made in Germany
```

- **Ids.** The board's `#spec` on the workflow section becomes `#workflow`: "spec" is about to be a page (`/spec/`), and nothing links to `#spec`. `#agents` is new, so every section has one. `#how`, `#open-source` and `#start` stay.
- **Headings.** One `h1`. Each section's heading is an `h2`; "Works with what you already have" and the three card titles are `h3`. No level is skipped.
- **Eyebrows** ("THE WORKFLOW", "HOW IT WORKS", "AI TO EXPLORE, KOOPLA TO SHIP", "OPEN SOURCE") are `<p>` above their `h2`, written in sentence case in the source and uppercased by CSS, so screen readers don't spell them out.
- **The `<title>`:** `Koopla: your apps describe themselves. You decide what runs.` The meta description is the hero's paragraph (§4). `lang="en"`, `<meta name="theme-color">` is `bg.canvas`, and the favicon is the logo's two rings as SVG, in `public/`.
- **The skip link** is the kit's: `bg.raised`, `text.primary`, the focus ring, top-left at 16 px when focused.

## 3. Header, footer and links

### 3.1 Header

The board's centred header: a three-column grid, logo left, nav centred, buttons right, max width 1200, padding 20 × 32. It doesn't stick.

**Below 760 px,** two rows, with the page's side padding at 20 px:

- Row 1: the logo left, "Get started" right. "Star on GitHub" hides: it doesn't fit beside them at 320 px, and the closing section and the footer link to GitHub.
- Row 2: the nav, centred, gap 20. Its four links fit in one row at 320 px; if a larger text size makes them wrap, they wrap centred.

No menu button: four links don't need one.

### 3.2 Footer

The board's footer, with four links: Docs, Spec, GitHub, Changelog. **"Hub dashboard" is removed.** A hub's dashboard is served by that hub, so a public site has no address for it, and the page already says where it lives (the Trust card, §8). Below 760 px the footer stacks: the logo, the links (wrapping, gap 20), then "Open source, made in Germany", each left-aligned.

### 3.3 Where every link goes

| Link                                     | Target until BORG-416 lands                                         | After         |
| ---------------------------------------- | ------------------------------------------------------------------- | ------------- |
| Docs (header, footer)                    | `https://github.com/koopla-dev/koopla/blob/main/examples/README.md` | `/docs/`      |
| Spec (header, footer), "Read the spec →" | `https://github.com/koopla-dev/koopla/blob/main/spec/README.md`     | `/spec/`      |
| Changelog (header, footer)               | `https://github.com/koopla-dev/koopla/releases`                     | `/changelog/` |
| "Get started" (header, hero)             | the quickstart: `…/examples/README.md#quickstart`                   | `/docs/`      |
| "Read the quickstart"                    | the quickstart                                                      | `/docs/`      |
| "Star on GitHub", GitHub                 | `https://github.com/koopla-dev/koopla`                              | the same      |
| How it works                             | `#how`                                                              | the same      |
| The `v0.1` pill                          | `#open-source`                                                      | the same      |
| The logo (header)                        | `/`                                                                 | the same      |

- Outbound links open in the same tab, with no icon. Their text says where they go.
- The board's link colours are the base style: `accent.default`, `accent.hover` on hover. Nav links are `text.muted`, `text.primary` on hover, as on the board.

## 4. Hero

The board's hero, top to bottom: the pill, the `h1`, the paragraph, the command and two buttons, the graph, the pause control, the ticker.

- **The pill** reads `v0.1` and `Open source · AGPL hub, MIT SDKs →`. The `→` is `aria-hidden`.
- **The `h1`** is the board's two lines, with `<br>` between them and the second in `text.subtle` (5.2:1, large text).
- **The paragraph** is the board's: "Koopla is an open-source hub that wires your web and desktop apps together. MCP-style self-description, without AI deciding what runs." It is the owner's pitch and names the product's scope; "Works with" (§8.2) says what ships when.

### 4.1 The install command

The board's command box, `bg.raised`, `border.control`, radius 12, mono 15 px:

```text
$ npm i -D koopla  │ Copy
```

- `$` is `accent.default` and `aria-hidden`; the command is a `<code>` in `text.primary`; selecting it with the mouse gets only the command.
- **The Copy button** is the board's "Copy" label after the divider, made a real `<button>` the full height of the box (at least 44 px), with the accessible name "Copy install command". The rest of the box is no longer a button: the command is text you can select.
- **Copied:** the label reads "Copied" in `accent.default` for 1.6 s (the board's), and a polite live region says "Copied". The accessible name doesn't change.
- **Can't copy** (no clipboard access, or `writeText` rejects): the label reads "Select it" in `status.warning` for 3 s, the command is selected, and the live region says "Couldn't copy. The command is selected: press Ctrl+C, or ⌘C on a Mac."
- **Without JavaScript** the Copy button is `hidden` and the divider with it; the command stays, selectable. `copy.ts` shows the button.
- The same component, at mono 14 px, is the Open source section's command (§10).

### 4.2 Buttons

"Get started" (primary, accent fill, `text.on-accent`, 15.3:1) and "Read the spec →" (ghost). They wrap centred below the command when the row is too narrow, as on the board.

## 5. The hub graph

### 5.1 What it is to assistive tech

The wires, the hub and its rings are one `aria-hidden` drawing. The eight app chips are a `role="group"` labelled "Example apps on a hub", in the board's order (left column top to bottom, then right). Each chip is a `<button aria-pressed>` whose name is its two lines: "Invoicer web app".

### 5.2 Trace

The board's behaviour, with the hint line as a polite live region (`trace.ts`, ADR-0027 §5):

| State            | Pressed chip                                                         | Other chips                                                     | Wires                                             | Hint                                               |
| ---------------- | -------------------------------------------------------------------- | --------------------------------------------------------------- | ------------------------------------------------- | -------------------------------------------------- |
| None (default)   | —                                                                    | the board's chip                                                | all flowing                                       | `Click an app to trace its wires`                  |
| Tracing Invoicer | `bg.accent-selected`, border `accent.default`, `aria-pressed="true"` | name and kind `text.subtle`, dot `border.hover`, no halo (§5.3) | its own wire at 1.1 s, the others at `opacity.08` | `Tracing Invoicer · click again to show all wires` |

- Pressing another chip moves the trace to it. Pressing the traced chip, or **Escape** while focus is in the group, clears it.
- Without JavaScript the chips render `disabled`, so they're skipped by Tab and do nothing, and the hint line is `hidden`. `trace.ts` enables both.

### 5.3 Dimmed chips keep their contrast

The board dims untraced chips to `opacity: .42`, which puts their names at about 2.6:1. They're still buttons someone may press next, so they dim by colour instead: name and kind in `text.subtle` (4.9:1 on `bg.raised`), the dot in `border.hover` with no halo, the border unchanged. The pressed chip's accent border and dot carry the state, and `aria-pressed` says it.

### 5.4 Sizes and small screens

- **From 1024 px:** the board's drawing, scaled by its container (`cqw`, ADR-0027 §4). Text has floors, so it stays readable at 1024 px, where `1cqw` is 9.6 px: chip names `max(13px, 1.25cqw)`, kinds `max(12px, 0.95cqw)`, the hub's pills `max(11px, 0.85cqw)`, "koopla hub" `max(13px, 1.35cqw)`. At 1440 px every floor is below the board's size, so the board is unchanged there. The chips are 15cqw wide, which fits "Field Notes" and "desktop app" at the floors.
- **Below 1024 px:** the graph and its hint line are `display: none`, as the board does below 760 px. Below 1024 px the board's text would be under 10 px, and a drawing of eight apps can't fit a phone at a readable size. Nothing is lost: "Works with what you already have" (§8.2) lists the same kinds of app in text. The pause control stays (§6).

## 6. The pause control

The ticker, the wires, the hub's rings, glow and pills, and the terminal's cursor move for longer than 5 seconds, so WCAG 2.2.2 needs a way to pause them. One control pauses everything on the page (`motion.ts`, ADR-0027 §5).

**Where:** on its own row, centred, between the graph's hint and the ticker: 12 px under the hint from 1024 px, and in the hint's place below that. It sits before the ticker in the reading and Tab order, right after the moving things it controls first.

**What it is:** a toggle button, styled as the terminal's Replay button (`border.control`, radius 8, mono 12 px, `text.muted`, padding 5 × 10):

| State   | Text                  | `aria-pressed` | Look                                                       |
| ------- | --------------------- | -------------- | ---------------------------------------------------------- |
| Playing | `❚❚ Pause animations` | `false`        | as above                                                   |
| Paused  | `❚❚ Pause animations` | `true`         | `bg.control`, border `accent.default`, text `text.primary` |
| Hover   |                       |                | text `text.primary`, border `border.hover`, as `.btn`      |

- **The name never changes,** as everywhere else in Koopla (a toggle reads its state through `aria-pressed`, not new words). `❚❚` is `aria-hidden`.
- **Paused** freezes every looping animation where it is. A terminal session that is still typing jumps to its end, so nothing stays half-typed (§7.4).
- **It lasts for the page view.** Nothing is stored (ADR-0027 §6).
- **Off screen,** `motion.ts` also pauses loops on its own and resumes them when they return, unless the control is pressed. That's not shown.
- **Hidden** under `prefers-reduced-motion: reduce`, where nothing moves, and without JavaScript, where it couldn't work. A reader without JavaScript who is sensitive to motion is covered by their reduced-motion setting.

## 7. The workflow section

The board's section: eyebrow, `h2`, paragraph, then the terminal and the code tabs side by side. **Side by side from 1200 px; stacked below**, terminal first. Below 1200 px a column is narrower than the terminal's 60 columns.

### 7.1 The session

The terminal, titled `~/invoicer`, plays one session in the invoicer's folder: describe the app, pair it, connect it to the shop with a rule, then a change the rule depends on, caught before it ships. It is the same story as the README's demo (BORG-417), in the invoicer, with the board's hub name `hub.local`.

```text
$ npx koopla init
✓ wrote koopla.json       1 action · 1 schema
✓ wrote AGENTS.md

$ npx koopla pair --hub http://localhost:7400
✓ Published invoicer@1.2.0  1 action
  ✓ invoicer is paired with hub.local

$ npx koopla rules apply rules
✓ Every mapping matches · 2 apps checked
✓ Applied in 0.3s · no events dropped
  ✓ invoice-on-order    live

$ git commit -qam "Bill in EUR only, drop currency"
$ npx koopla test

  invoicer@1.3.0 against hub.local · 1 rule uses this app

✓ Compared with v1.2.0, live on hub.local
✓ Compared with the code  koopla.json is up to date

  ✕ create_invoice    input.currency  removed    breaking
  ✓ create_invoice    output          matches

  Rules this would break
  ✕ invoice-on-order   maps $.currency →
                       create_invoice.currency

✕ 1 breaking change · 1 passed · 0.6s
exit code 1 · koopla.dev/docs/contracts

$ █
```

- **It's abridged, as the board's is.** Prompts, headers, spinners and the Next and fix blocks are left out; every line that is shown is the CLI's line, character for character. Left out: init's header, Detected, Found, the questions, the SDK line and Next; pair's two questions, the code, rules and token lines and its closing hint; apply's read line, plan and confirm; test's "Two ways to fix it". What's left is the story: a manifest, a pairing, a rule going live, a breaking change, the rule it breaks, exit 1.
- **The wording comes from the CLI specs:** `specs/cli-init.md` §1, `specs/cli-pair.md` §1, `specs/cli-rules.md` §1 and `specs/cli-test.md` §1. The board's `✓ scanned 14 routes`, `✓ paired as invoicer` and `● online · contract v1.2.0 published` aren't lines the CLI prints, and `●` means live, which a just-paired app isn't yet.
- **The data is the examples':** invoicer 1.2.0 has one action and one schema; `invoice-on-order` maps `$.currency` to `create_invoice.currency`, so removing `currency` from the input breaks it. `koopla.json` is up to date in the commit because AGENTS.md has the coding tool keep it current, which is what the section's paragraph says.
- **60 columns.** The terminal is 60 columns wide at 14 px (§7.3), so the session is what the CLI prints at `COLUMNS=60`: the rule's use wraps under its own column (OUTPUT.md §8). Every other line fits.
- **Run it once for real.** Before the PR goes to review, the Engineer runs the session against a real hub started with `--name hub.local` and the two examples, at `COLUMNS=60`, and fixes any line here that differs. The real output wins; this spec and the README's demo then follow it.
- **Where it lives:** one data module in `site/src/snippets/` holds the lines as spans with roles (§7.2) and each line's kind (command, output, gap). The `.astro` component and the timing (§7.4) both read it.

### 7.2 Colours

The CLI's roles (OUTPUT.md §2), drawn with the board's terminal colours on `bg.surface`:

| Role                             | Token                                                            | On `bg.surface` |
| -------------------------------- | ---------------------------------------------------------------- | --------------- |
| the prompt `$`                   | `accent.default`, as on the board                                | 14.8:1          |
| a typed command                  | `text.primary`                                                   | 16.3:1          |
| default fg (verbs, body)         | `text.muted`, the board's output colour                          | 7.3:1           |
| bold (the subject)               | `text.primary`, regular weight, as the board draws `koopla.json` | 16.3:1          |
| dim (detail)                     | `text.subtle`, not `text.hint`                                   | 5.0:1           |
| green `✓`, commands to copy      | `accent.default`                                                 | 14.8:1          |
| red `✕`, `breaking`, the summary | `status.danger`                                                  | 8.3:1           |
| yellow `!`                       | `status.warning` (not in this session)                           | 11.6:1          |
| blue (links, paths)              | `status.info` (not in this session)                              | 9.7:1           |
| the cursor                       | `text.primary` block, 9 × 18, the board's                        | —               |

Dim is `text.subtle` because `text.hint` is 4.1:1 on `bg.surface`, the same call as the README's demo.

### 7.3 Size and scrolling

- The board's mono 14 px, line height 1.9 (`font.line-height.190`), padding 22 × 24. A blank line in the CLI's output, and the space between commands, is the board's 10 px gap, not a full line, so the session stays compact: about 25 rows, 800 px tall with its title bar. The code panel next to it stretches to the same height, as the grid does on the board.
- **60 columns at 14 px fit from 1200 px** (510 px of text). Below 1200 px the panels stack and the terminal is full width, so it fits down to 760 px.
- **Below 760 px** both panels drop to mono 13 px and scroll sideways rather than wrap, because wrapping breaks the columns. Each scroller is focusable (`tabindex="0"`), has the focus ring, and is named: "Terminal session" and the tab panel's own name. Lighthouse checks this (`scrollable-region-focusable`).

### 7.4 Motion

**The terminal starts when it's half in view,** not on page load, because it sits below the fold and would be over before anyone scrolls to it. Until then it shows its first frame. The rules, from the board's timings:

- A command line appears, then types at 40 characters a second (at least 0.5 s), in `steps()` of its own length.
- Its first output line shows 0.4 s after typing ends, the next ones 0.2 s apart (`show`, 0.2 s).
- `koopla test` waits 0.8 s before its first line: that's the check's spinner, which isn't drawn.
- The next command starts 0.5 s after the last output line.
- The cursor line shows 0.4 s after the last line, and blinks (1 s, `steps(1)`, a loop).

That's about 12 s in all. The delays are computed from the data module at build time and set as `--delay` on each line (ADR-0027 §5).

- **Mechanism (ADR-0027 §5):** the animations run from CSS. `replay.ts` restarts them (`currentTime = 0`) the first time the terminal is half in view, unless it was already in view on load. Without JavaScript the session plays from page load instead.
- **Replay,** the board's `↻ Replay` button, restarts the session at any time, including while it plays and while motion is paused: someone who asks to see it again gets it. Its accessible name is "Replay the terminal session"; `↻` is `aria-hidden`. It's `hidden` without JavaScript and under reduced motion, where there's nothing to replay.
- **Pause** (§6) finishes a session that's playing, and stops the cursor's blink with the cursor shown.
- **Reduced motion and no animation:** the whole session, as in §7.1, with a steady cursor. This replaces the board's empty terminal (Known issues).
- **Screen readers** get the whole session as text, in order, at once. No live region: announcing 25 lines as they type would drown the page. Gaps are CSS, not blank text lines.

### 7.5 The code tabs

The board's panel, as the WAI-ARIA tabs pattern (`tabs.ts`, ADR-0027 §5):

| Tab                           | Panel                                                                            |
| ----------------------------- | -------------------------------------------------------------------------------- |
| `koopla.json` (selected)      | `examples/invoicer/koopla.json`, cut as below                                    |
| `rules/invoice-on-order.yaml` | `examples/rules/invoice-on-order.yaml` from `rule:` to the end, as in the README |
| `koopla test`                 | the CLI's no-change output for invoicer 1.2.0 (`specs/cli-test.md` §4.1), below  |

**The manifest cut,** which `checkManifest` accepts (ADR-0027 §7): every property schema without its `format`, `pattern`, `exclusiveMinimum` and `description`, `idempotent` dropped, and `Invoice` cut to its type. `events` is `{}` in the example and is left out.

```json
{
  "koopla": "0.1",
  "app": "invoicer",
  "version": "1.2.0",
  "transport": {
    "kind": "http",
    "url": "http://localhost:3001/koopla"
  },
  "actions": {
    "create_invoice": {
      "input": {
        "type": "object",
        "properties": {
          "billTo": { "type": "string" },
          "amount": { "type": "number" },
          "currency": { "type": "string" }
        },
        "required": ["billTo", "amount", "currency"]
      },
      "output": { "$ref": "#/schemas/Invoice" }
    }
  },
  "schemas": {
    "Invoice": { "type": "object" }
  }
}
```

**The `koopla test` panel:**

```text
$ npx koopla test

  invoicer@1.2.0 against hub.local · 1 rule uses this app

✓ Compared with v1.2.0, live on hub.local
✓ Compared with the code  koopla.json is up to date

  ✓ create_invoice    input   matches
  ✓ create_invoice    output  matches

✓ No changes · 2 passed · 0.4s
exit code 0 · koopla.dev/docs/contracts
```

The tab shows the files at 1.2.0 on a normal day; the terminal shows the day they change. Its colours are §7.2's roles; the other two panels use the Shiki theme (ADR-0027 §2) with the board's colours: JSON keys and YAML keys `text.primary`, strings and values `accent.default`, punctuation and `:` `text.subtle`, numbers `accent.default`.

- **Tabs:** `role="tablist"` labelled "Example files", `role="tab"` with `aria-selected`, `aria-controls` and a roving `tabindex`. Left and Right move and select (automatic activation: panels are static), Home and End go to the ends. Tab moves into the panel, which is `tabindex="0"`, so it can be scrolled by keyboard. The board's selected look stays: `bg.control`, `text.primary`; unselected `text.subtle` (5.0:1), `text.primary` on hover.
- **The tab bar wraps,** as on the board, so the long rule file name never scrolls.
- **Lines rise in** on selecting a tab (the board's `rise`, 0.35 s, 30 ms apart), under no-preference only. The first panel doesn't animate on load.
- **Without JavaScript** the tab bar is `hidden`, and all three panels show in order, each under a heading (`h3`, mono 13 px, `text.primary`, the tab's own label, padded like the tab bar). With JavaScript those headings are visually hidden and the panels are labelled by their tabs.

### 7.6 Line numbers

The board draws line numbers in `text.disabled` (`#4A4F5A`), 2.3:1 on `bg.surface`. They are **decorative**: they number a snippet nobody refers to by line. So they keep the board's colour, and leave the text:

- They're drawn with a CSS counter in `::before`, with empty alternative text (`content: counter(line) / ""`), so screen readers skip them, copying a snippet doesn't copy them, and axe doesn't measure them as text.
- Right-aligned in the board's 18 px column, 18 px gap.

If a contrast check flags them anyway, they move to `text.subtle` (5.0:1) rather than staying hidden from the check.

## 8. How it works

### 8.1 Describe. Wire. Trust.

The board's three cards, with the snippet lines and one sentence changed:

| Card     | Text                                                                                                                                          | Snippet                                        |
| -------- | --------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------- |
| Describe | the board's                                                                                                                                   | `actions create_invoice`                       |
| Wire     | the board's                                                                                                                                   | `on shop.order.paid → invoicer.create_invoice` |
| Trust    | "Contract tests catch an app that changed shape before it ships. Retries, an audit log and one-click replay in the dashboard cover the rest." | `✓ No changes · 2 passed · 0.4s`               |

- The snippets cut with an ellipsis, as on the board, but the whole text stays in the DOM for screen readers and in `title`.
- **The `lift` hover** stays under no-preference only. The cards aren't links; the lift is the board's decoration.
- **MCP copy goes last** (ADR-0027 §14): Describe's "Already have an MCP server? That counts." stays if PR #51 (BORG-414) has merged by the time the build is done, worded as its ADR words what MCP apps can do. If it hasn't, the sentence goes and BORG-414 adds it back.

### 8.2 Works with what you already have

The board's five cards, each with a tag at its top right (mono 12 px, padding 3 × 8, radius 6, `border.tag`, as the licence tags in §10):

| Card         | Sub line (the board's)    | Tag                                        |
| ------------ | ------------------------- | ------------------------------------------ |
| Web apps     | `HTTP + webhooks`         | `today`, in `accent.default`               |
| Desktop apps | `SDK, dials out`          | `v0.2`, `text.secondary`                   |
| MCP servers  | `tools → capabilities`    | `today` once #51 merges, `soon` until then |
| Adapters     | `CLI, files, polling`     | `later`, `text.secondary`                  |
| OS bridges   | `AppleScript, D-Bus, COM` | `later`, `text.secondary`                  |

The note on the right reads **"Web apps today, desktop apps in v0.2. Mobile is on the roadmap."** Each card is a list item in a `<ul>` labelled by the `h3`, and the tag is part of its text ("Desktop apps, v0.2, SDK, dials out").

## 9. Prototype with an agent

The board's two cards, unchanged. The `freeze →` pill sits between them; its arrow is `aria-hidden`. **When the cards stack** (below 760 px), the pill reads `freeze ↓`, centred between them.

## 10. Open source

The board's two columns, stacked below 1024 px (the table needs the width).

**The command** is §4.1's component at mono 14 px. It shows on two lines, with a shell continuation, and copies as one:

```text
$ docker run -p 127.0.0.1:7400:7400 \
    ghcr.io/koopla-dev/hub:0.1                  │ Copy
```

Copy's accessible name is "Copy the docker command". The hub prints its operator token in the foreground, so this one command is enough to try it; the docs have the full one with a volume (README spec §2).

**The packages** are a `<table>` with a visually hidden caption ("Folders in the koopla-dev/koopla repository") and hidden column headers (Folder, What it is, Licence). The board's rows, stripes and tags:

| Folder      | What it is                              | Licence    |
| ----------- | --------------------------------------- | ---------- |
| `spec/`     | The manifest spec and its schemas       | Apache-2.0 |
| `hub/`      | The server, with the dashboard built in | AGPL-3.0   |
| `sdk-js/`   | The SDK for TypeScript and JavaScript   | MIT        |
| `cli/`      | Init, pairing, rules and contract tests | MIT        |
| `examples/` | Two example apps and the quickstart     | MIT        |

Below 760 px each row puts the folder and its tag on one line and the description under it, in `text.muted`.

## 11. The closing section

The board's, with both buttons linking as §3.3 says.

## 12. Motion, all of it

Every animation is declared under `@media (prefers-reduced-motion: no-preference)` (ADR-0027 §5). Hover transitions (`.btn`, `.lift`, `.chip`, `.tab`, nav links) are too.

| What                                       | Keyframes      | Runs                           | Pause control       | Reduced motion and no animation |
| ------------------------------------------ | -------------- | ------------------------------ | ------------------- | ------------------------------- |
| Hero pill, `h1`, paragraph, buttons, graph | `rise`         | once on load, 0 to 1.35 s      | —                   | in place                        |
| Wire dots                                  | `flow`         | loop                           | freezes             | idle wires only, no dots        |
| Hub rings                                  | `ring`         | loop                           | freezes             | not drawn                       |
| Hub glow                                   | `glow`         | loop                           | freezes             | the resting border              |
| Hub pills                                  | `lit`          | loop                           | freezes             | all three unlit                 |
| Ticker                                     | `ticker`       | loop, 50 s                     | freezes             | still, its first items in view  |
| Terminal session                           | `type`, `show` | once, when half in view (§7.4) | jumps to its end    | the whole session               |
| Terminal cursor                            | `blink`        | loop                           | stops, cursor shown | steady                          |
| Code tab lines                             | `rise`         | on selecting a tab             | —                   | in place                        |

- **"Freezes"** means `animation-play-state: paused` under `[data-motion="paused"]` on `<html>` (ADR-0027 §5). A frozen dot or ticker stays where it was.
- **The wire dots under reduced motion** are not drawn at all, rather than frozen mid-wire, so the resting graph is just wires: the same as the canvas without its animation.
- **If an entrance animation costs Lighthouse's score** (LCP on the `h1`), the `h1`'s `rise` goes first, then the others (ADR-0027 §9).

## 13. Other states

| State                        | What the page does                                                                                                                                                                                    |
| ---------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| No JavaScript                | Everything reads. CSS motion plays (from load). Copy, Replay, the pause control and the tab bar are `hidden`; chips are `disabled` and the hint is hidden; the three code panels show in order (§7.5) |
| Reduced motion               | §12's last column. Replay and the pause control are hidden. Copy, tabs and trace work, without transitions                                                                                            |
| Copy fails                   | §4.1                                                                                                                                                                                                  |
| Fonts not loaded yet         | the tokens' fallbacks (`system-ui`, `ui-monospace`) with `font-display: swap`; the terminal's 60 columns hold in any monospace                                                                        |
| 200 % zoom, and 320 px wide  | one column, no sideways page scroll (WCAG 1.4.10). Only the terminal and code panels scroll sideways, as code does                                                                                    |
| Text spacing raised (1.4.12) | nothing clips: no fixed heights on text, the terminal's height is a minimum                                                                                                                           |
| Forced colours               | the focus ring is an outline; a pressed chip and the pressed pause control keep their border, so the state still shows                                                                                |
| Print                        | not designed; the browser's default is fine                                                                                                                                                           |

**The ticker** shows the board's six sample calls, twice over for the loop. The first six are a `<ul>` labelled "Sample calls between apps"; the copy is `aria-hidden`. Its edge fade is decoration, and the ticker's text is `text.secondary` and `text.subtle` (5.2:1) on `bg.canvas`.

**The 404 page** (`404.astro`) uses the same header and footer, and in a centred section like the closing one: an `h1` "This page doesn't exist" at `font.display.m`, the line "Check the address, or start from the home page." in `text.muted`, and two buttons, "Go to the home page" (primary) and "Read the quickstart" (ghost). Its title is `Page not found · Koopla`.

## 14. Keyboard and focus

**Tab order:** skip link, logo, the four nav links, Star on GitHub, Get started, the `v0.1` pill, Copy, Get started, Read the spec, the eight chips, the pause control, Replay, the terminal (when it scrolls), the selected tab, its panel, the docker Copy, the closing buttons, the footer links. It matches the reading order at every width; nothing is reordered with CSS.

- **Focus ring:** the dashboard's `focus-ring` (a 2 px `accent.fg` outline, offset 2 px), on everything focusable, including the scrollers and the tab panel. On the accent buttons the ring sits outside the fill, so it stays visible.
- **Keys:** Enter and Space on every button; arrows, Home and End in the tab list (§7.5); Escape clears a trace (§5.2). Nothing else needs a key, and there are no single-key shortcuts.
- **Skip link** goes to `<main>`.
- Focus never moves on its own: not when a trace changes, a copy finishes or the terminal plays.

## 15. WCAG 2.1 AA

| Criterion                          | How the page meets it                                                                                                              |
| ---------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| 1.1.1 Non-text content             | the logo, graph, dots and glyph icons are `aria-hidden`; the logo links are named by their text                                    |
| 1.3.1 Info and relationships       | landmarks, one `h1`, tabs, a table with headers, lists for cards and the ticker (§2, §7.5, §8, §10)                                |
| 1.3.2 Meaningful sequence          | DOM order is reading order (§14)                                                                                                   |
| 1.4.1 Use of colour                | terminal lines lead with a glyph; a pressed chip also has `aria-pressed` and its border; the page has no links inside running text |
| 1.4.3 Contrast                     | the table below                                                                                                                    |
| 1.4.10 Reflow, 1.4.12 Text spacing | §13                                                                                                                                |
| 1.4.11 Non-text contrast           | the focus ring is 15:1; a pressed chip's accent border 14:1. Button borders aren't what identifies a button: their text is         |
| 2.1.1 Keyboard                     | §14                                                                                                                                |
| 2.2.2 Pause, stop, hide            | §6                                                                                                                                 |
| 2.3.1 Three flashes                | nothing flashes; the cursor blinks once a second                                                                                   |
| 2.4.1 Bypass blocks                | the skip link                                                                                                                      |
| 2.4.2 Page titled, 3.1.1 Language  | §2                                                                                                                                 |
| 2.4.4 Link purpose                 | every link's text names its target; the two "Get started" links go to the same place                                               |
| 2.4.7 Focus visible                | §14                                                                                                                                |
| 4.1.2 Name, role, value            | chips and the pause control are toggle buttons; tabs per WAI-ARIA                                                                  |
| 4.1.3 Status messages              | "Copied", copy failures and the trace hint are polite live regions                                                                 |

**Contrast of every text colour the page uses** (WCAG ratios, tokens from `tokens.json`):

| Text                                                                   | On                                            | Ratio            |
| ---------------------------------------------------------------------- | --------------------------------------------- | ---------------- |
| `text.primary`                                                         | `bg.canvas`, `bg.surface`, `bg.raised`        | 16.8, 16.3, 15.9 |
| `text.secondary` (ticker, tags, code)                                  | `bg.canvas`, `bg.surface`                     | 12.3, 11.9       |
| `text.muted` (paragraphs, nav, terminal output)                        | `bg.canvas`, `bg.surface`, `bg.raised`        | 7.6, 7.3, 7.2    |
| `text.subtle` (card numbers, hint, dim, unselected tabs, dimmed chips) | `bg.canvas`, `bg.surface`, `bg.raised`        | 5.2, 5.0, 4.9    |
| `accent.default`                                                       | `bg.canvas`, `bg.surface`, `bg.accent-subtle` | 15.3, 14.8, 14.4 |
| `status.danger`                                                        | `bg.surface`                                  | 8.3              |
| `text.on-accent`                                                       | `accent.default`                              | 15.3             |
| `text.disabled` (line numbers, decorative, §7.6)                       | `bg.surface`                                  | 2.3, exempt      |

`text.hint` isn't used for text on this page. The colour pairings the dashboard doesn't already test (text on `bg.accent-selected` and `bg.accent-subtle`) join `design/test/themes.test.ts`'s contrast table in the build (ADR-0027 §4).

## 16. Lighthouse and review

The build is done when, besides ADR-0027 §9's gate:

- the PR has screenshots at 1440, 1024, 768 and 390 px beside `landing.png`, plus one with reduced motion and one with JavaScript off, each at 1440;
- axe (in Lighthouse) reports nothing, and a keyboard pass follows §14;
- the session in §7.1 has been run for real (§7.1) and the PR says which lines changed.

The Designer reviews the PR against the board and this spec before QA.

## 17. Known issues in the canvas

Added to [`design/README.md`](../README.md): the hero's `npx koopla init` runs an npm package that isn't ours; the terminal's lines aren't the CLI's; the terminal stops before the breaking change the issue asks for; untraced chips at 42 % opacity fail contrast; the graph's text is under 10 px below 1024 px; no pause control for the looping motion; "Hub dashboard" has nowhere to go; "Web and desktop today" while desktop is v0.2; the docker command exposes the hub and names an image that isn't published. The shorthand manifest, the empty reduced-motion terminal and the package list are already there.

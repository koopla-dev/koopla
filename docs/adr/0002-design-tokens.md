# ADR-0002: Design tokens and the design folder

- **Status:** Accepted
- **Date:** 2026-12-06
- **Issue:** BORG-430

## Context

The design canvas on claude.ai is the target for every user-facing surface: the dashboard, the website, the docs, the README and the CLI. The owner's quality bar asks for three things:

- a copy of every artboard in the repo, so a run can read the designs without a claude.ai session
- the design tokens taken from the canvas once, into one shared source
- no ad-hoc values in UI code

[ADR-0001](0001-monorepo-layout-and-toolchain.md) reserved `design/` and left two questions to BORG-430: where the tokens live, and how the dashboard consumes them.

The tokens have three consumers:

- the dashboard: React, Vite and Tailwind 4, AGPL
- the website and docs: P3, stack not chosen yet
- the CLI: MIT. It only needs the terminal palette from the CLI style guide.

## Decision

### 1. `design/` is the workspace package `@koopla/design`

```text
design/
├── package.json       @koopla/design: private, MIT, exports ./tokens.json and ./tailwind.css
├── tokens.json        the design tokens (§2)
├── tokens.light.json  the light theme's colours, laid over tokens.json (ADR-0007 §7)
├── tailwind.css       generated from both token files: the Tailwind @theme (ADR-0007 §7)
├── scripts/           the generator for tailwind.css
├── source/            the canvas export, unchanged, plus support.js (our stand-in renderer)
├── artboards/         one PNG per artboard: site/, dashboard/, cli/
├── artboards.json     which PNG each artboard renders to
├── render.js          renders the PNGs with headless Chrome
├── test/              keeps tokens.json and the PNGs in step with source/ (§3)
└── README.md          artboard → issue map, and how to update from the canvas
```

- Packages read tokens through the package (`@koopla/design/tokens.json`), never through a relative path, the same rule as `@koopla/spec` (ADR-0001 §3).
- `design/` is **MIT**, not AGPL. The MIT CLI and any later MIT or Apache-2.0 package can then depend on it (ADR-0001 §7, updated in the same PR).
- The PNGs are committed (about 4.4 MB), so anyone can look at a design without running anything. `render.js` regenerates them. It does not run in CI because it needs Chrome.

### 2. `tokens.json` is the one source, in the W3C Design Tokens format

- The format is the [DTCG](https://www.designtokens.org/) format. Each token has a `$value`, and its `$type` comes from the token or its group. Aliases are written `{color.bg.canvas}`. Colours are hex strings, and dimensions are strings such as `12px`.
- Colours have semantic names: `color.bg.*`, `color.border.*`, `color.text.*`, `color.accent.*`, `color.status.*` and `color.terminal.*`.
- The font size, line height, letter spacing, spacing and radius scales are keyed by value (`spacing.12` is `12px`). The canvas uses many fine steps, such as 12, 12.5 and 13 px. Names like `sm` and `md` would hide which value is which, and a semantic layer can alias them later.
- `opacity.*` holds every alpha the canvas puts on a colour, keyed by the two-digit hex the canvas appends (`#C5F26B55` is `color.accent.default` at `opacity.55`).
- Values that scale with a container (`cqw`) belong to the graph components that use them, and are not tokens. Neither are the canvas editor's alternative accent colours.

### 3. A test keeps the tokens equal to the canvas

`design/test/tokens.test.ts` reads every artboard in `design/source`. It fails unless each token group holds exactly the values the artboards use. That covers colours, opacities, font sizes, weights, line heights, letter spacings, gaps, paddings, margins, radii, shadows, transition durations and easings. A value on the canvas with no token fails, and so does a token the canvas does not use.

When the canvas changes, one PR re-exports `source/`, re-renders the PNGs and updates `tokens.json` until the test passes (steps in `design/README.md`).

The light theme's values are not on the canvas, so they live in `tokens.light.json` and have their own test, which checks coverage and contrast instead of canvas values ([ADR-0007 §7](0007-dashboard-serving-live-updates-and-theming.md#7-tokens-into-tailwind-and-the-light-theme)). This test reads only `tokens.json`.

### 4. How each consumer uses the tokens

- **Dashboard (BORG-403):** a small build step turns `tokens.json` into a Tailwind 4 `@theme` stylesheet. It starts from `--*: initial`, so Tailwind's default palette and scales are gone, and only token utilities exist (`bg-surface`, `text-muted`, `p-12`). Arbitrary values such as `p-[13px]` or `bg-[#123456]` are not allowed. [ADR-0007 §7](0007-dashboard-serving-live-updates-and-theming.md#7-tokens-into-tailwind-and-the-light-theme) settles the generator, the class names, the light theme and the lint rules that enforce this.
- **Website and docs (P3):** the same approach, whatever the stack.
- **CLI (BORG-399):** the CLI style guide is 16-colour-safe, so the CLI prints ANSI colour names (`green`, `bright black`), not hex values. `color.terminal.*` records which ANSI name stands for which design colour. The CLI does not need to depend on the package.

## Options considered

- **Tokens inside `dashboard/`.** The website and the CLI need them too, and the dashboard's AGPL licence would keep the MIT CLI from using them. Rejected.
- **A TypeScript module or a CSS file as the source.** TypeScript would tie the tokens to one language, and CSS custom properties cannot hold the terminal palette or be checked against the canvas as easily. DTCG JSON is tool-neutral: Style Dictionary, Tailwind build steps and Go can all read it. Rejected.
- **Semantic names for every scale (`spacing.md`).** That hides 30 to 40 fine steps behind invented names that the canvas does not use. Rejected for the scales. Colours keep semantic names.
- **Adding Style Dictionary now.** Nothing consumes the tokens yet. BORG-403 picks the build step when the dashboard first uses them. Deferred, then rejected for a small generator of our own in [ADR-0007 §7](0007-dashboard-serving-live-updates-and-theming.md#7-tokens-into-tailwind-and-the-light-theme).
- **Screenshots only, without the canvas source.** A screenshot shows one state and no exact values. The source has every state, its copy and the exact styles. Both are committed.
- **Git LFS for the PNGs.** At about 4.4 MB, LFS would add setup for every clone and CI job, for no real gain. Rejected; revisit if `design/` passes about 50 MB.

## Consequences

- Every design value has one home and a name, and CI fails when `tokens.json` and the committed canvas drift apart.
- A new value on the canvas is a deliberate token change in a PR, not a silent ad-hoc value in code.
- The value-keyed scales are long. Components that need meaning (for example "card padding") add semantic aliases to `tokens.json` instead of new raw values.
- The PNGs only show each artboard's first state. Other states are in the source.
- Re-rendering needs Chrome locally. CI checks that every PNG exists at its board size, not that it is up to date with `source/`.

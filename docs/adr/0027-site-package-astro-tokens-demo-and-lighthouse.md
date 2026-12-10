# ADR-0027: The site package: Astro, tokens, the demo and Lighthouse in CI

- **Status:** Accepted
- **Date:** 2026-12-07
- **Issue:** BORG-415

## Context

koopla.dev is the project's public face. P3 builds it in two issues that share one site:

- **BORG-415**, the landing page: the Main artboard (`design/source/Main.dc.html`, `design/artboards/site/landing.png`)
- **BORG-416**, the docs, the spec page and the changelog: the Docs, Spec and Changelog artboards

The issue and the owner's quality bar ask for:

- a static build that is fast on mobile, with no tracking cookies
- an animated demo, without third-party JavaScript
- Lighthouse performance and accessibility of 95 or more
- tokens from `design/tokens.json` only ([ADR-0002](0002-design-tokens.md)), strict linting and tests first
- snippets that are real, never hand-copied from the spec
- a build artefact only: hosting waits on the owner

[ADR-0001](0001-monorepo-layout-and-toolchain.md) needs an update before any new top-level folder, and the root `AGENTS.md` lists the website and docs site as "not built yet". This ADR picks the folder, the stack and the rules that both issues build on. BORG-416's own ADR, ADR-0028, adds the docs content pipeline on top (§12).

## Decision

### 1. One package for koopla.dev: `site/`, `@koopla/site`, MIT

- The landing page, the docs, the spec page and the changelog are one Astro project in `site/`, the workspace package `@koopla/site`. They share the header (one component, with the landing variant and the docs variant ADR-0028 §1 adds), the footer, the fonts, the tokens and the code highlighting, and they deploy as one origin.
- It is `"private": true` and never published. It builds to `site/dist/`.
- **Licence: MIT**, like `examples/`. The docs are full of code that people copy into their apps, and the site imports only MIT and Apache-2.0 packages (`@koopla/design`, `@koopla/spec`). ADR-0001 §1, §3 and §7 are updated in this PR, and `LICENSING.md` and the root `AGENTS.md` change in the build commit.
- It depends inward only: `@koopla/design` for tokens and `@koopla/spec` for checks and the spec page. Nothing imports `@koopla/site`.

### 2. Astro, static output, no UI framework

The site uses [Astro](https://astro.build) 7 (MIT), pinned exactly like every other dependency. Astro 7.4 runs on Vite 8, the dashboard's major version, and its tools accept the repo's toolchain: `@astrojs/check` takes TypeScript 6, `eslint-plugin-astro` 3.2 takes ESLint 10 and `jsx-a11y`, and `prettier-plugin-astro` takes Prettier 3 (all checked while writing this ADR).

- `astro.config.ts` sets `output: "static"`, `site: "https://koopla.dev"`, `trailingSlash: "always"`, `build.format: "directory"` and Tailwind's Vite plugin. Every page is HTML at build time. There is no server and no adapter.
- **No UI framework integration** (no React, Preact or Vue) and no `client:*` islands. Pages are `.astro` components. Interaction comes from small browser modules in `src/scripts/` (§5), which Astro bundles from `<script>` tags as ES modules.
- **Code highlighting runs at build time** with Shiki, which Astro bundles. A Koopla theme in `src/code-theme.ts` maps TextMate scopes to token values that it reads from `@koopla/design/tokens.json`, so code blocks ship as coloured HTML with no client JS. The docs use the same theme.
- Astro's telemetry is off: every script in `site/package.json` runs with `ASTRO_TELEMETRY_DISABLED=1`, and so does the CI job.

### 3. The package's layout and URLs

```text
site/
├── package.json        @koopla/site: private, MIT
├── astro.config.ts     static output, site URL, trailing slashes, Tailwind's Vite plugin
├── lighthouserc.json   the pages Lighthouse checks and the assertions (§9)
├── tsconfig.json       extends tsconfig.base.json: Bundler resolution, DOM libs, Astro's types
├── public/             copied as is: robots.txt
├── src/
│   ├── pages/          one file per route: index.astro, 404.astro, favicon.svg.ts (drawn from tokens); BORG-416 adds docs/, spec/, changelog/
│   ├── layouts/        Base.astro: <html>, <head>, fonts, the header and the footer
│   ├── components/     pieces more than one page uses (Header, Footer, CodeTabs, CopyCommand, Terminal)
│   │   └── landing/    the landing page's sections, one component each
│   ├── scripts/        browser code: plain TS modules, one behaviour each (§5)
│   ├── snippets/       the documents and transcripts the pages show (§7)
│   ├── styles/         index.css (Tailwind, tokens, theme, fonts) and theme.css (§4)
│   └── code-theme.ts   the Shiki theme from tokens
└── test/               Vitest (§8)
```

- **URLs:** `/` is the landing page. `/docs/`, `/spec/` and `/changelog/` are BORG-416's. Each page builds to `<path>/index.html`, and `404.astro` to `404.html`, which every common static host serves for a missing page.
- **Links to pages that don't exist yet** point at their source on GitHub until BORG-416 adds the page: Docs to `examples/README.md` (the quickstart), Spec to `spec/README.md` and Changelog to the repository's releases. The output test (§8) fails on any internal link that doesn't resolve to a built page, so BORG-416 swaps each link when its page lands.

### 4. Tokens and styles

The site follows ADR-0002 §4 and [ADR-0008 §7](0008-dashboard-serving-live-updates-and-theming.md#7-tokens-into-tailwind-and-the-light-theme) exactly as the dashboard does:

- `src/styles/index.css` imports `tailwindcss`, then `@koopla/design/tailwind.css` (which removes Tailwind's own scales), then `./theme.css`, then the fonts. Markup uses token utilities only (`bg-bg-canvas`, `text-text-muted`, `p-12`).
- **Dark only.** The canvas has no light site, so `:root { color-scheme: dark }` makes every `light-dark()` resolve to the canvas value.
- **The site's theme layer, `src/styles/theme.css`,** holds what the artboards need that is not a token. Each entry carries a comment naming the artboard it comes from:
  - component sizes in Tailwind's size namespaces (`--width-*`, `--max-width-*`, `--size-*`), such as the 1200 px content width
  - the `cqw` sizes of the hub graph, which ADR-0002 §2 leaves to the component
  - the site's keyframes and their timings (`flow`, `ring`, `rise`, `ticker`, `type`, `show`, `blink`, `glow`, `lit`) as `--animate-*` variables. Main's keyframes share names with the dashboard's but not values (`rise` moves 16 px there and 8 px in the dashboard, and `ring` differs too), so each package keeps its own. ADR-0008 §7 said they would move into `@koopla/design`; this PR updates that sentence.
  - compositions such as the hero's grid background and its radial mask, written over token variables
- **Fonts:** Geist and Geist Mono from `@fontsource/geist` and `@fontsource/geist-mono`, at the dashboard's version and only at the weights the pages use. The build bundles them and preloads the Latin files the first screen uses. The canvas loads them from Google Fonts; the site never does (§6).
- **Guards:**
  - `eslint-plugin-better-tailwindcss` runs on `site/**/*.{astro,ts}` with `src/styles/index.css` as its entry point and the dashboard's two rules: `no-unknown-classes`, and `no-restricted-classes` built from `tokens.json` (no arbitrary values, no durations, opacities or `/NN` modifiers that aren't tokens).
  - `.astro` files have no `<style>` blocks, and a `style` attribute may only set custom properties (`style={`--delay: ${ms}ms`}`). `test/source.test.ts` scans `src/` and fails on either. Every other value goes through a utility or the theme layer.
- A colour pairing that the site adds, text on a surface the dashboard doesn't use, goes into `design/test/themes.test.ts`'s contrast table, as ADR-0008 §7 asks of every page.

### 5. The demo: HTML first, CSS motion, small scripts

The Main artboard moves in three places: the hub graph (flowing wires, a pulsing hub, "click an app to trace its wires"), the event ticker, and the workflow terminal with its file tabs and Replay. The issue also asks for a breaking change being caught, which the board doesn't show yet: the Designer's spec adds it as steps in the same terminal (§13).

**The HTML is the final state.** Every line of the terminal, every wire, every tab panel and the ticker's lines are in the built HTML. Without JavaScript, under `prefers-reduced-motion`, or for a screen reader, the reader gets the whole demo at rest: the session fully printed, all wires drawn, the first tab open. This also fixes the canvas issue where the terminal stays empty under reduced motion ("Known issues in the canvas" in `design/README.md`).

**CSS does the motion.**

- Every animation is declared inside `@media (prefers-reduced-motion: no-preference)`. Reduced motion therefore gets the resting style, not an animation turned off halfway.
- An entrance animation's keyframes start from the hidden state (`from { opacity: 0 }`, `from { max-width: 0 }`), and its resting style is the visible one. `animation-fill-mode: backwards` keeps the element hidden only during its delay. That is the reverse of the canvas, whose lines rest at `opacity: 0` and need the animation to appear.
- A step's delay comes from data as a custom property (`--delay`), the one kind of inline style that §4 allows.

**Scripts only add interaction.** Each behaviour is a plain TypeScript module in `src/scripts/` that finds its markup by a `data-*` attribute and enhances it. A behaviour that finds no markup does nothing. There is no framework, no state library and no runtime dependency:

| Module      | What it does                                                                                                                                                                                                                                                                                 |
| ----------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `tabs.ts`   | The WAI-ARIA tabs pattern for the file tabs: `role="tablist"`, roving `tabindex` and the arrow, Home and End keys. Without JS, every panel shows in order under its own heading.                                                                                                             |
| `trace.ts`  | The graph's app chips are `<button aria-pressed>`. Pressing one dims the other wires and updates the hint line, which is a polite live region.                                                                                                                                               |
| `copy.ts`   | Copy buttons for commands and code blocks: `navigator.clipboard.writeText`, and "Copied" in a polite live region. Shared with the docs.                                                                                                                                                      |
| `replay.ts` | Replays the terminal: sets `currentTime = 0` on its animations through the Web Animations API (`element.getAnimations({ subtree: true })`). No DOM is rebuilt.                                                                                                                               |
| `motion.ts` | One pause control for every looping animation (the ticker, the wires, the pulses). WCAG 2.2.2 needs it, because they move for longer than 5 seconds. It sets `data-motion="paused"` on `<html>`, and one CSS rule pauses every animation under it. It also pauses loops that are off screen. |

- Geometry and copy that both the build and a script need, such as the graph's apps, wire paths and the trace hint, live in one TS data module that the `.astro` component and the script both import. The paths are computed at build time and rendered as SVG, never measured in the browser.
- The Designer's spec sets the copy, the states, the pause control's place and label, and what the graph does on small screens. The canvas hides it below 760 px.

### 6. Nothing from another origin, no cookies, no storage

- The built site loads nothing from another origin: no analytics, CDN, font service, embed or badge image. Fonts and every script are in `dist/`. Outbound links (`<a href>`) to GitHub and elsewhere are fine.
- The site sets no cookies and uses no browser storage (`localStorage`, `sessionStorage`, IndexedDB). The pause choice in §5 lasts for the page view only.
- Two checks enforce it:
  - `test/output.test.ts` reads every file in `dist/`. It fails on a `src`, `href` or `srcset` that points at another origin on a `script`, `link`, `img`, `source`, `iframe`, `video` or `audio` element, and on `url(` or `@import` of another origin in CSS. It also fails on `document.cookie`, `localStorage`, `sessionStorage`, `indexedDB` or `sendBeacon` in emitted JS.
  - Lighthouse asserts `resource-summary:third-party:count` is 0 on every page (§9).
- A Content Security Policy and the other security headers belong to the hosting decision (§11). Hosts set them as headers, where they are stronger than a `<meta>` tag.

### 7. Snippets come from the spec's rules, not from memory

- Every Koopla document a page shows (manifests and rules) is a file in `src/snippets/`, imported raw at build time and highlighted by Shiki. The page never retypes it.
- `test/snippets.test.ts` checks each one with `@koopla/spec/validate`: manifests with `checkManifest`, rules with `checkRule`. A snippet the spec rejects fails the build's tests. This is how the landing page avoids the canvas's shorthand manifest, which the spec rejects ("Known issues in the canvas").
- The landing page's invoicer manifest and `invoice-on-order` rule are the example apps' own documents (`examples/invoicer/koopla.json`, `examples/rules/invoice-on-order.yaml`), cut down to what the panel shows. A cut that leaves out a `$ref`'s target keeps the target, so the cut still passes the checker.
- CLI transcripts in the terminal follow [`cli/OUTPUT.md`](../../cli/OUTPUT.md) and the CLI artboards (glyphs, colours, wording), and the Designer's spec fixes their lines.
- Install commands match what BORG-418's release pipeline ships and the package names BORG-473 settles, not the canvas's samples.

### 8. Types, lint and tests

- **Types:** `site/tsconfig.json` extends `tsconfig.base.json`, so it has the same strict options, plus `Bundler` resolution and DOM libs, like the dashboard. It joins the root `tsconfig.json`'s references, so `tsc -b` checks `src/scripts/`, `src/code-theme.ts`, the config and the tests. `astro check`, from `@astrojs/check`, checks `.astro` files with the same config, and `make lint` runs it.
- **ESLint**, in the root flat config:
  - `.ts` files get `strictTypeChecked`, like every package.
  - `.astro` files get `eslint-plugin-astro`'s `recommended` and `jsx-a11y-strict` configs and better-tailwindcss (§4). Type-aware rules stay on `.ts` files, because typescript-eslint's project service doesn't read `.astro` files. That is why logic lives in `src/scripts/` and data modules, and `.astro` files hold markup.
- **Prettier** formats `.astro` files with `prettier-plugin-astro`, configured in the root `.prettierrc.json`.
- **Tests** run with Vitest. Each is written before its code:
  - `test/scripts/*.test.ts`: each behaviour in jsdom. Keys move between tabs, chips toggle `aria-pressed` and the hint, copy announces, pause sets the attribute, and a behaviour with no markup does nothing.
  - `test/snippets.test.ts`: §7.
  - `test/source.test.ts`: no `<style>` blocks, and `style` attributes set only custom properties (§4).
  - `test/output.test.ts`, which runs on `dist/` after a build: the §6 rules; every internal `href` resolves to a built page or an `id` on it; every page has one `h1`, a `lang` and a `<title>`; and the HTML holds the demo's final state (the terminal's last line, every wire).
- `pnpm --filter @koopla/site test` runs everything except the output test, so `make test` needs no site build. `pnpm --filter @koopla/site test:dist` runs the output test.

### 9. Lighthouse in CI

[Lighthouse CI](https://github.com/GoogleChrome/lighthouse-ci) (`@lhci/cli` 0.16, Apache-2.0, Lighthouse 13) runs against the built `dist/`. `site/lighthouserc.json` holds:

- **collect:** `staticDistDir: "dist"`, so LHCI serves the files itself, and a `url` list with one entry per page layout. BORG-415 lists `/`, and BORG-416 adds a docs page, `/spec/` and `/changelog/`. It uses Lighthouse's default mobile emulation with simulated throttling, the harder of the two presets and the one "fast on mobile" means, with `numberOfRuns: 3`.
- **assert:**
  - `categories:performance` and `categories:accessibility` at `minScore: 0.95` on every URL, judged on the median run (`aggregationMethod: "median-run"`)
  - `resource-summary:third-party:count` at 0 (§6)
  - `resource-summary:script:size` at no more than 20 KB transferred. This guards against a framework or a heavy library creeping in. BORG-416's ADR may raise it for docs pages if search needs script on load.
- **upload:** `target: "filesystem"`, into `site/.lighthouseci/` (gitignored). Never `temporary-public-storage`, which sends every report to a public third-party store.
- **Chrome:** CI's `ubuntu-latest` image ships Google Chrome, which LHCI finds itself. Locally, `CHROME_PATH` points at another binary, the same as the dashboard's e2e `CHROME`.
- 95 is the gate, and 100 is the target for accessibility. If performance turns out noisy on shared runners, raise `numberOfRuns` to 5 before anyone lowers the bar. If an entrance animation costs the score, the animation gives way.

### 10. Make targets and the CI job

| Target            | What it does                                                                                                                                                        |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `make build`      | Also runs `pnpm --filter @koopla/site build`, so a fresh clone still builds every package.                                                                          |
| `make lint`       | Also runs `pnpm --filter @koopla/site check` (`astro check`). ESLint and Prettier already cover `site/` from the root.                                              |
| `make test`       | Unchanged: `pnpm -r test` picks up the site's tests.                                                                                                                |
| `make site`       | Builds the site, then runs `test:dist` on `site/dist/`.                                                                                                             |
| `make lighthouse` | Needs `site`, then runs `pnpm --filter @koopla/site lighthouse` (`lhci autorun`). If no Chrome is found, it stops with a hint, as `lint-go` does for golangci-lint. |
| `make check`      | Becomes `lint all e2e lighthouse`.                                                                                                                                  |

`.github/workflows/ci.yml` gets one job, `site`. It runs the shared setup, then `make lighthouse` with `ASTRO_TELEMETRY_DISABLED: 1`. It uploads `site/dist/` as the artefact `site` and `site/.lighthouseci/` as `lighthouse`, both with `actions/upload-artifact` by major tag, `retention-days: 14`, and the reports even when the job fails (`if: always()`). The required `ci` job adds `site` to its `needs`. The job keeps `timeout-minutes: 10`; three runs of four pages take about two minutes.

### 11. Deploy: GitHub Pages from `main`

_(Amended in BORG-419. The first version made the site a CI artefact only, and left the host to a later decision.)_

- The deliverable is still `site/dist/`: plain static files that any static host can serve. Absolute URLs come from `site`, pages build to directories, and `404.html` sits at the root. Every CI run still uploads the `site` artefact, which is what the Designer and QA open to review a PR: `npx serve site/dist`, or LHCI's report.
- **The host is GitHub Pages.** `.github/workflows/pages.yml` runs on every push to `main` (and by hand): `make site`, so `test:dist` checks what ships, then `actions/upload-pages-artifact` and `actions/deploy-pages`, pinned by SHA because the deploy job holds a write token. The repository's Pages source is "GitHub Actions". It costs nothing, needs no account or secret outside the repo, and serves `404.html` and directory redirects (`/docs` to `/docs/`) as the build expects.
- **The domain is a repository setting.** The custom domain `koopla.dev` and "Enforce HTTPS" are set on the repository's Pages settings once DNS points at Pages. There is no `CNAME` file: Pages ignores it when a workflow deploys. The records: `A` on the apex to `185.199.108.153`, `185.199.109.153`, `185.199.110.153` and `185.199.111.153`; `AAAA` to `2606:50c0:8000::153`, `2606:50c0:8001::153`, `2606:50c0:8002::153` and `2606:50c0:8003::153`; `www` as a `CNAME` to `koopla-dev.github.io`. Pages redirects `www` to the apex.
- **`/install.sh`** is a copy of `release/install.sh` from `main`, which the workflow adds to the artefact (ADR-0029 §7). Pages can't redirect, and the script installs the latest stable release whichever copy runs.
- **Headers.** Pages serves HTTPS with its own `Cache-Control` (ten minutes, hashed assets included) and sets no custom headers, so the CSP, `Referrer-Policy` and long cache rules for hashed assets that the first version of this section planned can't be set as headers. The site already loads nothing from another origin (§6), which `test:dist` checks. A `<meta>` CSP is the fallback if the site ever needs one; moving to a host with header rules (Cloudflare Pages, Netlify) changes only the deploy job.

### 12. What BORG-416 adds on top

BORG-416 builds the docs, spec and changelog pages in this package, and ADR-0028 (PR #59) records its decisions. It inherits §1 to §11 as they are: the folder, Astro, the layout and header, tokens, fonts, code highlighting, copy buttons, the no-third-party rule, snippet checks, Lighthouse and the artefact. Its ADR decides only what is new:

- where the docs content lives (Markdown or MDX content collections under `src/content/`) and how pages and the sidebar are built from it
- how the spec page renders from `@koopla/spec` (versioned, an anchor per schema, never copied), and which files the spec package exports for it
- how the changelog is generated from BORG-418's release notes, with breaking changes called out
- search (Pagefind fits §6: a static index, built with the site, no service) and `llms.txt`
- its Lighthouse URLs, and a different script budget for search if it needs one

If BORG-416 needs to change something in this ADR, it updates this ADR in its own PR.

### 13. What the board shows that the build won't

These go into the Designer's page spec, and into "Known issues in the canvas" in `design/README.md` where the board is wrong:

- **The breaking change.** The issue asks for "two apps being connected by a rule, then a breaking change being caught". The terminal stops after `koopla pair`, and the `koopla test` tab only passes. The spec adds the caught change as further terminal steps, worded from the `koopla test` board and `design/specs/cli-test.md`.
- **Reduced motion and pausing.** These are §5's final state and pause control. The board has neither.
- **The manifest tab**, from §7, and **the package list**, which uses folder paths in `koopla-dev/koopla`, not separate repositories. Both are already in "Known issues in the canvas".
- **Contrast.** The code panels' line numbers (`#4A4F5A` on `#0E1014`) are 2.3:1. They are either decorative and hidden from assistive technology, or a different token. Lighthouse's accessibility audit runs axe, so text people need has to pass 4.5:1.
- **Links.** "Hub dashboard" in the footer has nowhere to go on a public site, since every hub serves its own dashboard. Docs, Spec and Changelog follow §3 until BORG-416 lands.

### 14. Delivery

This PR, in order:

1. This ADR, with ADR-0001's folder, workspace and licence tables, ADR-0008 §7's keyframes sentence and the ADR index.
2. The Designer's page spec, `design/specs/site-landing.md`, against the Main artboard: states, reduced motion, the pause control, keyboard use, small screens and WCAG 2.1 AA, plus §13's decisions.
3. The build: the package (§1 to §4, §8), the shared layout, the landing sections and the demo (§5), the snippets (§7), the CI job and make targets (§9 and §10), and `site/AGENTS.md` and `CLAUDE.md`. It also updates the root `AGENTS.md` (packages table, "Not built yet"), `LICENSING.md` and `design/README.md`'s artboard table. Screenshots go next to `landing.png`, with the Lighthouse report from the `lighthouse` artefact.
4. Copy about MCP servers comes last, matched to what PR #51 (BORG-414) merges.

## Options considered

- **Vite and React, prerendered, reusing the dashboard's stack.** The team knows it, but React would either hydrate on every page or need a hand-built prerender step. The docs would also need a Markdown, routing and highlighting pipeline we'd write ourselves. Astro gives static HTML with no runtime and a Markdown pipeline, and it runs on the same Vite and Tailwind. Rejected.
- **Starlight (Astro's docs theme).** It is a fast start for the docs, but it brings its own layout, components and design system, and matching the Docs artboards would mean overriding most of it. Rejected: BORG-416 builds its layout from the artboards on plain Astro.
- **VitePress or Docusaurus.** These are single-page apps with Vue or React runtimes, and their default themes would fight the canvas. VitePress would also add a third UI framework to the repo. Rejected.
- **Eleventy.** Its output is static with no JS and it is mature, but its templates (Nunjucks, Liquid, WebC) aren't typechecked, so `tsc --strict` would stop at every template. Tailwind and Vite would be wired by hand. Rejected.
- **Hugo or Zola.** Each is a fast single binary, but its templates are untyped and it adds a toolchain outside pnpm and Go. The snippet checks would also run in a different language from `@koopla/spec`. Rejected.
- **Hand-written HTML and a build script.** No dependencies, but the docs need Markdown, highlighting, layouts and routing, so we would end up writing a static-site generator. Rejected.
- **Two packages (`website/` and `docs-site/`) or a `docs/` folder.** Two packages would duplicate the header, footer, fonts and theme, or need a third shared package, for one origin. `docs/` already holds the ADRs. Rejected.
- **AGPL for the site, as "everything else" in ADR-0001 §7.** Docs code is meant to be copied into apps, as the examples are, and the site ships nothing from the hub. MIT. Rejected.
- **A hand-rolled Lighthouse script on `lighthouse` and `chrome-launcher`.** It would be our own code for runs, medians, assertions and reports, all of which LHCI already has. Rejected.
- **`treosh/lighthouse-ci-action`, or PageSpeed Insights.** The action is another pinned third-party action, and it hides the command from `make`, so CI would no longer equal a local run (ADR-0001 §8). PageSpeed needs a deployed URL and an outside service. Rejected.
- **Canvas-style animation: content hidden until a script or animation shows it.** It fails reduced motion and no-JS readers (the known canvas issue), and it risks Lighthouse's LCP. Rejected for §5's final-state HTML.

## Consequences

- koopla.dev has one stack and one set of rules. BORG-416 starts from a working layout, header, tokens, highlighting, copy buttons and CI gate, and decides only its content pipeline.
- A third kind of source file, `.astro`, joins the repo. Its type checking is `astro check` rather than `tsc`, and type-aware lint rules don't reach it, so logic stays in `.ts` modules.
- CI gains one job of about two to three minutes, and `make check` now needs Google Chrome locally, as the dashboard's e2e already does.
- The landing page works without JavaScript and under reduced motion by construction. The board's animation timings are kept, but its hide-until-animated pattern is not.
- Lighthouse scores on shared runners can wobble by a few points. The gate uses the median of three runs, and the fix for noise is more runs, not a lower bar.
- koopla.dev deploys from `main` to GitHub Pages on every merge (§11). Pages sets no custom headers, so the site's no-third-party rule is enforced by the build's checks, not by a CSP header.

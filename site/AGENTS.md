# site/: guide for coding agents

`@koopla/site`: koopla.dev, a static Astro site styled with Tailwind 4 and the design tokens. MIT and private, it builds to `site/dist/`, and `.github/workflows/pages.yml` deploys it to GitHub Pages on every push to `main`, with `release/install.sh` added as `/install.sh` (ADR-0027 §11). It has the landing page (`/`, BORG-415, built to `design/specs/site-landing.md`), the docs (`/docs/`), the CLI reference and error pages generated from the code's catalogues (`/docs/cli/`, `/docs/errors/`), the spec page rendered from `@koopla/spec` with a reference page per schema (`/spec/`), the changelog with its RSS feed (`/changelog/`), search, a Markdown twin of every docs page, `llms.txt` and the 404 (BORG-416, built to `design/specs/site-docs.md`). [ADR-0027](../docs/adr/0027-site-package-astro-tokens-demo-and-lighthouse.md) sets the package, the styles, the demo, the checks and Lighthouse; [ADR-0028](../docs/adr/0028-docs-spec-and-changelog-pages.md) adds the docs, spec and changelog on top. Read both before you add code.

## Commands

Run from the repo root.

```sh
pnpm --filter @koopla/site dev                          # Astro dev server (search needs a build: Pagefind indexes dist/)
pnpm --filter @koopla/site build                        # astro build, then Pagefind, into site/dist
pnpm --filter @koopla/site test                         # Vitest: Markdown plugins, scripts in jsdom, snippets, content against its sources; needs make build-cli
pnpm --filter @koopla/site test:dist                    # checks dist/: origins, storage, links, h1, final state, printed URLs, koopla commands, schemas, llms.txt, search
pnpm --filter @koopla/site check                        # astro check: types in .astro files
pnpm --filter @koopla/site e2e                          # after build: landing spec §16's screenshots beside landing.png, axe and the Tab order in site/e2e-output/
pnpm --filter @koopla/site release-notes 0.1.0 [--json] # the GitHub Release body for one release file
make site                                               # builds what the site imports, the site, then test:dist
make lighthouse                                         # make site, then Lighthouse CI (3 runs) into site/.lighthouseci/
pnpm exec eslint --max-warnings 0 site
pnpm exec prettier --check site
make check                                              # before you push
```

- The build imports `koopla/reference` and `@koopla/spec/validate` from their `dist/`: `make site` builds them first; on their own, run `make build-cli`.
- `make lighthouse` and `e2e` need Google Chrome. Set `CHROME_PATH` (Lighthouse) or `CHROME` (e2e) to another binary. The e2e runs locally only; CI's `site` job runs `make lighthouse` and uploads `site` (the build) and `lighthouse` (the reports).
- Every script sets `ASTRO_TELEMETRY_DISABLED=1`.

## Boundaries

- **Depends inward only:** `@koopla/design` (tokens), `@koopla/spec` (the README, schemas, checker and `problem-codes.json`) and `koopla/reference` (the registry and codes, for the docs build only). Nothing imports the site. Like the examples, it is MIT, so it never imports AGPL code. The spec is read from the package root, never copied (`src/sources/spec.ts`).
- **One frame.** `src/layouts/Base.astro` is every page's `<head>`, skip link, `Header` and `Footer`. `Header` has two variants: `landing` (Main.dc.html) and `docs` (the sticky one the docs, spec, changelog and 404 share). The landing page's `<main>` is Base's; the other pages draw their own `<main id="content">` beside their sidebars. `src/links.ts` is where every link goes.
- **The HTML is the final state** (ADR-0027 §5). The whole terminal session, every wire, every tab panel and the ticker are in the built HTML. Animations are CSS, declared only under `prefers-reduced-motion: no-preference`, and an entrance's keyframes start from hidden with `backwards` fill. Without JS or under reduced motion, every page reads in full. `test:dist` checks it.
- **Scripts only add interaction.** One module per behaviour in `src/scripts/` (`copy`, `tabs`, `trace`, `replay`, `motion`, `search`, `toc`, `filter`), each finding its markup by a `data-*` attribute and doing nothing without it. `site.ts` is the one entry that `Base.astro` loads. Each module takes its browser dependencies (clipboard, `IntersectionObserver`, Pagefind) as options, so `test/scripts/` drives it in jsdom. `copy.ts` and `tabs.ts` document their markup at the top: every Copy button and every tab group on the site, the landing page's and the docs' code blocks alike, uses that one contract.
- **One Markdown pipeline,** `src/markdown/pipeline.ts`, not Astro's processor. Pages pass a source's body to `renderHtml`; twins, `llms-full.txt` and `release-notes` use `renderTwin` from the same module. Directives are a closed set (`note`, `tip`, `warning`, `steps`, `cards`, `event`/`events`); an unknown one fails the build. To nest one, as a `:::tip` inside the steps, give the outer fence more colons (`::::steps` … `::::`): a fence that closes nothing fails too. Every docs code block comes from `src/markdown/code.ts`. Spec-only plugins are in `src/markdown/spec.ts`.
- **One code theme.** `src/code-theme.ts` is the Shiki theme and highlighter for every code block on the site, built from the tokens; code that isn't a grammar (terminal blocks, usage lines, schema JSON) takes its colours from the same roles (`codeClass`).
- **Content:** `src/content/docs/*.md` (front matter `title`, `description`), `src/content/docs/cli/<command>.md` (no front matter; the registry gives the rest), `src/content/errors/<slug>.md` (front matter `title`; `## Why it happens`, then `## What to try`), `src/content/releases/<version>.md` (`src/releases/format.ts`, written by BORG-418's drafter), `src/data/next.yaml` (optional). The sidebar is `src/nav.ts`. A new CLI command or error code needs its page in the same PR: `test/content/` fails otherwise.
- **Code shown is checked.** In the docs, `file="<repo path>"` must equal the file, and `check="manifest"` or `check="rule"` must pass the spec's checker. The landing page's documents live in `src/snippets/` and pass `@koopla/spec/validate` in `test/snippets.test.ts`, which also checks each is a cut of the example app's file (ADR-0027 §7). CLI transcripts (`snippets/session.ts`) are written in the CLI's words, from a real run, in the `{role text}` notation that `transcript.ts` parses. When the CLI's output changes, run the session again and update it.
- **Styles:** token utilities only. `src/styles/theme.css` holds what isn't a token (sizes, breakpoints, the graph's `cqw` sizes, keyframes, compositions), each with a comment naming the artboard or spec section; Markdown's plain elements are styled in `src/styles/prose.css`. No `<style>` blocks, and a `style` attribute sets custom properties only (`--delay`, `--x`): `test/source.test.ts` enforces it, and ESLint's better-tailwindcss rejects unknown classes and values that aren't tokens. Dark only. Breakpoints: `sm` 380 px, `md` 760 px, `lg` 1024 px, `xl` 1200 px.
- **Nothing from another origin**, no cookies and no storage (ADR-0027 §6). Fonts are bundled from `@fontsource`. `test:dist` and Lighthouse's third-party count enforce it.
- Shared geometry and copy that a script also needs (the graph's apps, wires and trace hint) live in data modules under `src/components/landing/`, imported by both the component and the script.
- The target is WCAG 2.1 AA. Each page's keyboard order, states and names are in its spec. Lighthouse gates performance and accessibility at 95 on the median of three runs on the landing page, a docs page, the spec page, a schema page and the changelog; 100 is the target.

## Designs

Tokens: `design/tokens.json`. A UI PR shows screenshots next to the matching PNG (`pnpm --filter @koopla/site e2e` makes the landing page's) and names any deviation with a reason.

| Page      | Artboard                                                                  | Spec                           |
| --------- | ------------------------------------------------------------------------- | ------------------------------ |
| Landing   | `design/artboards/site/landing.png` (`design/source/Main.dc.html`)        | `design/specs/site-landing.md` |
| Docs      | `design/artboards/site/docs.png` (`design/source/Docs.dc.html`)           | `design/specs/site-docs.md`    |
| Spec      | `design/artboards/site/spec.png` (`design/source/Spec.dc.html`)           | `design/specs/site-docs.md`    |
| Changelog | `design/artboards/site/changelog.png` (`design/source/Changelog.dc.html`) | `design/specs/site-docs.md`    |

The schema reference, CLI and error pages, the search dialog and the 404 have no board: `design/specs/site-docs.md` §5, §7 to §10 specify them from the boards' patterns.

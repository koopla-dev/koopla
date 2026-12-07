# site/: guide for coding agents

`@koopla/site`: koopla.dev, a static Astro site styled with Tailwind 4 and the design tokens. MIT and private, it builds to `site/dist/`, and hosting is not decided yet. Today it has the landing page (BORG-415, built to `design/specs/site-landing.md`) and the 404 page. The docs, spec page and changelog come in BORG-416. [ADR-0027](../docs/adr/0027-site-package-astro-tokens-demo-and-lighthouse.md) sets the package, the styles, the demo, the checks and Lighthouse. Read it before you add code.

## Commands

Run from the repo root.

```sh
pnpm --filter @koopla/site dev          # Astro dev server
pnpm --filter @koopla/site build        # builds to site/dist
pnpm --filter @koopla/site test         # Vitest: scripts in jsdom, snippets, sources; needs make build-spec
pnpm --filter @koopla/site test:dist    # checks the built pages in dist/: origins, storage, links, h1, final state
pnpm --filter @koopla/site check        # astro check: types in .astro files
pnpm --filter @koopla/site e2e          # after build: spec §16's screenshots beside landing.png, axe and the Tab order in site/e2e-output/
make site                               # build, then test:dist
make lighthouse                         # make site, then Lighthouse CI (3 runs) into site/.lighthouseci/
pnpm exec eslint --max-warnings 0 site
pnpm exec prettier --check site
make check                              # before you push
```

- `make lighthouse` and `e2e` need Google Chrome. Set `CHROME_PATH` (Lighthouse) or `CHROME` (e2e) to another binary. The e2e runs locally only; CI's `site` job runs `make lighthouse` and uploads `site` (the build) and `lighthouse` (the reports).
- Every script sets `ASTRO_TELEMETRY_DISABLED=1`.

## Boundaries

- It imports `@koopla/design` (tokens) and `@koopla/spec` (the checker, in tests). Nothing imports the site. Like the examples, it is MIT, so it never imports AGPL code.
- **The HTML is the final state** (ADR-0027 §5). The whole terminal session, every wire, every tab panel and the ticker are in the built HTML. Animations are CSS, declared only under `prefers-reduced-motion: no-preference`, and an entrance's keyframes start from hidden with `backwards` fill. Without JS or under reduced motion, the page rests complete. `test:dist` checks it.
- **Scripts only add interaction.** One module per behaviour in `src/scripts/` (`copy`, `tabs`, `trace`, `replay`, `motion`), each finding its markup by a `data-*` attribute and doing nothing without it. `site.ts` is the one entry that `Base.astro` loads. Each module takes its browser dependencies (clipboard, `IntersectionObserver`) as options, so `test/scripts/` drives it in jsdom.
- **Styles:** token utilities only. `src/styles/theme.css` holds what isn't a token (sizes, breakpoints, the graph's `cqw` sizes, keyframes, compositions), each with a comment naming the artboard or spec section. No `<style>` blocks, and a `style` attribute sets custom properties only (`--delay`, `--x`): `test/source.test.ts` enforces it, and ESLint's better-tailwindcss rejects unknown classes and values that aren't tokens.
- **Nothing from another origin**, no cookies and no storage (ADR-0027 §6). Fonts are bundled from `@fontsource`. `test:dist` and Lighthouse's third-party count enforce it.
- **Snippets are real** (ADR-0027 §7). Documents live in `src/snippets/` and pass `@koopla/spec/validate` in `test/snippets.test.ts`, which also checks each is a cut of the example app's file. CLI transcripts (`snippets/session.ts`) are written in the CLI's words, from a real run, in the `{role text}` notation that `transcript.ts` parses. When the CLI's output changes, run the session again and update it. Code is highlighted at build time by Shiki with the token theme in `src/code-theme.ts`.
- Shared geometry and copy that a script also needs (the graph's apps, wires and trace hint) live in data modules under `src/components/landing/`, imported by both the component and the script.
- Links to pages that don't exist yet go to GitHub, from `src/links.ts`. BORG-416 swaps them as its pages land; `test:dist` fails on an internal link that doesn't resolve.
- The target is WCAG 2.1 AA. The landing page's keyboard order, states and names are in its spec (§13, §14). Lighthouse gates performance and accessibility at 95 on the median of three runs; 100 is the target.

## Designs

Tokens: `design/tokens.json`. A UI PR shows screenshots next to the matching PNG (`pnpm --filter @koopla/site e2e` makes them) and names any deviation with a reason.

| Page    | Artboard                                                           | Spec                           |
| ------- | ------------------------------------------------------------------ | ------------------------------ |
| Landing | `design/artboards/site/landing.png` (`design/source/Main.dc.html`) | `design/specs/site-landing.md` |

BORG-416 adds the Docs, Spec and Changelog artboards (`docs.png`, `spec.png`, `changelog.png`).

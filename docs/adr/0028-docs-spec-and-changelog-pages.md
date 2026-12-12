# ADR-0028: The docs, the spec page and the changelog: content, generation, search and llms.txt

- **Status:** Accepted
- **Date:** 2026-12-07
- **Issue:** BORG-416

## Context

BORG-416 builds the part of koopla.dev that a developer, or their coding agent, reads to connect an app without asking anyone: the docs, the spec page and the changelog. Three artboards set the target: **Site: Docs** (`design/source/Docs.dc.html`), **Site: Spec** (`Spec.dc.html`) and **Site: Changelog** (`Changelog.dc.html`).

[ADR-0027](0027-site-package-astro-tokens-demo-and-lighthouse.md) (BORG-415) decides the site package that the landing page and these pages share: the folder, Astro, the tokens, fonts, the Lighthouse check and the build artefact. This ADR decides what is particular to the docs, the spec page and the changelog. Six constraints shape it:

- **Contracts are never hand-copied.** The spec page is rendered from `spec/README.md` ([ADR-0003 §1](0003-spec-layout-versioning-and-consumption.md#1-layout)), and the schemas' `$id` URLs should resolve on the site ([ADR-0003](0003-spec-layout-versioning-and-consumption.md#consequences)).
- **The repo already prints koopla.dev URLs.** Every CLI error and warning ends with `koopla.dev/docs/errors/<code>` (`docsUrl` in `cli/src/kit/codes.ts`). Every hub and SDK problem's `type` is `https://koopla.dev/docs/errors/<code>`. `koopla <command> --help` links `koopla.dev/docs/cli/<command>`, and the dashboard, the CLI and the spec link `/docs`, `/docs/quickstart`, `/docs/manifest`, `/docs/contracts`, `/spec/0.1/` and `/changelog`. About 90 of these URLs exist today, and each one is a promise that the site must keep.
- **The changelog comes from BORG-418's release notes**, with breaking changes called out.
- **Search, copy buttons and an `llms.txt`**, on a static site with no tracking (BORG-415).
- **The quickstart must work.** "A new user gets from install to a working rule using only the docs." The quickstart's apps and rule live in `examples/`, and `make e2e` runs them on every PR ([ADR-0018](0018-example-apps-and-the-end-to-end-test.md)).
- **The quality bar.** Pages match their artboards, values come from the tokens, and every generated part has a test.

## Decision

### 1. Where it lives, and what ADR-0027 decides

The docs, spec and changelog are routes in the **same Astro project as the landing page**: `site/` (`@koopla/site`, MIT), one static build, one origin. ADR-0027 owns the package: its folder and licence, the Astro and Tailwind setup, the layout and header, fonts, code highlighting, the no-third-party rule, the Lighthouse job, the make targets and the build artefact. This ADR inherits all of it and relies on these parts in particular:

- **No UI framework** (ADR-0027 §2, §5). Pages are `.astro` components. Interaction comes from plain TS modules in `src/scripts/`, one behaviour each, which find their markup by a `data-*` attribute. Logic lives in `.ts` modules, and `.astro` files hold the markup.
- **Code highlighting** uses Shiki at build time with the Koopla theme in `src/code-theme.ts`, which is built from the tokens. **Copy** uses the shared `copy.ts` (ADR-0027 §5).
- **Tokens and dark only** (ADR-0027 §4). Values that are not tokens go in `src/styles/theme.css`, each with the name of its artboard.
- **Nothing from another origin, no cookies and no browser storage** (ADR-0027 §6), checked by `test/output.test.ts` on `dist/`.
- **Pages are directories** with `trailingSlash: "always"` (ADR-0027 §2). A printed URL without the slash reaches the page through the host's directory redirect, which GitHub Pages does ([ADR-0027 §11](0027-site-package-astro-tokens-demo-and-lighthouse.md#11-deploy-github-pages-from-main), amended in BORG-419).

If ADR-0027 changes any of these, it wins, and this ADR is updated in the PR that notices the difference.

**How the docs sit on ADR-0027's package** _(amended when this PR was rebased onto #57)_. There is one of each shared piece, and the docs extend it rather than adding a second:

- **One frame.** `Base.astro` takes the docs pages' props (`twin`, `canonical`, `noindex`, `feed`, `section`, `exact`) and a `header` prop. `Header.astro` has two variants, as the Designer's spec §1.1 says: `landing` (Main.dc.html) and `docs`, the sticky header with the search trigger. The landing page keeps Base's `<main id="main">`; the docs, spec, changelog and 404 draw their own `<main id="content">` beside their sidebars, and the skip link targets it. Every page has ADR-0027's footer. The docs spec's 404 (§10) replaces the landing spec's (§13).
- **One code theme.** `src/code-theme.ts` gains the roles the docs boards use (`keyword` in `status.info`, `muted` in `text.muted`), the TypeScript, JavaScript, shell and HTTP grammars, and the JavaScript regex engine, so it runs the same in Node and the tests. As on all three boards, a JSON string is coloured whole, quotes included, and a YAML key is a key even where YAML 1.1 reads it as a boolean (`on`). Terminal blocks, usage lines and the schema JSON, which aren't a grammar, take the same roles through `codeClass`.
- **One `copy.ts` and one `tabs.ts`**, ADR-0027's markup contracts, extended compatibly. A `[data-copy-box]`'s value names what it copies ("code", "link", "$id"; empty is "command") for the failure message, its label's own text is the idle word ("Copy link"), and a box without `[data-copy-source]` says it couldn't copy instead of selecting. Tab groups with the same non-empty `data-tabs` value switch together. A docs tab group is ADR-0027's markup: a hidden tablist, then a panel per block under its own label bar (`[data-tab-heading]`), so without JS every block shows under its label. Copy states and timings are ADR-0027's ("Copied" for 1.6 s; "Select it" for 3 s, with the code selected).
- **One script entry.** `search.ts`, `toc.ts` and `filter.ts` are wired in `site.ts` beside ADR-0027's behaviours; each is a no-op without its markup. The bundle is 6 KB gzipped; Pagefind loads only when someone searches.
- **One set of breakpoints**, ADR-0027's: `md` is 760 px and `xl` 1200 px. The docs' "760px and below" layouts apply below 760 px, and their 1200 px three-column layout is `xl:`.

**Markdown uses our own `unified` pipeline, not Astro's processor.** Astro 7's default Markdown processor is Sätteri, which takes no remark or rehype plugins. Rather than configure `markdown.processor: unified(…)`, the site renders every Markdown source through one module, `src/markdown/pipeline.ts` (remark-parse, remark-gfm, remark-directive, our plugins, remark-rehype, rehype-stringify). Pages pass a file's body to it and insert the HTML. The same module renders the Markdown twins (§9) and runs in plain Node for `release-notes` (§5) and the tests, so the HTML, the twin and the release body can't come from different processors. _(Amended in the build: the first draft configured Astro's processor.)_ This was checked while writing this ADR. A spike built `spec/README.md` and a docs page with Astro 7.4.14, Tailwind 4.3.5 and `@koopla/design/tailwind.css`, then indexed the output with Pagefind 1.6.0. Heading ids matched GitHub's (`1-overview`, `8-the-hubs-api`), so the README's own links work on the site unchanged.

What this ADR adds to `site/`:

```text
site/
├── src/
│   ├── sources/            reads the content (import.meta.glob) and the spec (from @koopla/spec, §4), checked with Zod
│   ├── content/
│   │   ├── docs/           one .md per docs page; cli/<command>.md for the CLI's prose (§6)
│   │   ├── errors/         one .md per error page (§6)
│   │   └── releases/       one .md per release: the changelog's source (§5)
│   ├── data/next.yaml      the changelog's "Coming next" card (§5), optional
│   ├── releases/format.ts  the release file's schema, plain Zod (§5)
│   ├── nav.ts              the docs sidebar: groups and pages, in order
│   ├── markdown/           the remark and rehype plugins (§3, §4) and the Markdown twin (§9)
│   ├── pages/              docs/, spec/, changelog/, llms.txt, llms-full.txt
│   └── scripts/            new behaviours: search.ts, toc.ts, filter.ts, wired in ADR-0027's site.ts
├── scripts/release-notes.ts  prints one release's GitHub Release body (§5)
└── test/                   unit and content tests, and more checks in test:dist (§12)
```

### 2. Routes

| URL                                        | Page                                                       | Source                                                                         |
| ------------------------------------------ | ---------------------------------------------------------- | ------------------------------------------------------------------------------ |
| `/docs/`                                   | Introduction                                               | `content/docs/index.md`                                                        |
| `/docs/<page>/`                            | A docs page (`quickstart`, `manifest`, `contracts`, …)     | `content/docs/<page>.md`                                                       |
| `/docs/cli/`, `/docs/cli/<command>/`       | The CLI reference, one page per command                    | the CLI's registry, plus `content/docs/cli/<command>.md` (§6)                  |
| `/docs/errors/`, `/docs/errors/<code>/`    | Every error and warning code                               | the CLI's catalogue and `spec/problem-codes.json`, plus `content/errors/` (§6) |
| `/spec/`                                   | The current spec version, with a canonical link to its URL | `@koopla/spec` (§4)                                                            |
| `/spec/<version>/`                         | One spec version                                           | `README.md` of that version                                                    |
| `/spec/<version>/<name>.schema.json`       | The schema, byte for byte: its `$id`                       | `@koopla/spec`                                                                 |
| `/spec/<version>/schemas/<name>/`          | The schema reference, an anchor per definition             | the same schema                                                                |
| `/changelog/`, `/changelog/rss.xml`        | The changelog and its feed                                 | `content/releases/` (§5)                                                       |
| `/llms.txt`, `/llms-full.txt`, `<page>.md` | For coding agents                                          | the same sources (§9)                                                          |

`/docs/cli/<command>` is the command path joined with `-` (`rules-apply`), as `cli/src/router/help.ts` prints it. `/docs/errors/<code>` drops the CLI's `E-` or `W-` prefix, lower-cases the code and turns `_` into `-`, as `docsUrl` and the hub's `newProblem` print it. The site imports `docsUrl` instead of repeating the rule (§6). `/install.sh` is BORG-418's path. The site keeps it free.

### 3. Docs content: Markdown with a closed set of directives

- **Docs pages are Markdown (`.md`), not MDX.** Each page's front matter holds `title` and `description`, checked by a Zod schema in `src/sources/schema.ts`. Markdown stays readable on GitHub, Prettier formats it safely, and it turns back into clean Markdown for agents (§9). MDX would bring imports and JSX into content, and neither of those has a Markdown form.
- **Components are directives** ([remark-directive](https://github.com/remarkjs/remark-directive)): container `:::name` and leaf `::name{…}`. The set is closed. It is defined in one module, and each directive has an HTML rendering and a Markdown rendering. An unknown directive fails the build. The Designer's spec fixes the set. The artboards need a callout (`note` and `tip`), numbered `steps`, the `cards` under "Next steps", and the quickstart's sample `event` row.
- **The sidebar is one ordered list in `src/nav.ts`.** Each entry is a group or a page id. A test fails when a docs page is missing from the nav, appears twice, or the nav names a page that doesn't exist. The CLI and error pages have their own indexes (§6) and are not listed in the nav one by one.

**Code blocks are rendered at build time** with ADR-0027's Shiki theme. A Markdown code block and the `CodeBlock` component produce the same markup from one renderer, so the docs and the landing page can't drift apart. Fence meta, which GitHub ignores, adds four features:

- `title="…"` puts a label in the block's header (`Terminal`, `rules/invoice-on-order.yaml`).
- Consecutive blocks that each have a `title` form **one tabbed block** (`Docker` and `Binary`, `npm` and `pnpm`), using ADR-0027's `tabs.ts`. Tab groups with the same labels switch together on the page. The choice lasts for the page view only, because the site keeps nothing in browser storage (ADR-0027 §6).
- `file="<repo path>"` **checks the block against a file in the repo**: a test fails unless the block equals the file. The quickstart shows `examples/rules/invoice-on-order.yaml` and the example apps' code this way, so what the docs show is what `make e2e` runs. This is the same rule as the README fixtures in [ADR-0003 §5](0003-spec-layout-versioning-and-consumption.md#5-the-spec-checks-itself), applied to docs.
- `check="manifest"` or `check="rule"` **runs a block through the spec's checker** (`checkManifest`, `checkRule` from `@koopla/spec/validate`), as ADR-0027 §7 does for the landing page's snippets. Use it on a manifest or rule that isn't a whole file in `examples/`, such as a cut-down sample. A block the spec rejects fails the tests.

**Terminal blocks use the `console` language**, as `spec/README.md` already does. A line that starts with `$ ` is a command. The page hides the `$ `, to match the artboard. Every other line is output and is styled as output.

**Copy copies only what a reader should paste.** The renderer works out each block's copy text at build time and stores it in a `data-copy` attribute: the whole code, or for `console` blocks only the command lines, without `$ `. `copy.ts` writes that attribute and computes nothing itself, and the rule has unit tests.

### 4. The spec page: rendered from `@koopla/spec`, versioned, every schema linkable

**Source.** The site reads the spec through the package, never through `../spec`. It resolves the package root with `import.meta.resolve("@koopla/spec/package.json")` ([ADR-0001 §3](0001-monorepo-layout-and-toolchain.md#3-typescript-one-pnpm-workspace)) and gives that folder to Astro's content loader. Nothing from the spec is copied into `site/`.

**Versions.**

- The current version is `spec/README.md` with `spec/*.schema.json`. A frozen version is `spec/<version>/`. ADR-0003 §2 now says that the frozen version's `README.md` moves into that folder with its schemas, so each version keeps its prose.
- `/spec/<version>/` exists for each version. `/spec/` renders the newest version whose status is not Draft, or the draft when there is none, with `<link rel="canonical">` pointing to that version's URL. No redirect is needed, so the page works on any host.
- **The header comes from the line under the README's title:** `**Specification** · Draft · version 0.1 · Apache-2.0 · Last updated 7 December 2026`. A strict parser reads the status, version, licence and date, and the build fails if the line doesn't match. It also fails if the version differs from the `koopla` const and the `$id`s of the schemas beside it. The prose is the source, and the schemas check it.
- Only the newest version is indexed for search (§7). Older versions carry `data-pagefind-ignore`.

**From README to page.** These rehype plugins apply to the spec only. Each one changes how the page looks, never what the spec says:

- **Headings** keep GitHub's slugs, so the README's own links (`#6-versioning-and-compatibility`) work. The `## Contents` section is dropped, because the generated left-hand contents replace it. A section number such as `1.` or `A.` is rendered as the artboard's number.
- **RFC 2119 keywords.** A `<strong>` whose whole text is MUST, MUST NOT, SHOULD, SHOULD NOT or MAY becomes the artboard's keyword badge. The README already writes them in bold.
- **Relative links are rewritten.** A link to `*.schema.json` goes to that version's published schema. A link to `x.schema.json#/$defs/Name` goes to the reference page's anchor. Any other repo path goes to GitHub: at `main` for the draft, or at the release tag for a frozen version. A relative link to a file that doesn't exist fails the build.
- **`<!-- fixture: … -->` comments** stay invisible. Consecutive code blocks with `title` meta become tabs (§3). The Spec artboard's "Request, Response, Error" tabs come from adding titles to the README's §7 blocks.
- **The one diagram.** README §1 is a `mermaid` block. Running Mermaid in the browser costs about 700 KB, and rendering it at build time needs a headless browser. The plugin instead renders the subset the spec uses: `flowchart LR` with a single chain of nodes, each with a label and an optional second line after `<br/>`. It produces the artboard's boxes and connectors as HTML. Any other Mermaid in the spec fails the build, so the next diagram needs either an extension to this renderer or a decision here.

**Every schema is linkable.**

- **The published schemas.** For each version the build copies every `*.schema.json` to `/spec/<version>/<name>.schema.json`, byte for byte. A post-build test checks that each `$id` equals its URL and that the bytes match the package's. Editors can then load `$schema` from the network, as README appendix A promises. The page's "JSON Schema ↓" link downloads `manifest.schema.json`.
- **The schema reference pages.** `/spec/<version>/schemas/<name>/` renders a schema's root and then each `$defs` entry in the order it appears in the file. Each entry shows its name, its `description` and its JSON, highlighted.
  - **Anchor ids are the JSON Pointer**, so the fragment is exactly what a `$ref` says: `/spec/0.1/schemas/manifest/#/$defs/action`. An HTML id may contain `/` and `$`.
  - **`$ref` values in the rendered JSON are links**, to the same page or, for a reference into another schema, to that schema's page.
  - This covers every schema, including `hub-api.schema.json`'s 100 definitions, without making the spec page longer. These pages have no artboard, so the Designer specs them from the Spec artboard's code block and table styles.

### 5. The changelog: one file per release, written by BORG-418's pipeline

**The source is `site/src/content/releases/<version>.md`**, one file per release. Release notes are site content. The release pipeline (BORG-418) writes the file, and the site renders it. The format:

```md
---
version: 0.1.0 # semver without "v". Must equal the file name
date: 2026-12-06 # the release date
title: First public preview
changes:
  - kind: added # added | changed | deprecated | removed | fixed | security
    area: hub # hub | cli | sdk | spec: the artboard's filters
    text: Contract checks on every publish, with automatic rule pausing # one line; inline Markdown
    pr: 45 # optional
  - kind: changed
    area: cli
    text: "`koopla rules apply` takes the folder, not a file"
    breaking: true # optional, default false
    migrate: Pass `rules/` instead of each file. # required when breaking
---

The first release we recommend trying with real apps. …
```

- **The body is the summary** in Markdown. It may use the docs' directives (§3), for example the artboard's event rows that show a breaking change being caught.
- **The schema is plain Zod in `site/src/releases/format.ts`**, the format's only definition. The changelog page (through `src/releases/load.ts`) and `scripts/release-notes.ts` import it, so it runs outside Astro too. It fails on a wrong `kind` or `area`, a missing `migrate`, a file name that differs from `version`, an empty `title` or an empty body. BORG-418's drafter leaves the title and summary empty on purpose, so nobody can tag a draft nobody edited.
- **Content tests** check that versions are unique, that newer versions have later dates, and that a release with a breaking change bumps the major version, or the minor version while the major is 0.

**Breaking changes are called out.**

- A release with any `breaking` change lists those changes first, under their own heading, each with its `migrate` line.
- Each breaking change also carries a breaking badge in its usual group.
- The release's version gets a marker, and the RSS item gets a "Breaking changes" section.
- The Designer specs how they look. The danger style of the Spec artboard's `breaking · major` badge is the starting point.

**Rendering.**

- `/changelog/` lists releases newest first, and the newest is marked "Latest".
- The All, Hub, CLI, SDKs and Spec chips filter by `area` on the client. Without JavaScript every change shows.
- `/changelog/rss.xml` (`@astrojs/rss`) has one item per release.
- `pnpm --filter @koopla/site release-notes <version>` prints the same release as Markdown for the GitHub Release body, so the GitHub Release and the changelog page can't disagree.

**`release-notes`, the command the release workflow calls.** It is a plain Node script (`node scripts/release-notes.ts`). It needs no Astro build and no network, because the release dry run calls it on every release PR. It renders the body through the same directive module as the Markdown twins (§9).

- **With no flags** it prints only the body.
- **`--json`** prints `{"version", "title", "body"}`, where `body` is the GitHub Release Markdown.
- **When the file is missing or fails the schema**, it exits 1 and prints one line that names the file and the field.

**The boundary with BORG-418 ([ADR-0029](0029-release-pipeline-artefacts-signing-dry-runs-and-notes.md)).**

- **ADR-0029 owns the drafting.** Each PR's `## Changelog` section holds `changes[]` items in this format, without `pr`. The drafter collects the sections of the PRs merged since the last stable tag, adds `pr`, and writes `<version>.md`.
- **ADR-0029 also owns the review and the tag:** the draft is edited and reviewed in the release PR, and the tag comes after. A prerelease tag such as `v0.1.0-rc.1` uses `0.1.0.md`.
- **The site owns the format, its checks and every rendering:** the page, the RSS feed and the GitHub Release body. ADR-0029 never parses the file itself.

If ADR-0029 needs a field this format lacks, it adds the field here and to `format.ts` in the same PR.

**"Coming next"** is `src/data/next.yaml`: the next version, a title, a summary, and items with a `progress` from 0 to 100. The Product Manager keeps it current, and the card is not shown when the file is absent. Progress is a stated estimate, not a measurement. The file says so in a comment, so nobody mistakes it for one.

### 6. The CLI reference and the error pages

Both are generated from the catalogue that the code itself uses. Prose is added beside the catalogue, never instead of it. Two exports make the catalogues readable to the site:

- **`@koopla/cli/reference`.** This is a new subpath export of `@koopla/cli`. It returns plain data built from the registry in `cli/src/commands/index.ts` and from `cli/src/kit/codes.ts`. For each command: the path, group, summary, arguments, flags with their help lines, and formats. For each code: the code, summary, exit code and `docsUrl`. `koopla --help` and the docs then come from one registry ([ADR-0006 §4](0006-cli-structure-output-kit-and-errors.md#4-commands-the-router-and-the-host)). The export is for the docs build. It is not a stable API, and the CLI's `AGENTS.md` says so.
- **`spec/problem-codes.json`.** This is new: every problem `code` a hub or an app's SDK sends over HTTP, with a one-line summary and a `status` object whose keys say who sends it (`hub`, `app` or both) and whose values are the HTTP status each sends. It follows ADR-0003 §4's pattern for data that more than one package reads. Go reads it through `go:embed` (`spec.ProblemCodes`), and TypeScript through a JSON import. Today the codes are string literals in `hub/internal/transport/httpapi` and `sdk-js/src/serve.ts`, and the spec says only that every error has "a stable `code`". The list of codes is part of that contract.
  - A hub test fails when the hub can send a code that isn't in the catalogue. A suggested check: scan the package's `newProblem` calls with `go/ast`.
  - The SDK's `problem()` takes a `ProblemCode` type derived from the file's own type (a type-only JSON import, keeping the codes whose `status` has `app`), so the compiler checks the SDK and nothing reads the file at run time.
  - [ADR-0005 §6](0005-hub-core-storage-and-registry-api.md#6-errors) now points here.
  - `@koopla/spec` exports `./problem-codes.json`. That is the only new spec export, because the README and schemas are read from the package root (§4).

**Pages.**

- **The CLI reference.** `/docs/cli/` lists the commands under their help groups, in `koopla --help` order. Each `/docs/cli/<command>/` page renders the generated usage, arguments and flags. It adds the prose from `content/docs/cli/<command>.md`: what the command is for, examples, and what it prints. A test fails when a command has no prose file or a prose file has no command.
- **The error pages.** Each slug has one page, and one page can cover several codes: `E-MANIFEST-INVALID` and the hub's `manifest_invalid` share `/docs/errors/manifest-invalid/`. The page's header is generated: the codes, their summaries, the CLI exit code or the HTTP status, and who sends them. The body comes from `content/errors/<slug>.md`: why it happens, and what to try. A test fails when a code from either catalogue has no page body, or a body names a code that no catalogue has. `/docs/errors/` lists every code.

### 7. Search: Pagefind

- **[Pagefind](https://pagefind.app) 1.6 (MIT)** indexes `site/dist` after `astro build`. The index is static files on the same origin, so search works with no service, no key and no third-party request.
- **What gets indexed.** Only `data-pagefind-body` regions: docs pages, the newest spec version, the schema reference pages, the CLI and error pages, and the changelog. The landing page is not indexed. Pagefind returns results per heading, so a search for `ManifestSummary` lands on `#/$defs/ManifestSummary`. A `data-pagefind-filter` on each section (Docs, Spec, Changelog) lets the dialog group results.
- **Our own dialog, not Pagefind's UI.** The header's search field opens a dialog that matches the artboard and is built from tokens. `search.ts` uses Pagefind's JavaScript API and loads it on first open (`import("/pagefind/pagefind.js")`). That is about 13 KB gzipped plus 55 KB of WebAssembly, measured in the spike. A page that nobody searches loads no search code, so ADR-0027 §9's 20 KB script budget holds for the docs pages unchanged. Pagefind's emitted JS uses no cookies or browser storage, so it passes ADR-0027 §6's output check. ⌘K or Ctrl+K and `/` open the dialog.
- **Keyboard and screen readers.** The dialog follows the WAI-ARIA combobox and listbox pattern. The Designer specs its states: empty query, typing, results, no results, and index failed to load.

### 8. Client scripts are progressive enhancement

Each page works without JavaScript. Then the search field is hidden, Copy buttons are hidden, tab groups show every block under its title, and the changelog shows every change. The docs reuse ADR-0027's `copy.ts` and `tabs.ts` and add three behaviours, each a plain module in `src/scripts/` with a jsdom test:

- `search.ts`: the dialog (§7)
- `toc.ts`: the "On this page" highlight, from heading positions read once per animation frame on scroll. The "last heading past 96px" and "at the bottom" rules need positions, which `IntersectionObserver` reports only at crossings
- `filter.ts`: the changelog's area chips, `aria-pressed` buttons that hide the changes in other areas

Lighthouse (ADR-0027 §9) checks the cost. `site/lighthouserc.json` gains `/docs/quickstart/`, `/spec/0.1/`, `/spec/0.1/schemas/hub-api/` (the largest page) and `/changelog/`.

### 9. `llms.txt`, `llms-full.txt` and a Markdown twin of every page

- **The Markdown twin.** Every docs, CLI, error, spec and changelog page has a twin at its URL plus `.md`, for example `/docs/quickstart.md` and `/spec/0.1.md`, and links to it with `<link rel="alternate" type="text/markdown">`.
  - A twin comes from the same source through the same directive module (§3), rendered as Markdown. Callouts become blockquotes with their label, and tabs become consecutive titled blocks.
  - Generated parts (flags, error headers) become Markdown tables. Relative links become absolute `https://koopla.dev` URLs.
  - The spec's twin is its README with those links rewritten and the fixture comments removed.
- **`/llms.txt`** follows the [llmstxt.org](https://llmstxt.org) format. It has a `# Koopla` title, the one-line pitch as a blockquote, then `## Docs` (each page's twin with its `description`, in nav order), `## Spec` (the spec twin and the schema URLs) and `## Changelog`. The CLI reference and the error index go under `## Optional`.
- **`/llms-full.txt`** joins the docs pages and the current spec in nav order. Each part starts with its title and canonical URL.
- A post-build test checks that every link in `llms.txt` resolves in `dist/`.

### 10. Tokens and styles

ADR-0027 §4 covers the whole site: token utilities only, the better-tailwindcss guards, no `<style>` blocks, dark only. The docs add their layout's sizes to `src/styles/theme.css`, each with a comment naming its artboard: the sidebar, the content column and the "On this page" column. They also add new text and surface pairs, such as the keyword badges and the breaking badge, to `design/test/themes.test.ts`'s contrast table.

### 11. Nothing leaves the reader's browser

ADR-0027 §6 holds here: the site has no backend, sends no data, and uses no cookies or browser storage. Two widgets on the artboards would need a service, so they change:

- **"Was this page helpful? Yes / No"** (Docs). There is nowhere to send the answer. The row keeps "Edit this page on GitHub" and adds "Report a problem with this page", which opens a GitHub issue with the page's URL filled in. The Designer words it.
- **Email "Subscribe"** (Changelog) needs a mail provider, which means an account and a cost for the owner. The changelog offers the RSS feed and "Watch releases on GitHub" instead. Email can come later as its own issue.

### 12. Tests and checks

Tests are written before the code, and they run through ADR-0027 §8 and §10's commands. `pnpm --filter @koopla/site test` runs them as part of `make test`. The output checks run in `test:dist` through `make site` and the CI `site` job.

| Where                            | Checks                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| -------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `test/markdown/`                 | Each plugin on small inputs: copy text for `console` blocks, tab grouping, `file=` equality, `check=` through the spec's checker, every directive in HTML and Markdown form, an unknown directive failing, RFC 2119 badges, link rewriting and a missing target failing, the Mermaid subset and anything else failing, the spec header line                                                                                                                                                                                                                                                                    |
| `test/content/`                  | Every nav entry resolves and every docs page is in the nav once. The release rules (§5) and `release-notes`'s output and errors. Every CLI command has prose and every prose file has a command. Every code in both catalogues has an error page, and every page's codes exist                                                                                                                                                                                                                                                                                                                                 |
| `test/scripts/`                  | `search.ts` (on a fake Pagefind), `toc.ts` and `filter.ts` in jsdom, as ADR-0027 §8 tests its behaviours                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `test:dist` (after the build)    | ADR-0027's `output.test.ts`, which already resolves every internal link and `#fragment`, plus these. Every koopla.dev URL that the repo prints resolves: the literal URLs found with `git ls-files` in `cli/src`, `hub/`, `sdk-js/src`, `dashboard/src` and `spec/README.md`, plus every `docsUrl` and problem-code URL from the catalogues. Each schema's bytes and `$id` match. Every link in `llms.txt` resolves. The Pagefind index exists. Every `koopla` command that a page's code runs is in the CLI's registry (`@koopla/cli/reference`), except in a block that shows `E-UNKNOWN-COMMAND` (BORG-495) |
| `hub/internal/transport/httpapi` | A code the hub can send is missing from `spec/problem-codes.json` (§6)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| Lighthouse                       | The four URLs in §8, at 95 or more for performance and accessibility                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |

### 13. Where the pages differ from their artboards

The spec, an ADR or the code wins over the artboard. The Designer's spec lists each difference, and the build PR adds them to "Known issues in the canvas" in `design/README.md`:

- **Pages for features that don't exist yet are left out**: Desktop apps, Adapters, OS bridges, the `pip` and Python tabs, and the "Desktop apps" card. They arrive with P4 and Later.
- **The nav gains Contracts and Errors**, which `koopla test` and every error already link to.
- **"Before you start" says Node 24+ for the CLI and Node 22+ for the SDK** (BORG-495), and "Add the SDK" shows the line that serves calls. Both are already on the known-issues list.
- **The Spec artboard's `koopla.yaml` tab is dropped.** The SDK reads only `koopla.json` (`E-MANIFEST-YAML`).
- **Docker and binary commands use the names BORG-418 publishes.** Until BORG-473 settles the names, those are BORG-418's defaults, not the artboard's `koopla/hub:0.1`.
- **Feedback and Subscribe** change as described in §11.
- **The artboard's releases v0.0.7 to v0.0.9 are sample data.** The changelog starts at the first real release.

### 14. Delivery on this PR

One PR, [#59](https://github.com/koopla-dev/koopla/pull/59), in this order:

1. **This ADR**, with the small updates it makes to ADR-0003 (§1, §2, §4) and ADR-0005 (§6).
2. **The Designer's spec, `design/specs/site-docs.md`.** It covers the states, keyboard use and WCAG 2.1 AA for Docs, Spec and Changelog, and for the pages without a board: schema reference, CLI command, error page, search dialog and 404. It also fixes the directive set (§3).
3. **The build**, by the Software Engineer:
   - ADR-0027 defines the `site/` scaffold. #57 merged first, so the build sits on its package, as §1 describes.
   - Then `spec/problem-codes.json` with the hub and SDK checks, `@koopla/cli/reference`, the plugins and pages, and the content. The quickstart, manifest, rules and JSONata, contracts, CLI reference, self-hosting and every error page are written last, against the real catalogues.
   - The MCP apps page comes last of all, to match what #51 merges.
   - The landing page's interim links to GitHub (ADR-0027 §3) now point at the docs, the spec page and the changelog.
   - Updates to `AGENTS.md` (the "Not built yet" list), `site/AGENTS.md`, `cli/AGENTS.md` and `spec/AGENTS.md`.
4. **Designer review** against the artboards, with screenshots side by side.
5. **QA**, who checks and merges.

## Options considered

- **Starlight**, Astro's docs theme. It brings a sidebar, contents, Pagefind search and code blocks for free. Matching the artboards would mean overriding most of its components and restyling its own CSS variables and cascade layers to fit tokens that start from `--*: initial`. A Starlight upgrade could then change the pages under us. Rejected. The parts we need are small, and we keep them in one place.
- **Docusaurus, VitePress or Nextra.** Each is a second stack beside the landing page's Astro, built on React or Vue, with more client JavaScript than these pages need. Rejected.
- **MDX for docs content.** It gives full components, but the content then holds imports and JSX that have no Markdown form for `llms.txt`, and Prettier's MDX support is partial. Rejected in favour of a closed set of directives (§3).
- **Algolia DocSearch.** It is free for open source, but it adds a third-party request and a crawler outside our control, and it can't index a local build. Rejected for Pagefind (§7).
- **The changelog from the GitHub Releases API at build time.** The build would depend on the network and change without a commit, and the release notes would never be reviewed in a PR. Rejected.
- **A root `CHANGELOG.md` in Keep a Changelog form.** It is the familiar format, but titles, areas and the breaking flag would be text conventions parsed out of Markdown, with no schema to fail on. GitHub Releases already gives readers of the repo a changelog. Rejected for one file per release with checked front matter (§5).
- **Changesets.** It versions npm packages one by one. Koopla releases everything under one tag (BORG-418), including the Go hub. Rejected.
- **Copying the spec's README into `site/` at build time, or by hand.** Either one adds a second copy that can drift. Rejected: the site reads it from `@koopla/spec` (§4).
- **Schema anchors as plain names (`#action`).** They are shorter, but a JSON Pointer fragment is exactly what a `$ref` already says, so a `$ref` becomes a link with no mapping. Rejected.
- **Mermaid in the browser, or rendered by a headless browser at build time.** The first costs about 700 KB of JavaScript. The second puts Chrome in every site build. Rejected for the subset renderer (§4).
- **A hand-kept list of error pages.** Every new error code would silently 404 its printed link. Rejected for pages checked against the catalogues (§6).

## Consequences

- Each page has one source: the spec's README and schemas, the CLI's registry and codes, `spec/problem-codes.json`, `examples/`, and the release files. The tests in §12 fail when a page and its source disagree, and every URL the repo prints is checked against the build.
- A new CLI command, error code or problem code now needs a docs page in the same PR. Without one, the content test fails.
- `spec/problem-codes.json` makes the list of codes part of the 0.1 contract, while 0.1 can still change in place. After the release, a new code is added to the current spec in place, because it changes no document schema ([ADR-0003 §2](0003-spec-layout-versioning-and-consumption.md#2-versioning), as amended by [ADR-0031 §8](0031-websocket-transport-sessions-offline-hold-and-sdk.md#8-the-spec-and-spec-versions-after-01)).
- The site has a small Markdown toolchain of our own: the directives, code blocks, spec rendering and Mermaid subset. Each plugin is tested on its own, but someone has to maintain them. An Astro major that changes the Markdown processor touches them.
- The site is built from `main`, so the docs describe `main`. While releases follow `main` closely, that is what readers need. If releases start to lag behind `main`, docs for released versions become their own decision.
- Search, copy, tabs and filters need JavaScript. Without it, every page still reads in full.
- Readers can't subscribe by email or rate a page until a service is chosen. That would be an owner decision, because it means an account and a cost.

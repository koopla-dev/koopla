# GitHub README (BORG-417)

The "Site: GitHub README" artboard (`artboards/site/github-readme.png`, `source/Repo.dc.html`) is the target for section order, copy, layout and colour. This spec settles what the board leaves open or gets wrong: the exact Markdown, the animated demo and the 60-second example the issue asks for, how both themes on github.com render, the badges, and the repo's description and topics.

The README is plain GitHub-flavoured Markdown with the small HTML GitHub allows (`<p align>`, `<picture>`, `<img>`, `<details>`). GitHub strips `<style>`, scripts and inline `style`, so everything the board styles beyond Markdown lives inside two images, the hero and the demo (§3, §4).

**Names come from BORG-418.** The image, binary, install script and npm names below are what BORG-418's release pipeline produces, as decided on that issue so far: the image `ghcr.io/koopla-dev/hub` (Docker Hub `koopla/hub` only once BORG-473 adds its secrets), the binary `koopla-hub`, and the npm packages `koopla` (the CLI, `@koopla/cli` until ADR-0029 §10 renamed it so `npx koopla` resolves to it) and `@koopla/sdk`. Where BORG-418's ADR settles a name or URL differently (the image tag, the `install.sh` URL), the ADR wins: change the README and §2 here in the same PR.

**Sample data on the board:** none of the README's copy is sample data, but three of its facts are wrong for this repo: the package table lists separate repos (`koopla-dev/hub`, `koopla-dev/cli`, …) when this is a monorepo, it lists a PyPI package and `adapters/` that don't exist yet, and it ticks v0.1 before v0.1 ships. §2 corrects each one and §9 lists them for the canvas.

---

## 1. Section order

| #   | Section         | On the board | What changes                                                                                    |
| --- | --------------- | ------------ | ----------------------------------------------------------------------------------------------- |
| 1   | Hero image      | yes          | an animated SVG, one per theme (§3)                                                             |
| 2   | Badges          | yes          | shields.io images (§5)                                                                          |
| 3   | Links row       | yes          | none                                                                                            |
| 4   | What is Koopla? | yes          | the first bullet says what works today (§2)                                                     |
| 5   | See it work     | **no**       | new: the animated demo and the 60-second example, both from the issue's scope (§2, §4)          |
| 6   | Quickstart      | yes          | adds the binary install, the operator token and the pairing code; a pre-release note until v0.1 |
| 7   | Packages        | yes          | the repo map: folders, the package each one ships, and its licence                              |
| 8   | Roadmap         | yes          | v0.1 unticked until BORG-419 ships it                                                           |
| 9   | Contributing    | yes          | drops `adapters/` as the place to start                                                         |
| 10  | License         | yes          | names what exists today                                                                         |

Every section heading is `##`. The README has no `#`: GitHub's page already shows the repo name as the page's heading, and the hero's alt text names the project. No heading levels are skipped.

## 2. The README, exactly

This is the whole file. Copy it as written. The three blocks marked **captured** hold real output and real file contents, not this spec's text (§2.1).

````markdown
<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset=".github/readme/hero-dark.svg">
    <img src=".github/readme/hero-light.svg" width="860" alt="Koopla. Your apps describe themselves. You decide what runs.">
  </picture>
</p>

<p align="center">
  <a href="LICENSING.md"><img src="https://img.shields.io/badge/license-AGPL--3.0%20%C2%B7%20MIT-3A4A2A?style=flat-square&labelColor=262A33" alt="License: AGPL-3.0 and MIT"></a>
  <a href="spec/README.md"><img src="https://img.shields.io/badge/spec-0.1%20draft-4A3F22?style=flat-square&labelColor=262A33" alt="Spec: 0.1 draft"></a>
  <a href="https://github.com/koopla-dev/koopla/releases"><img src="https://img.shields.io/badge/release-unreleased-262A33?style=flat-square&labelColor=262A33" alt="Release: not released yet"></a>
  <a href="https://github.com/koopla-dev/koopla/actions/workflows/ci.yml?query=branch%3Amain"><img src="https://img.shields.io/github/actions/workflow/status/koopla-dev/koopla/ci.yml?branch=main&style=flat-square&label=ci&labelColor=262A33" alt="CI status on main"></a>
</p>

<p align="center">
  <a href="https://koopla.dev">Website</a> ·
  <a href="https://koopla.dev/docs">Docs</a> ·
  <a href="https://koopla.dev/spec">Spec</a> ·
  <a href="https://koopla.dev/changelog">Changelog</a> ·
  <a href="https://github.com/koopla-dev/koopla/discussions">Discussions</a>
</p>

## What is Koopla?

Koopla is an open-source hub that lets your apps use each other's capabilities. Each app publishes a manifest of the actions it offers and the events it emits. You connect them with rules kept in git. **No AI decides what runs**: the same event always leads to the same call.

- Works with web apps today, and with MCP servers as apps: their tools become actions. Desktop apps come in v0.2.
- Contract tests catch an app that changed shape before it breaks anything
- Self-hosted: one binary, your data stays on your machines

## See it work

<p align="center">
  <a href=".github/readme/demo-dark.svg">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset=".github/readme/demo-dark.svg">
      <img src=".github/readme/demo-light.svg" width="860" alt="Terminal recording. A rule connects the shop's order.paid event to the invoicer's create_invoice action, and koopla rules apply checks and applies it. Then the invoicer's next version drops currency, and koopla test fails: one breaking change, and the rule invoice-on-order would break. The same steps are written out below.">
    </picture>
  </a>
</p>

The shop publishes `order.paid` when a customer pays. The invoicer offers a `create_invoice` action. Neither app knows about the other. One rule in git connects them:

```yaml
CAPTURED: examples/rules/invoice-on-order.yaml from its `rule:` line to the end
```

`npx koopla rules apply` checks the rule against both apps' contracts before the hub runs it. Now the invoicer's next version drops `currency`, which the rule sets. `npx koopla test` catches it before the release:

```text
CAPTURED: npx koopla test in the invoicer without currency, the demo's last scene
```

If it ships anyway, the hub pauses the rule and holds the shop's events. Once the rule is fixed and applied, each event runs once. Both apps are in [`examples/`](examples/), and with the [quickstart](examples/README.md#quickstart) you can run this yourself in about five minutes.

## Quickstart

> [!NOTE]
> v0.1 isn't released yet, so the image and the npm packages below don't exist yet. Until they do, build from source with the [quickstart](examples/README.md#quickstart).

Run the hub. At its first start it prints an operator token, once:

```sh
docker run -d --name koopla-hub -p 127.0.0.1:7400:7400 -v koopla-data:/data ghcr.io/koopla-dev/hub:0.1
docker logs koopla-hub
```

Or install the binary on Linux or macOS, and run it. On Windows, download it from [Releases](https://github.com/koopla-dev/koopla/releases).

```sh
curl -fsSL https://github.com/koopla-dev/koopla/releases/latest/download/install.sh | sh
koopla-hub
```

Open [localhost:7400](http://localhost:7400) and sign in with the token. Then add Koopla to an app and pair it:

```sh
npm install --save-dev koopla
npx koopla init
npx koopla pair --hub http://localhost:7400
```

`koopla init` writes the app's contract to `koopla.json` and adds `@koopla/sdk`. `koopla pair` asks for a pairing code: create one in the dashboard under **Settings › Pairing and tokens**. For an app called shop it ends with `✓ shop is paired with koopla-hub`, the hub's name in Docker. The binary takes the machine's host name instead, and `--name` or `KOOPLA_HUB_NAME` sets another.

The full walkthrough, with two example apps and a rule, is in the [quickstart](examples/README.md#quickstart).

## Packages

| Folder                     | What it is                                                   | License    |
| -------------------------- | ------------------------------------------------------------ | ---------- |
| [`hub/`](hub/)             | `koopla-hub`, the server: one binary, the dashboard built in | AGPL-3.0   |
| [`dashboard/`](dashboard/) | The hub's web dashboard                                      | AGPL-3.0   |
| [`sdk-js/`](sdk-js/)       | `@koopla/sdk`, for TypeScript and JavaScript apps            | MIT        |
| [`cli/`](cli/)             | `koopla`, the CLI: init, pair, test, rules                   | MIT        |
| [`spec/`](spec/)           | The manifest specification, its schemas and shared fixtures  | Apache-2.0 |
| [`examples/`](examples/)   | Two example apps and the quickstart                          | MIT        |
| [`design/`](design/)       | Every design artboard and the design tokens                  | MIT        |
| [`e2e/`](e2e/)             | The quickstart, end to end, on every pull request            | AGPL-3.0   |

Docs for contributors are in [CONTRIBUTING.md](CONTRIBUTING.md), the decisions in [`docs/adr/`](docs/adr/), and the licences per folder in [LICENSING.md](LICENSING.md).

## Roadmap

- [ ] **v0.1** Web apps, spec, hub, JS SDK
- [ ] **v0.2** Desktop apps, local daemon, Python SDK
- [ ] **v0.3** Adapters and OS bridges
- [ ] **v1.0** Stable spec, permissions, adapter index

## Contributing

Issues and pull requests are welcome. Read [CONTRIBUTING.md](CONTRIBUTING.md) before your first PR: it lists the tools you need and the `make` targets CI runs. Questions and ideas go to [Discussions](https://github.com/koopla-dev/koopla/discussions).

## License

The hub and its dashboard are AGPL-3.0. The SDK, the CLI and the examples are MIT, so apps that use them can keep any license. The spec is Apache-2.0. [LICENSING.md](LICENSING.md) has every folder. Made in Germany.
````

### 2.1 The captured blocks

- **The rule** is `examples/rules/invoice-on-order.yaml` from `rule:` to the end, unchanged (its first line is a comment for repo readers). A test fails when the README's block and the file differ, so the README can't drift from the example.
- **The `koopla test` output** is the demo's last scene (§4.2), as the CLI prints it in a colour terminal, with the colour taken off: real output, never retyped. Not `NO_COLOR=1`: that switches the CLI to plain mode, which spells the symbols as `ok` and `fail` and `→` as `->`, so the block would no longer match the demo above it. Only run-specific values are normalised, the same way in both: the duration becomes `0.4s` and the hub address `localhost:7400`. It shows `create_invoice input.currency removed breaking` and `invoice-on-order` under "Rules this would break" ([`cli-test.md`](cli-test.md) §1). If the real output says something else, the README says what the CLI says, and the alt text and §4.2 follow it.
- **The demo** and the `koopla test` block come from the same transcript, so they always agree (§4.3).

### 2.2 MCP apps

PR #51 (BORG-414, [ADR-0025](../../docs/adr/0025-mcp-servers-as-apps-lifecycles-tools-versions-and-pairing.md)) merged before the build, so the first bullet says what it supports in its words: an MCP server joins as an app, and its tools become actions. It has no events in 0.1, so the bullet promises only actions. `mcp` is in the topics (§6).

### 2.3 Copy rules behind the changes

- **Say only what works.** The board's first bullet names desktop apps and "apps you can't change": those are v0.2 and later. Contributing's "adapters are the easiest place to start … under `adapters/`" names a folder that doesn't exist yet, and License's "SDKs … and adapters" too. Each now names what exists, and the Roadmap says what's coming.
- **The pre-release note** stays until BORG-419 publishes v0.1. BORG-419 then deletes it, ticks v0.1 in the Roadmap and swaps in the live release badge (§5), in one commit, and checks the koopla.dev links (§7). It's a GitHub alert (`> [!NOTE]`), which GitHub themes in light and dark.
- **The hub binds to localhost.** The board's `-p 7400:7400` publishes the hub on every network the machine is on, before anyone has signed in. `-p 127.0.0.1:7400:7400` keeps the binary's own default (`--listen 127.0.0.1:7400`). The board's `-d` stays, so `docker logs` follows it: the operator token is printed once, and without that line a reader who ran `-d` never sees it.
- **The CLI is installed, not fetched.** The board's `npm install @koopla/sdk` then `npx koopla init` makes npx look for an npm package called `koopla`, which isn't ours. `npm install --save-dev koopla` puts the `koopla` command in the app, and `koopla init` adds `@koopla/sdk` itself ([`cli-init.md`](cli-init.md)).
- **`koopla pair`** needs a pairing code, which the board leaves out. The sentence after the block says where to make one, in the dashboard's words.
- **Links in the body point into the repo** (quickstart, spec, licences), so they work from a fork or a clone and before koopla.dev is live. The links row is the board's, to the site.
- **"License"** follows the board and GitHub's own spelling in the README's headings and table. LICENSING.md keeps its "Licence".
- **No emoji, no "click here".** Every link's text says where it goes.

## 3. The hero image

The board's hero card (logo, wordmark, tagline, the four wires with moving dots, the grid) becomes one SVG per theme: `.github/readme/hero-dark.svg` and `hero-light.svg`.

| Part        | Board                                                                              | Dark                         | Light                        |
| ----------- | ---------------------------------------------------------------------------------- | ---------------------------- | ---------------------------- |
| Size        | 860 × 258, radius 14, padding 44 × 32                                              | same                         | same                         |
| Card        | `bg.canvas`, 1 px `border.default`                                                 | `#0A0B0D`, `#1F2229`         | `#F6F7F9`, `#E2E5EA`         |
| Grid        | 32 px squares, `#ffffff08` lines                                                   | `text.primary` at 3 %        | `text.primary` at 4 %        |
| Wires       | four curves on a 600 × 120 viewBox, centred at 600 × 120 as the board renders them | `border.wire` `#22262E`      | `border.wire` `#D9DDE3`      |
| Dots        | `stroke-dasharray: 6 220`, 2 px, round caps                                        | `accent.default` `#C5F26B`   | `accent.fg` `#3E6A08`        |
| Inner panel | `bg.canvas` at 80 %, radius 18, padding 18 × 28                                    | `#0A0B0Dcc`                  | `#F6F7F9cc`                  |
| Logo        | two 7 px rings, 2 px stroke, 64 × 46                                               | `#ECEDEF` and `#C5F26B`      | `#0E1014` and `#3E6A08`      |
| Wordmark    | `koopla`, Geist 600, 34 px, −0.03 em                                               | `text.primary` `#ECEDEF`     | `text.primary` `#0E1014`     |
| Tagline     | Geist 400, 15 px                                                                   | `text.muted` `#9BA1AC` 7.6:1 | `text.muted` `#4A4F5A` 7.7:1 |

Every colour is read from `design/tokens.json` and `design/tokens.light.json` by the script that writes the SVGs, never typed in. The light values are the dashboard's light theme, so Koopla looks the same in both places.

- **Motion.** The dots follow the board's `flow` keyframes: the same durations (2.4, 2.9, 2.6, 3.1 s) and delays (0, 0.6, 0.3, 0.9 s), but not forever: iteration counts 2, 1, 1, 1, so every dot has stopped by 5 s and the card rests with its wires only (WCAG 2.2.2). The SVG carries `@media (prefers-reduced-motion: reduce) { * { animation: none } }`, so with reduced motion there are no dots at all.
- **Type.** An SVG shown through `<img>` can't load fonts from outside itself, so the wordmark and tagline use Geist embedded as a base64 WOFF2 subset of only the glyphs they use, from `@fontsource/geist` (the dashboard's copy). No system-font fallback shows on github.com.
- **Size.** Each hero SVG is at most 25 KB.

## 4. The demo

### 4.1 Format and where it lives

An **animated SVG**, one per theme: `.github/readme/demo-dark.svg` and `demo-light.svg`. Not a GIF or a video, because:

- GitHub renders an SVG in a README through `<img>` with its CSS animations running, from a file in the repo. A video only plays from an upload to GitHub's own asset store, outside git.
- An SVG obeys `prefers-reduced-motion` from inside itself, and `<picture>` gives it both themes. A GIF can do neither.
- Text stays sharp at any zoom and the files stay small.

The image is wrapped in a link to `demo-dark.svg`: clicking it opens the SVG on its own, which plays it again.

### 4.2 Storyboard

A terminal window drawn like the board's code blocks: radius 12, 1 px `border.default`, `bg.inset` body, a `bg.surface` header 36 px high with `terminal` in mono 12 px `text.muted` at left. Body padding 14 × 16, Geist Mono 13 px, line height 1.75, at most 80 columns and 22 rows. Each scene clears the screen before it starts.

| Scene | On screen                                                                                                                  | Ends with                                            |
| ----- | -------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------- |
| 1     | `$ cat rules/invoice-on-order.yaml`, then the file as in §2's block                                                        | the `map:` lines on screen, held 2 s                 |
| 2     | `$ npx koopla rules apply rules`, run in the shop's repo against a hub with both apps paired                               | its applied line, held 2 s                           |
| 3     | `$ git diff src/invoices.ts` in the invoicer's repo, with its one removed `currency` line in red                           | the diff, held 2 s                                   |
| 4     | `$ npx koopla test` in the invoicer, after `koopla init` has brought `koopla.json` up to the code and its version to 2.0.0 | the failing summary and `exit code 1`, held for good |

- **Four scenes, not three.** The diff and `koopla test`'s output together need 30 rows, over the window's 22, so the diff has a scene of its own. The diff shows one line of context (git's `diff.context=1`) and `koopla init` runs off screen: `koopla test`'s `Compared with the code  koopla.json is up to date` line says it ran.
- **`rules apply` runs with `--yes`** in the capture, because no one is there to answer. It prints the answered prompt, `› Apply to hub.local? (y/N) yes`, exactly as answering `y` does, so the demo shows the command a reader types.
- **Real output only.** Scenes 2 and 4 are the CLI's output from a real run (§4.3), with colour, in the CLI's own palette ([`cli/OUTPUT.md`](../../cli/OUTPUT.md)). Nothing is retyped or tidied by hand.
- **Timing.** Commands type at 40 characters a second after a 400 ms pause. Output lines appear 40 ms apart. The whole demo runs once in 20 s or less and never loops: its last frame (scene 4, complete) stays.
- **Reduced motion.** `@media (prefers-reduced-motion: reduce)` shows the last frame at once, with no typing and no scene changes.
- **The prompt** is `$` in `text.subtle` followed by the command in `text.primary`. No user name, host or path.

### 4.3 How it's made

The demo is generated, not drawn. Where the script lives and what it's written in is the Engineer's call; it must meet these:

1. **A transcript from a real run.** `e2e/readme/capture.ts` runs the scenes' commands against real processes: the hub (named `hub.local`, as in the CLI's own samples), both example apps paired, the shop's and the invoicer's copies each in a git repo with a fixed date, and the invoicer without `currency`, as `e2e/test/auto-pause.test.ts` builds it. The captured output, with its ANSI colour, is committed as `.github/readme/demo.transcript.json`. The run normalises only what changes per run (§2.1), and two runs write the same file. `make readme-demo` runs it, then the renderer.
2. **A renderer**, `design/scripts/readme.ts`, turns the transcript into both SVGs, mapping the CLI's ANSI colours to `color.terminal.*` and reading every value from the tokens files. git's cyan hunk header has no terminal token and takes `status.info`, the nearest. Each run of text is placed at its column, so a glyph the Geist Mono subset lacks (`✓`, `✕` and `→` aren't in it) falls back without pushing the rest of the line out of line. Dim text uses `text.subtle`, not `terminal.bright-black`: `#6E7480` on `bg.inset` is 4.1:1 in dark, under 4.5:1.
3. **Checks in `make check`:** the SVGs are current with the transcript and tokens (like `design/tailwind.css`), the README's captured blocks equal the rule file and the transcript's last scene, and each SVG is within its size budget. Re-running the capture is a `make` target, not part of CI.

| Role       | Dark                       | Light                      | Contrast on `bg.inset` (dark, light) |
| ---------- | -------------------------- | -------------------------- | ------------------------------------ |
| Window     | `bg.inset` `#0B0D10`       | `bg.inset` `#F3F4F7`       |                                      |
| Default    | `text.primary` `#ECEDEF`   | `text.primary` `#0E1014`   | 16.6, 17.3                           |
| Dim        | `text.subtle` `#7D8390`    | `text.subtle` `#565C67`    | 5.1, 6.1                             |
| Green, `✓` | `accent.default` `#C5F26B` | `accent.fg` `#3E6A08`      | 15.1, 5.8                            |
| Red, `✕`   | `status.danger` `#FF8A7A`  | `status.danger` `#A8321F`  | 8.5, 6.1                             |
| Yellow `!` | `status.warning` `#F5C26B` | `status.warning` `#7A5000` | 11.9, 6.4                            |
| Blue       | `status.info` `#9DB7FF`    | `status.info` `#2F5BD3`    | 9.9, 5.4                             |

- **Type.** Geist Mono, embedded as a WOFF2 subset of the glyphs the transcript uses (from `@fontsource/geist-mono`), with `ui-monospace, SFMono-Regular, Menlo, Consolas, monospace` after it for any glyph the subset lacks.
- **Size.** Each demo SVG is at most 80 KB, and the four README images together at most 200 KB.
- **Licence.** Add the embedded subsets to "Bundled third-party assets" in LICENSING.md: Geist is SIL OFL 1.1, which allows embedding in documents.

### 4.4 Alt text

The demo's alt text (§2) tells the story in the order it plays and ends by pointing to the text version, which follows straight after the image. If the captured output differs from §4.2's story, the alt text changes with it. The hero's alt text is the wordmark and tagline as written, because the image is the project's name.

## 5. Badges

Four shields.io badges, `flat-square`, in the board's order, each a link:

| Badge   | Shows                                                         | Value colour               | Links to            |
| ------- | ------------------------------------------------------------- | -------------------------- | ------------------- |
| license | `AGPL-3.0 · MIT` (static)                                     | `badge.license` `#3A4A2A`  | LICENSING.md        |
| spec    | `0.1 draft` (static)                                          | `badge.spec` `#4A3F22`     | `spec/README.md`    |
| release | `unreleased` (static) until BORG-419, then the latest release | `border.control` `#262A33` | the Releases page   |
| ci      | the `CI` workflow on `main`                                   | shields' own: green or red | the workflow's runs |

- Labels use `labelColor=262A33` (`border.control`), as the board's key half.
- shields.io draws white text, so the board's accent and yellow value text can't be matched. White on each value colour is 9.6:1 or more.
- **ci keeps shields' status colour.** A fixed green would read "passing" while it fails.
- **release** is a static `release · unreleased` badge until v0.1 ships. shields.io's release badge for a repo with no release reads "no releases found" on red, which on the front page looks like a failure (seen on the PR's github.com screenshots). BORG-419 swaps it for the live one in the commit that removes the pre-release note: `https://img.shields.io/github/v/release/koopla-dev/koopla?style=flat-square&label=release&labelColor=262A33&color=262A33`, alt `Latest release`. It leaves out `include_prereleases`, so it shows the latest stable release, which is what `install.sh` and `npm install koopla` install; release candidates go to npm's `next` and would mislead on the front page.
- The badges sit on their own colours, so they look the same in both themes. Each `<img>` has alt text that says what it shows.
- When the spec leaves draft, the spec badge changes with it.

## 6. Repo description, topics and settings

Set with `gh repo edit` once the README merges (the repo's admins can; the squad has admin on it).

- **Description:** `A self-hosted hub that lets your apps use each other's actions and events. Manifests with JSON Schemas, rules in git, checked contracts. No AI at runtime.`
- **Topics:** `integration`, `interoperability`, `json-schema`, `json-rpc`, `contract-testing`, `event-driven`, `rules-engine`, `self-hosted`, `developer-tools`, `typescript`, `go` and `mcp` (§2.2).
- **Discussions:** turn them on (`--enable-discussions`). The links row and Contributing link there, and they're off today.
- **Website:** left empty until koopla.dev is live. BORG-419 sets it to `https://koopla.dev`.

## 7. Light and dark on github.com

GitHub themes all Markdown, tables, code blocks and the `> [!NOTE]` alert by itself. Only the images need care:

- **`<picture>` with `media="(prefers-color-scheme: dark)"`** picks the dark SVG. GitHub maps that media query to the theme the reader chose on GitHub, not only their OS. `<img src>` is the light SVG, so anything that ignores `<picture>` (npm, some readers) gets the light one.
- Neither SVG has a transparent outer edge: each draws its own card, so it never sits on the wrong background.
- **Check both, signed in:** github.com light and dark, at 1280 px wide and at 390 px (the README stays one column; the images scale down, and the tables scroll sideways, which is GitHub's own behaviour). Also check reduced motion (macOS: Accessibility › Display › Reduce motion) shows the hero without dots and the demo's last frame.

## 8. Running as written

"Every command runs as written" is checked in two places, as the PM decided:

- **On this PR**, each command against local builds and BORG-418's dry run: the image built by the pipeline's dry run tagged as `ghcr.io/koopla-dev/hub:0.1`, `install.sh` from the dry run's artefacts, and `npm pack` tarballs of `@koopla/cli` and `@koopla/sdk` installed into an empty app. Each command in §2 is run exactly, with only the registry swapped, and the PR lists which source each came from.
- **What the build found:** BORG-418 hadn't produced its dry run yet (its ADR wasn't written), so there was no image, no `install.sh` and no publishable tarball: `@koopla/cli` and `@koopla/sdk` are still private and depend on `@koopla/spec` through `workspace:*`. The PR checked what exists today against local builds and lists the rest for BORG-418's dry run.
- **At launch (BORG-419)**, the same commands on a clean machine from the real registries, and the koopla.dev links resolve.

The commands, in order: `docker run …`, `docker logs koopla-hub`, `curl … | sh`, `koopla-hub`, `npm install --save-dev koopla`, `npx koopla init`, `npx koopla pair --hub http://localhost:7400`, and the demo's `npx koopla rules apply rules` and `npx koopla test`, which §4.3's capture runs.

## 9. Known issues in the canvas

Added to [`design/README.md`](../README.md): the package table lists separate repos, a PyPI package and `adapters/`; v0.1 is ticked before it ships; the first bullet, Contributing and License name desktop apps and adapters, which aren't built; `-p 7400:7400` exposes the hub, `-d` hides the operator token, and `npm install @koopla/sdk` + `npx koopla init` runs an npm package that isn't ours; `koopla pair` needs a pairing code the board doesn't mention; the board has no demo or example, which the issue's scope asks for; badge value text can't take the board's colours on shields.io; the code blocks' `shell` tab and Copy button are GitHub's own (a copy button, no tab).

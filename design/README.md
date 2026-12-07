# Koopla designs

This folder is the repo copy of the design canvas ([claude.ai artifact](https://claude.ai/artifact/7MwsfsQB4vyBkgS9xWnXdm), "Koopla: site and dashboard"). The canvas is where designers edit. Everyone else reads the designs from here, without a browser session.

The canvas is the target for layout, spacing, type, colour, copy and states. All sample data in it is made up.

| Path                | What it is                                                                                                                                                                                                                                   |
| ------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `artboards/`        | A PNG of every artboard, at its board size. Start here.                                                                                                                                                                                      |
| `source/`           | The canvas export, unchanged: `canvas.json` (pages, board sizes) and one `*.dc.html` per artboard. Exact values and states.                                                                                                                  |
| `source/support.js` | Our stand-in for the canvas viewer's runtime, so the artboards open in a plain browser (see [Rendering](#rendering)).                                                                                                                        |
| `tokens.json`       | The design tokens: the one source for colour, type, spacing, radii, shadows and motion ([ADR-0002](../docs/adr/0002-design-tokens.md)).                                                                                                      |
| `tokens.light.json` | The light theme's colours, laid over `tokens.json`. Not from the canvas: the BORG-403 shell spec is their source ([ADR-0008 §7](../docs/adr/0008-dashboard-serving-live-updates-and-theming.md#7-tokens-into-tailwind-and-the-light-theme)). |
| `tailwind.css`      | Generated from both token files by `scripts/tailwind.ts`: the Tailwind 4 `@theme` every web UI imports.                                                                                                                                      |
| `specs/`            | Designer specs for screens the canvas has no board for yet, and for the states a board doesn't show. Each is the target until a board shows it.                                                                                              |
| `artboards.json`    | Which PNG each artboard renders to.                                                                                                                                                                                                          |
| `render.js`         | Renders every artboard to its PNG.                                                                                                                                                                                                           |
| `test/`             | Checks that `tokens.json` matches the artboards, that every artboard has its PNG, that the light theme is complete and passes contrast, and that `tailwind.css` is current.                                                                  |

Export: canvas version `1796558068-dd3d`, taken 2026-12-06 (BORG-433). One change since, made in `source/` first because agents can't edit the canvas: BORG-447 gave every text field, select and search box the `color.border.field` border (`#5E6470`, was `#262A33` or `#1F2229`). The same edit on the canvas makes the next export match byte for byte.

## Artboards

### Site

| Artboard                | Source                     | Image                              | Size      | Built in |
| ----------------------- | -------------------------- | ---------------------------------- | --------- | -------- |
| koopla.dev landing page | `source/Main.dc.html`      | `artboards/site/landing.png`       | 1440×4420 | BORG-415 |
| Site: Docs              | `source/Docs.dc.html`      | `artboards/site/docs.png`          | 1440×2900 | BORG-416 |
| Site: Spec              | `source/Spec.dc.html`      | `artboards/site/spec.png`          | 1440×3600 | BORG-416 |
| Site: Changelog         | `source/Changelog.dc.html` | `artboards/site/changelog.png`     | 1440×2400 | BORG-416 |
| Site: GitHub README     | `source/Repo.dc.html`      | `artboards/site/github-readme.png` | 1440×2100 | BORG-417 |

### Hub dashboard

| Artboard                                    | Source                                 | Image                                            | Size      | Built in           |
| ------------------------------------------- | -------------------------------------- | ------------------------------------------------ | --------- | ------------------ |
| Hub dashboard (Overview)                    | `source/Dashboard.dc.html`             | `artboards/dashboard/overview.png`               | 1440×1320 | BORG-403, BORG-404 |
| Hub: Overview at 56 apps                    | `source/OverviewScale.dc.html`         | `artboards/dashboard/overview-56-apps.png`       | 1440×1180 | BORG-404           |
| Hub dashboard at 56 apps (Apps, Focus view) | `source/DashboardScale.dc.html`        | `artboards/dashboard/apps-focus.png`             | 1440×900  | BORG-404           |
| Hub: Apps, Rule lanes view                  | `source/AppsRules.dc.html`             | `artboards/dashboard/apps-rule-lanes.png`        | 1440×900  | BORG-446           |
| Hub: Apps, Table view                       | `source/AppsTable.dc.html`             | `artboards/dashboard/apps-table.png`             | 1440×900  | BORG-404           |
| Hub: Events                                 | `source/Events.dc.html`                | `artboards/dashboard/events.png`                 | 1440×1000 | BORG-405           |
| Hub: Rules                                  | `source/Rules.dc.html`                 | `artboards/dashboard/rules.png`                  | 1440×1000 | BORG-412           |
| Hub: Contracts                              | `source/Contracts.dc.html`             | `artboards/dashboard/contracts.png`              | 1440×980  | BORG-413           |
| Hub: Audit log                              | `source/Audit.dc.html`                 | `artboards/dashboard/audit-log.png`              | 1440×1040 | BORG-411           |
| Hub: Settings                               | `source/Settings.dc.html`              | `artboards/dashboard/settings.png`               | 1440×900  | BORG-427           |
| Hub: Settings, Members                      | `source/SettingsMembers.dc.html`       | `artboards/dashboard/settings-members.png`       | 1440×760  | BORG-427           |
| Hub: Settings, Notifications                | `source/SettingsNotifications.dc.html` | `artboards/dashboard/settings-notifications.png` | 1440×760  | BORG-427           |

### CLI

| Artboard                 | Source                    | Image                               | Size      | Built in |
| ------------------------ | ------------------------- | ----------------------------------- | --------- | -------- |
| CLI style guide          | `source/CliStyle.dc.html` | `artboards/cli/style-guide.png`     | 1280×1060 | BORG-399 |
| koopla init              | `source/CliInit.dc.html`  | `artboards/cli/init.png`            | 1280×900  | BORG-400 |
| koopla pair              | `source/CliPair.dc.html`  | `artboards/cli/pair.png`            | 1280×820  | BORG-401 |
| koopla rules apply       | `source/CliRules.dc.html` | `artboards/cli/rules-apply.png`     | 1280×880  | BORG-402 |
| koopla test              | `source/CliTest.dc.html`  | `artboards/cli/test.png`            | 1280×880  | BORG-409 |
| koopla --help and errors | `source/CliHelp.dc.html`  | `artboards/cli/help-and-errors.png` | 1280×980  | BORG-399 |
| koopla dev (terminal UI) | `source/CliDev.dc.html`   | `artboards/cli/dev.png`             | 1440×940  | BORG-423 |

### Specs beyond the boards

| Screen                                                                                             | Spec                         | Built in           |
| -------------------------------------------------------------------------------------------------- | ---------------------------- | ------------------ |
| Dashboard sign-in and the signed-out hub card                                                      | `specs/dashboard-sign-in.md` | BORG-445           |
| `koopla init`: later runs, the plan, `--dry-run`, errors, warnings, AGENTS.md                      | `specs/cli-init.md`          | BORG-400           |
| `koopla pair`: where the hub was found, a paused rule, re-pairing, warnings, errors                | `specs/cli-pair.md`          | BORG-401           |
| `koopla rules apply` and `rollback`: wording the plan, check failures, conflicts, rollback, errors | `specs/cli-rules.md`         | BORG-402           |
| `koopla replay`: the plan, skips, the confirmation, the wait, the result, errors, help             | `specs/cli-replay.md`        | BORG-410           |
| `koopla rules pull`: written, conflicts, outside the folder, out of date, nothing to pull, errors  | `specs/cli-rules-pull.md`    | BORG-484           |
| `koopla test`: the failing case, every outcome, a large manifest, errors, `--format github`, drift | `specs/cli-test.md`          | BORG-409, BORG-481 |
| `install.sh`: the first install, the signature, replacing a version, the PATH, errors, plain       | `specs/install-sh.md`        | BORG-418           |

### Specs that extend a board

| Screen                                                          | Spec                                   | Built in                                    |
| --------------------------------------------------------------- | -------------------------------------- | ------------------------------------------- |
| Events, and Overview's Event stream and Live events panels      | `specs/dashboard-events.md`            | BORG-405; replay (§12) BORG-410             |
| Audit log, and `koopla audit verify`                            | `specs/dashboard-audit.md`             | BORG-411; `replay.started` (§3.14) BORG-410 |
| Settings › Pairing and tokens: Create CI token                  | `specs/dashboard-settings-ci-token.md` | BORG-482                                    |
| Contracts                                                       | `specs/dashboard-contracts.md`         | BORG-413                                    |
| Rules: editing, drafts and export, the preview, pauses and pins | `specs/dashboard-rules.md`             | BORG-412                                    |
| GitHub README: copy, the demo, light and dark, badges, topics   | `specs/readme.md`                      | BORG-417                                    |

### Reading an artboard

- The PNG shows the artboard's first state. Most artboards are interactive: tabs, filters, toggles, expanded rows, empty and error states. To see the other states, open the `*.dc.html` in a browser, or read its markup and its `Component` script. The script lists every state and its copy.
- Exact values are in the `style` attributes and the `<style>` block of each artboard. Build with the tokens, not with values copied from the markup.
- The PNGs of live boards (Overview, Events, `koopla dev`) show timestamps from when they were rendered.

## Tokens

`tokens.json` uses the [W3C Design Tokens format](https://www.designtokens.org/) (DTCG): each token has a `$value`, and its `$type` comes from the token or its group. Colours have semantic names (`color.bg.surface`, `color.text.muted`, `color.status.danger`). The size, spacing and radius scales are keyed by their value (`spacing.12` is `12px`, `font.size.12-5` is `12.5px`), because the canvas uses many fine steps.

`test/tokens.test.ts` keeps the file honest in both directions:

- every colour, opacity, font size, weight, line height, letter spacing, gap, padding, margin, radius, shadow, transition duration and easing on the artboards has a token
- no token holds a value that the canvas does not use

Two kinds of value are left out on purpose. Sizes in `cqw` scale with the graph widgets that use them, and belong to those components. The alternative accent colours in each artboard's `data-props` are options in the canvas editor, not part of the design.

Packages read the tokens through the workspace package, never through a relative path:

```ts
import tokens from "@koopla/design/tokens.json" with { type: "json" };
```

Web UIs use them through Tailwind, never through raw values: import `@koopla/design/tailwind.css` after Tailwind itself. It defines one variable per token, named by its path (`color.bg.surface` is `--color-bg-surface`, used as `bg-bg-surface`), and removes Tailwind's own scales. Themed colours are `light-dark(<light>, <dark>)`, so the page's `color-scheme` picks the theme.

After changing either token file, run `pnpm --filter @koopla/design generate` and commit `tailwind.css`; a test fails while it is stale. The light theme lives in `tokens.light.json`, which holds only overrides with the same paths. `test/themes.test.ts` requires a light value for every colour under `color.bg`, `border`, `text`, `accent` and `status` that isn't an alias, and checks the contrast pairs in both themes. A page that adds a colour pairing adds it to that test. The decisions are in [ADR-0008 §7](../docs/adr/0008-dashboard-serving-live-updates-and-theming.md#7-tokens-into-tailwind-and-the-light-theme).

## Updating from the canvas

When the canvas changes, update this folder in one PR, so the repo copy never falls behind:

1. Export the canvas source. Any Claude session with access to the artifact can pull it, as in BORG-433.
2. Replace `source/canvas.json` and `source/*.dc.html` with the export. Keep `source/support.js`.
3. Add any new board to `artboards.json`, and to the tables above with the issue that builds it.
4. Run `pnpm --filter @koopla/design render` to re-render the PNGs. It needs Google Chrome or Chromium; set `CHROME` if it is not found.
5. Run `pnpm --filter @koopla/design test`. Each failure names a value that is new or gone: add, rename or remove the token, and update the code that uses a removed one.

## Rendering

Each artboard loads `./support.js`, which the canvas viewer provides. The export does not include it, so `source/support.js` is a small stand-in. It implements what the artboards use: the `Component` script and its state, `{{…}}` values, `<sc-for>`, `<sc-if>` and click and change handlers. Opening an artboard in Chrome, or running `render.js`, uses it.

`render.js` opens each artboard with `?settle`. In that mode `support.js` jumps every animation and transition that ends to its end state as soon as it starts, so the screenshot never catches a row part-way through its entrance animation. Without it, rows that fade in (`rise`) came out faded or missing, depending on machine timing. Animations that loop (pulses, tickers) and the live boards' timers keep running.

Forcing `prefers-reduced-motion` instead is not enough. The artboards turn every animation off under reduced motion, and some content only appears through an animation, such as the landing page's `koopla init` terminal (see below), so those parts would render empty.

## Known issues in the canvas

- Landing page: the `koopla.json` tab shows a shorthand manifest (`"input": "#/schemas/InvoiceInput"`, `"events": ["invoice.paid"]`) that is not valid under the spec. Use the shape from `spec/README.md` (`"input": { "$ref": … }`, `events` as a map with a `payload`) when BORG-415 builds the page, and fix the canvas.
- Site: Spec: the appendix shows `npx koopla validate koopla.json`, but the `koopla --help` artboard has no `validate` command. Either add it to the CLI design or change the appendix.
- Landing page: under `prefers-reduced-motion`, the `koopla init` terminal stays empty. Its lines start at `opacity: 0` or `max-width: 0`, and only an animation reveals them, but every artboard turns animations off under reduced motion. That fails WCAG 2.1 for people who ask for less motion. Show the final state without animation when BORG-415 builds the page, and fix the canvas.
- Landing page and Site: GitHub README: the package lists name separate repositories (`koopla-dev/hub`, `koopla-dev/cli`, `koopla-dev/spec`, `koopla-dev/adapters`). The code lives in one repository, `koopla-dev/koopla`, with one folder per package ([ADR-0001](../docs/adr/0001-monorepo-layout-and-toolchain.md)). Use the folder paths when BORG-415 and BORG-417 build these pages, and fix the canvas.
- Site: GitHub README: besides the package list, the board ticks v0.1 before it ships, and its first bullet, Contributing and License name desktop apps and `adapters/`, which aren't built. Its quickstart publishes the hub on every network (`-p 7400:7400`), hides the one-time operator token behind `-d`, runs `npx koopla` before `@koopla/cli` is installed (npx then fetches an unrelated `koopla` package), and leaves out the pairing code. It has no demo or 60-second example, which BORG-417's scope asks for, and its badges' value text can't take the board's colours on shields.io. BORG-417 builds the README from [`specs/readme.md`](specs/readme.md) §2, which fixes each one. Fix the canvas to match.
- `koopla dev`: the panel titles (`[1] Apps`, `[2] Live events`, `Budget details`) sit on the panel border, but the panels clip them (`overflow: hidden`). Fix this when BORG-423 builds the view, and on the canvas.
- `koopla --help and errors`: the `Unknown command` error has no code and docs footer. BORG-399 requires one on every error, so the CLI adds it ([`cli/OUTPUT.md`](../cli/OUTPUT.md) §5). Add it on the canvas.
- `koopla test`: a red `●` marks "rules this would break", but `●` means live or online. BORG-409 uses `✕` there. The second fix runs `npx koopla rules update --app budget`, which isn't a command: rules change in git and reach the hub through `rules apply`, so the fix names `npx koopla rules apply` ([ADR-0021 §4.2](../docs/adr/0021-koopla-test-the-check-endpoint-ci-tokens-and-output.md#42-what-it-prints)). The board lists `output.amount` and `output.currency` as the changes "Rules this would break" through `add_row.amount` and `add_row.currency`, but no rule reads an action's output ([ADR-0020 §5](../docs/adr/0020-compatibility-checker-findings-and-rule-use.md#5-what-rules-use)): output changes are breaking and unused, so the spec's sample moves them to the input, which the rules' map entries set. `✓ add_row input matches` and `✕ add_row input.category now required` contradict each other: a part with a breaking change gets no `✓` line of its own. `maps $.amount (number)` names the other app's type, which the check doesn't return, so it's `maps $.amount → add_row.amount`; and the step's result reads `✓ Compared with`, past tense like every result line. Fix the board, and add the states in [`specs/cli-test.md`](specs/cli-test.md): breaking changes no rule uses (`!`), no live manifest, no change, safe changes only, a version conflict, a large manifest with unchanged parts collapsed, the errors and `--format github`. The board predates the drift check (BORG-481): every run that gets past the first step prints a second step line under it, `✓ Compared with the code  koopla.json is up to date` in the board's case, and a `koopla.json` behind the code adds "What koopla init would change" and `W-MANIFEST-DRIFT` above the summary ([`specs/cli-test.md`](specs/cli-test.md) §10).
- Settings, Pairing and tokens: the token table has a "CI contract tests" row, as if CI were an app. A CI token belongs to one app and checks only its contract ([ADR-0021 §3](../docs/adr/0021-koopla-test-the-check-endpoint-ci-tokens-and-output.md#3-who-may-check-and-ci-tokens)), so the page lists it under that app's id, with its `kpl_ci_` prefix and `contracts:check`, beside the app's own token. A monorepo shows one per app. The board also has no "Create CI token" button or panel: [`specs/dashboard-settings-ci-token.md`](specs/dashboard-settings-ci-token.md) draws both (BORG-482). Fix the row, and add the button and panel to the board.
- Site: Docs: "Before you start" asks for Node 20+, but Node 20 reached end of life on 2026-04-30 and `@koopla/sdk` supports Node 22 and later ([ADR-0011 §8](../docs/adr/0011-js-sdk-public-api.md#8-package-layout-dependencies-and-runtimes)). Say Node 22+ when the docs site is built in P3, and fix the canvas.
- Site: Docs: the "Add the SDK" sample never says where the hub's calls arrive. An app also needs one line that serves them: `export const POST = app.fetch` in a Next.js route, or `server.post("/koopla", expressHandler(app))` in Express ([ADR-0011 §5](../docs/adr/0011-js-sdk-public-api.md#5-serving-calls-the-core-and-the-adapters)). Show it per framework when the docs site is built in P3, and add it on the canvas.
- `koopla init` and CLI style guide: a schema gap reads `set to string for now, edit it in koopla.json`. Init leaves a gap open (`{}`) instead of guessing a type ([ADR-0014 §4](../docs/adr/0014-koopla-init-finders-schemas-and-re-runs.md#4-json-schema-from-typescript-types)), so the copy is now `is any` with the source file as the detail, and one fix line in default fg: `It accepts any value for now. Type it in code or set it in koopla.json.` ([`specs/cli-init.md`](specs/cli-init.md) §4). The style guide's sample becomes `is any · accepts any value for now`, and its "Instead of / Write" row `reason is any, accepts any value for now`. Fix both boards.
- `koopla init`: `Found 14 routes and 3 server actions` sits above a list of 4. The line counts what the list offers, so the `next-shop` fixture prints `Found 3 routes and 1 server action`. The Next block's `Watch it live  npx koopla dev` names a P4 command: a Next step shows only once its command exists, as help does. `added @koopla/sdk · 1 dependency` shows the duration instead. Fix the board, and add the later-run plan from `specs/cli-init.md` §6.
- `koopla pair`: design note 1 says pair "only asks for an address when it finds nothing". Both sessions do the opposite: the pair board asks to confirm a hub it found, and the help board stops with `E-HUB-UNREACHABLE` when it finds none. The CLI builds the sessions ([ADR-0016 §2](../docs/adr/0016-koopla-pair-finding-the-hub-contract-check-and-the-token.md#2-finding-the-hub)). Change the note to "pair looks at KOOPLA_HUB and localhost first, and offers the hub it finds. When nothing answers, it says how to start one."
- `koopla pair`: the closing line's `Run npx koopla dev to watch traffic` names a P4 command. Until BORG-423 registers `dev`, the line is `The SDK connects when your app starts, so restart it if it's running.` ([`specs/cli-pair.md`](specs/cli-pair.md) §1). Add the restart hint to the board's line too: a running app reads its environment only at start.
- `koopla pair`: the paired block starts with a green `●`, which means live or online ([`cli/OUTPUT.md`](../cli/OUTPUT.md) §1). The app isn't online until it next starts, so BORG-401 uses `✓`. The board's two scopes are sample data: a default code grants three, and the CLI prints the token's. `Published shop@2.4.1 · 3 actions` uses the style guide's two-space gap instead (`Published shop@2.4.1  3 actions`). Fix the board, and add the states in `specs/cli-pair.md`: a paused rule, re-pairing, the warnings and the errors.
- `koopla rules apply`: the closing line logs the apply `as Alex N.`, but v0.1 has no members: the actor is the operator token, which has no name ([ADR-0017 §7](../docs/adr/0017-koopla-rules-apply-rollback-audit-and-last-ran.md#7-the-audit-record)). BORG-402 prints `as the operator` until members exist (BORG-427), then the member's name. `adds map.lines (sku, qty, price)` names the fields the expression builds, which needs a JSONata parser the CLI doesn't have, so the line is `adds map.lines` ([`specs/cli-rules.md`](specs/cli-rules.md) §2.2). The board draws `→` dim, in the added rule's flow and in `retry.attempts 3 → 5`; it's default fg, as the style guide sets for the glyph. Fix the board, and add the states in `specs/cli-rules.md`: several changes in one rule (`+2 more`), a moved file, check failures with file and line, the two conflicts and the rollback session.
- `koopla --help and errors`: the Rules group has no `rules rollback` or `rules pull` row. BORG-402 adds `rules rollback   Restore the rules from before the last apply`, and BORG-484 adds `rules pull       Write dashboard drafts into rule files` after it ([`specs/cli-rules-pull.md`](specs/cli-rules-pull.md) §10). Add both to the board.
- `koopla --help and errors`: the Hub group has no `audit verify` row (BORG-411) and no `replay` row. BORG-410 lists `replay           Run failed calls again` first in Hub, then `audit verify` ([`specs/cli-replay.md`](specs/cli-replay.md) §7). Add both to the board.
- Dashboard: Events and Overview: replay. The boards replay without asking which rule version runs, have one "Replay now" for any number of failed calls, drop a replayed line from Overview's Problems at once, and put Replay inside a line that is a link. BORG-410 offers "Run with" when a rule changed since the call ran, says "Replay 2 failed calls", keeps the line until newer ones push it out, and adds skips, a batch replay with its dialog and progress, and the timeline's run before the replay ([`specs/dashboard-events.md`](specs/dashboard-events.md) §12). Add them to the boards.
- CLI boards: commands to copy show `npx koopla` on some boards and `koopla` on others. The CLI picks the prefix from how it was launched ([`cli/OUTPUT.md`](../cli/OUTPUT.md) §8), so either is right on a board.
- Dashboard: no light theme. The dashboard has one, designed in the BORG-403 shell spec and kept in `tokens.light.json`. Add it to the canvas, then give `tokens.light.json` a canvas test like `tokens.json`'s.
- Dashboard: no command palette (⌘K). BORG-403 builds it from the shell spec §4. Add a board for its empty, typing, no-results and long-name states.
- Dashboard: no reconnect banner. BORG-403 builds it from the shell spec §3 (reconnecting, lost, offline, back online). Add a board for its states.
- Dashboard: no sign-in board and no signed-out hub card. BORG-445 builds them from `specs/dashboard-sign-in.md`. Add a board for the panel's default, error and session-ended states, and the "Signed out" row to the hub card.
- Site: Docs and `koopla --help and errors`: the Docs "Binary" tab runs `koopla hub start --data ./koopla-data`, and the help board lists `hub start` under Hub. No such command exists: `install.sh` puts the hub binary on the PATH as `koopla-hub`, whose flags are `--db` and `--listen` ([ADR-0029 §7](../docs/adr/0029-release-pipeline-artefacts-signing-dry-runs-and-notes.md#7-installsh)). When BORG-416 builds the page, the tab runs `koopla-hub`, which keeps its database in `./koopla-hub.db` unless `--db` names another file. Drop `hub start` from the help board, and fix the Docs board.
- Site: Docs, Site: GitHub README and `koopla --help and errors`: `docker run -p 7400:7400` publishes the hub's plain-HTTP port on every interface of the host. The docs, the README and the CLI's hints write `-p 127.0.0.1:7400:7400`, which reaches no further than the binary's loopback default ([ADR-0029 §5](../docs/adr/0029-release-pipeline-artefacts-signing-dry-runs-and-notes.md#5-the-hub-image-its-listen-address-and-tls)). Fix the three boards.
- Dashboard: Rules: the rule detail's map shows `lines: $.items.{sku, qty, price}`, which is not valid JSONata: the hub refuses it with `mapping_syntax` (JSONata error S0202). An object constructor needs quoted keys, and `[]` keeps an array for a one-item order: `$.items[].{"sku": sku, "qty": qty, "price": price}` ([ADR-0010 §4](../docs/adr/0010-events-and-rules.md#4-maps-jsonata-through-gnata), `spec/README.md` §9). Build the Rules page (P2) to that, and fix the canvas.
- Settings, Pairing and tokens: the board shows only "no code" and a counting code. BORG-438 builds the used, expired and create-failed states, the copy buttons for the code and the command, and the token table's loading, empty and error states from its Designer spec. Add them to the board.
- Settings, Pairing and tokens: Revoke turns the row into "revoked just now" with an Undo. A revoke can't be undone ([ADR-0007 §7](../docs/adr/0007-hub-authentication-pairing-tokens-and-scopes.md#7-revocation)), so BORG-438 asks first in a confirmation row under the token's row. Replace the Undo with that row on the board.
- Settings, Pairing and tokens: a revoked row fades to 50% opacity, which drops its text below 4.5:1. BORG-438 uses `color.text.subtle` instead. Fix the board.
- Settings, Pairing and tokens: the token rows show display names ("Invoicer"). Spec 0.1 has no display name, so BORG-438 shows the app id. The board also collapses scopes after 2, so a default token's 3 scopes would read "+1 more"; BORG-438 shows up to 3 and collapses only longer lists to 2.
- Dashboard: Overview: the app panel's "Connected via" for the sample `mailer` reads `MCP tools, read-only wiring`. That predates ADR-0025, which makes MCP tools callable by rules, so it's false now. BORG-414 shows `MCP · <host>` for a paired server, like `HTTP · <host>`, and `MCP · stdio, run by the hub` for a server the hub's MCP config runs ([ADR-0025 §2](../docs/adr/0025-mcp-servers-as-apps-lifecycles-tools-versions-and-pairing.md#2-two-transports-two-lifecycles)). Fix the board.
- Settings, Pairing and tokens: the board labels the MCP token's row `Mailer (MCP)`. The page lists app ids (above), so BORG-414 shows `mailer` followed by `(MCP)` in `color.text.muted`, from the app's transport kind. Its "Last used" counts the hub's syncs and calls under the token, since nothing presents it ([ADR-0025 §7](../docs/adr/0025-mcp-servers-as-apps-lifecycles-tools-versions-and-pairing.md#7-pairing-an-mcp-server)). Fix the board's label.
- Dashboard: Overview and Apps: offline apps are drawn at `opacity: .6` in `#9BA1AC`-on-dark grey, which fails WCAG 1.4.11 and drops the sub line below 4.5:1. BORG-404 keeps offline chips at full opacity with a dashed border and a hollow dot. Fix the canvas.
- Dashboard: Overview: chip and cluster names don't truncate and overflow their boxes with long names. BORG-404 gives them one line with an ellipsis and the full name in `title`. Fix the canvas.
- Dashboard: Apps (Focus, Rule lanes, Table): no way to pair an app and no empty-hub state. BORG-404 adds a "Pair an app" button with the Settings pairing panel, and "No apps yet" with that panel. Add both to the boards.
- Dashboard: Apps, Table: the table stops at 14 rows ("Showing 14 of 56"). BORG-404 lists every app that passes the filter. Fix the canvas.
- Dashboard: Events: the board has no empty, loading, error or "deleted after 7 days" states, no app or rule filter, no pending or unmatched rows, and no input or response per call. Its Live toggle's name changes with its state. BORG-405 builds them from `specs/dashboard-events.md`. Add them to the board.
- Dashboard: Overview: the Rules panel's rows have on/off toggles and count runs "today". P1 rules come from git and nothing pauses them yet, so BORG-446 leaves the toggles out and shows each rule's calls per minute, as the rest of the page does. It shares the bottom row with BORG-405's Event stream, as on the board. Its "View all" opens Apps › Rule lanes, which lists every rule, until the Rules page (BORG-412) replaces the placeholder. Fix the canvas when the Rules page (P2) designs pausing.
- Dashboard: Apps, Rule lanes: the board stops at 9 lanes ("Busiest 9 of 212 rules"). BORG-446 lists every rule that touches the filtered apps (spec §3), and colours a lane by its own last call rather than its apps'. Fix the canvas.
- Dashboard: Audit log: people show as "Alex N." and "Mira K.", but v0.1 has no members, so BORG-411 shows "Operator" until BORG-427. Apps show display names ("Budget"), which spec 0.1 doesn't have, so the page shows app ids. The footer's "kept for 90 days" is wrong: entries are kept for good ([ADR-0019 §9](../docs/adr/0019-audit-log-hash-chain-verify-export-and-webhook.md#9-retention-entries-are-kept)), so it reads "Older entries load as you scroll". The board has no `app` or `kind` filter, no webhook status or failing state, no empty, loading or error states, and its pairing code is "for Scanner" though a code isn't tied to an app. BORG-411 builds them from [`specs/dashboard-audit.md`](specs/dashboard-audit.md). Fix the board and add the states.
- `koopla pair`: the board's rules line says the hub still runs a broken rule. Since BORG-408 the hub pauses it in the publish step, holds its events for up to 72 hours, and resumes it when the rule is updated or the app restores what it uses ([ADR-0022 §3](../docs/adr/0022-auto-pause-paused-queue-and-pinning.md#3-which-rules-a-change-pauses)). The CLI prints the paused rules with their findings ([`specs/cli-pair.md`](specs/cli-pair.md) §3). Fix the board.
- Dashboard: Events: a paused rule's calls show as "skipped". They are held, not skipped: the hub holds them and sends them when the rule resumes ([ADR-0022 §6](../docs/adr/0022-auto-pause-paused-queue-and-pinning.md#6-the-paused-queue-and-how-it-fits-the-offline-queue)). "Queued" stays the offline queue's word. BORG-408 shows a grey "❚❚ paused" pill, read as "paused, held until the rule resumes", the sub line "rule paused · held", and a Paused filter chip. Fix the board.
- Dashboard: Overview: the legend says "failing" for both failing calls and a failing contract. "Review" and the app panel's "Contract details" open Contracts at the app (BORG-413); "Run contract test" stays hidden, as `koopla test` runs in CI. Fix the legend.
- Dashboard: Overview and Apps, Rule lanes: BORG-412 gives the Rules panel and Rule lanes the Rules page's statuses (`ruleStatus`, [`specs/dashboard-rules.md`](specs/dashboard-rules.md) §13), so a rule paused by a contract reads paused there too. Add a paused row to both boards.
- Dashboard: Contracts: the board has one tab per action and no counts, filter or folding, so it can't show 40 changes; its diff columns aren't aligned; it has no `breaking`-without-pauses or first-version app, no part switch, no pin failure, and no empty, loading or error states. Its unpicked version dots fail 3:1. "by the Budget app on deploy" and "Notify app owner" need data the hub doesn't keep. Its pinned button puts `text.on-accent` on `text.primary`, which is 1:1 in the light theme, so BORG-413 uses `bg.surface` text there. Its diff columns scroll sideways; inside a table that can't be reached by keyboard, so BORG-413 wraps a long line under its own indent. BORG-413 builds the rest from [`specs/dashboard-contracts.md`](specs/dashboard-contracts.md). Fix the board and add the states.
- Dashboard: Rules: "Sync from git" can't sync: the hub has no access to the repository, and rules arrive through `koopla rules apply` ([ADR-0026 §11](../docs/adr/0026-rules-page-drafts-preview-and-read-model.md#11-what-the-artboard-shows-that-v01-cant)). BORG-412 builds "Deploy from git", a panel with the apply command and the drafts not in git yet. Fix the board.
- Dashboard: Rules: "Open in git →" needs the repository's web address, which the hub doesn't have. BORG-412 puts "✎ Edit rule" in its place and a Copy button on the source path. A repository URL sent with each apply is additive later. Fix the board.
- Dashboard: Rules: History lists commit messages and authors, which only git has. BORG-412 shows the hub's deploys (Changed, Added or Removed, "the operator", the revision and the commit) and the rule's recent runs, and links to the Audit log for pauses and pins. Fix the board.
- Dashboard: Rules: Test run calls the action "in dry-run mode" ("Dry run returned 200 in 38 ms"). Spec 0.1 has no dry-run call, so BORG-412's Test run shows the preview's steps at once, with no Run button, ending "Nothing was sent to invoicer". Fix the board.
- Dashboard: Rules: "Showing the busiest 8 of 212" hides paused and failing rules. BORG-412 lists every rule, busiest first and virtualised, with a search box and the footer "212 rules · busiest first". Fix the board.
- Dashboard: Rules: `invoice-to-budget` reads "failing" with a breaking contract. Since ADR-0022 the hub pauses it, so BORG-412 shows it paused, with the contract's reason in the pause panel and "budget v3.1.0 breaks it" on its THEN card. Fix the board.
- Dashboard: Rules: the board has no search, no editing, no drafts, export, event picker, pause panel or pin picker, and no empty, loading, error or removed states. BORG-412 builds them from [`specs/dashboard-rules.md`](specs/dashboard-rules.md). Add them to the board.
- Dashboard heads-up: `color.text.hint` (#6E7480) on `color.bg.canvas` is 4.19:1, below WCAG AA's 4.5:1 for normal text. In the terminal the user's theme sets the real colour, and the CLI keeps it to detail nobody needs to act on. BORG-403 should not use `text.hint` for text people need.

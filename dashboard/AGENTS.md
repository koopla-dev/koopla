# dashboard/: guide for coding agents

`@koopla/dashboard`: the hub's web UI, in React, Vite and Tailwind 4. AGPL-3.0, private, and shipped inside the hub binary. Today it has the shell (sidebar, hub card, navigation, reconnect banner, ⌘K palette, light and dark themes), built to the BORG-403 shell spec; sign-in: while signed out, main shows the sign-in panel in place of the page (BORG-445 spec); Settings › Pairing and tokens (BORG-438), with Create CI token (BORG-482); Overview and Apps (BORG-404 spec, [ADR-0012](../docs/adr/0012-dashboard-read-model-traffic-groups-pairing.md)), with their rules: Active rules, the app panel's Rules row, the Rules panel, Focus's connections and Rule lanes (BORG-446, ADR-0012 §9); Events with Overview's Event stream and Live events panels (BORG-405 spec, [ADR-0015](../docs/adr/0015-events-feed-read-model-activity-and-filters.md)); replay on the Events detail, its batch bar, the Event stream's lines and the Audit page's `replay.started` (BORG-410, spec §12 of `dashboard-events.md` and §3.14 of `dashboard-audit.md`, [ADR-0024](../docs/adr/0024-replay-runs-selection-rule-versions-and-audit.md) §11); and the Audit log, with This week and the webhook card (BORG-411 spec, [ADR-0019](../docs/adr/0019-audit-log-hash-chain-verify-export-and-webhook.md) §11). A breaking contract shows on Overview and Apps as the health state `contract` (`App.contract.paused`), paused calls on Events as "rule paused · held", and the pause, resume and pin entries in the Audit log ([ADR-0022](../docs/adr/0022-auto-pause-paused-queue-and-pinning.md) §10). Contracts (BORG-413 spec, [ADR-0023](../docs/adr/0023-contracts-page-comparisons-diffs-and-rule-use.md)): each app's contract status, any two stored versions compared with the active rules, the schema diff, the rules that use the app with pin, undo and unpin, and the nav badge that counts apps pausing rules. The Rules page (BORG-412 spec, [ADR-0026](../docs/adr/0026-rules-page-drafts-preview-and-read-model.md)) lists every rule and shows one rule's Mapping, YAML, Test run and History, with pause, resume and pin; edits are drafts on the hub that `koopla rules apply` deploys, and the YAML tab's export steps offer `npx koopla rules pull` first (BORG-484, §11 of `design/specs/cli-rules-pull.md`). Every other page is a placeholder.

## Commands

Run from the repo root.

```sh
pnpm --filter @koopla/dashboard dev      # Vite dev server; /api goes to a hub on 127.0.0.1:7400
pnpm --filter @koopla/dashboard build    # builds to dashboard/dist
pnpm --filter @koopla/dashboard test     # Vitest with jsdom, Testing Library and axe
pnpm --filter @koopla/dashboard e2e      # builds the hub, drives it in Chrome, writes screenshots, side-by-sides and dashboard/e2e-output/report.md
ONLY=events pnpm --filter @koopla/dashboard e2e   # Events, the Overview event panels and the 60 s smoothness check, on the fake hub
ONLY=audit pnpm --filter @koopla/dashboard e2e    # the Audit page's §13 screenshots, axe and keyboard log, on the fake hub
ONLY=rules pnpm --filter @koopla/dashboard e2e    # the Rules page: on the real hub, the edited mapping's preview before saving and the draft's YAML round trip; on the seeded board (e2e/rules-fixtures.ts), spec §16's screenshots, axe and the keyboard log
ONLY=contracts pnpm --filter @koopla/dashboard e2e  # the Contracts page's §13 screenshots, axe and keyboard log, on a real hub seeded through the API
pnpm exec tsc -b dashboard
pnpm exec eslint --max-warnings 0 dashboard    # includes react-hooks and jsx-a11y strict
pnpm exec prettier --check dashboard
make check                               # before you push
```

## Boundaries

- It knows nothing about the hub's code and talks to the hub over HTTP only. The hub embeds `dist/` ([ADR-0001 §6](../docs/adr/0001-monorepo-layout-and-toolchain.md#6-how-the-dashboard-is-embedded)). No other package imports the dashboard.
- Every colour, size, space, radius, shadow and motion value comes from `@koopla/design`, through the generated `@koopla/design/tailwind.css` that `src/styles/index.css` imports. Use token utilities such as `bg-bg-surface` or `p-12`. ESLint (better-tailwindcss) rejects unknown classes, arbitrary values such as `p-[13px]`, and durations, opacities and `/NN` modifiers that aren't tokens ([ADR-0002 §4](../docs/adr/0002-design-tokens.md#4-how-each-consumer-uses-the-tokens)). Sizes that aren't tokens are named once in `src/styles/theme.css` (ADR-0008 §7).
- Folders: `api/` (HTTP and queries), `live/` (the stream and connection status), `theme/`, `ui/` (pieces with no data), `features/<feature>/` (data-reading pieces more than one page uses: `apps/` for health, grouping, the joined app view and the rules joined with their traffic (`rules.ts`), `pairing/` for the pairing card that Settings, Overview and Apps show, `events/` for the event feed that the Events page and the Overview panels read, `rules/` for a rule's status (`ruleStatus`) and its words, which the Rules page, the Overview Rules panel and Rule lanes share), `shell/` (the frame around every page), `pages/<page>/`. ESLint's `no-restricted-imports` enforces ADR-0008's and ADR-0012 §8's import rules: a feature never imports another feature or a page, and a page never imports another page.
- An app's health comes from one function, `features/apps/health.ts` (spec §1). Every view (chips, clusters, list, table, Needs attention) ranks and colours apps through it.
- Routes are in `src/routes.tsx`, one per entry in `PAGES`. A page renders inside `Shell`, starts with one `h1`, and gets focus on navigation. A page's sections are its child routes: `/settings` redirects to `/settings/pairing`.
- [ADR-0008](../docs/adr/0008-dashboard-serving-live-updates-and-theming.md) sets how the hub serves the build, the live stream, the folder layout and its import rules, routing and data fetching, the light theme, and where sizes that aren't tokens live. Read it before you add code.
- The target is WCAG 2.1 AA. Each page's design spec from the Designer covers its states (empty, loading, error, long or odd data) and keyboard use.
- Tests query by role and accessible name with Testing Library. `test/render.tsx` renders the whole dashboard at a path with a fake connection and app list; its `api` option answers other requests, such as `test/hub-api.ts`'s fakes of the pairing and token endpoints, of the Events endpoints, of the audit endpoints (`FakeAuditApi`, which filters through `e2e/audit-fixtures.ts`'s `auditMatches`, as the e2e fake hub does), and of the Contracts endpoints (`FakeContractsApi`: manifests, compare, rule states and pins).
- Events rows never enter the query cache (ADR-0015 §11). `live/` hands the stream's `activity` messages to `useActivity` listeners; `features/events/feed.ts`'s `EventFeed` merges them with the first page by `changes`, holds 500 rows on the page and 50 in a panel, and holds new rows while paused. `matches()` is the hub's filter (ADR-0015 §4), and `wording.ts` says every pill, step and option name. The list is virtualised with `@tanstack/react-virtual`: jsdom has no layout, so tests that render it call `withViewport()` from `test/layout.ts`.
- Replay (ADR-0024): `features/events/replay.ts` decides what a click replays, whether a rule changed (by digest, between the event's `ruleSet` revision and the active set), and words skips, plans and progress; `wording.ts` counts a replayed delivery's run (`attempts − replay.base`). `useReplay` reads `GET /api/v1/replays/{id}` when shown, then on activity at most every 2 s while calls run; the Events batch bar and the Audit page's `result` line share it. Rule revisions are cached for good under `["rule-revisions", n]`. A replay's rows still move through `activity`, never through the replay query. Tests check the exact body each Replay sends through `FakeEventsApi`'s `plans` and `starts`.
- A rule edited on the Rules page is a draft (`PUT /api/v1/rule-drafts/{rule}`), never a live rule; only `koopla rules apply` changes the active set (ADR-0026 §1). The page's preview (`POST /api/v1/rules/preview`, debounced 300 ms, the previous request aborted) is the hub's own check and run, so it matches what routing does: never check or run a map in the dashboard. `yaml` is loaded with a dynamic import, for the YAML tab and Export only. `test/rules-api.ts`'s `FakeRulesApi` fakes the rules, drafts, preview and revisions endpoints.
- Sign-in trades the operator token for the session cookie (`createSession`, ADR-0007 §3); the token never outlives that request. `live/` owns whether the dashboard is signed in: the stream's `401` or `403`, and any API `401`, set the `signedOut` phase.
- Writes go through `api/client.ts` (`postJSON`, `putJSON`, `deleteJSON`, `deleteResource`) and are plain functions in `api/queries.ts`. After a write the page waits for the stream's `invalidate`, or invalidates the topic itself when the answer says the list changed. A `401` from a write signs out like any other.
- `pnpm e2e` starts each theme in a fresh browser and signs in through the panel. It needs Google Chrome installed; set `CHROME` to another binary or `SKIP_BUILD=1` to reuse `bin/koopla-hub`. It runs locally only, not in CI. Its output is ignored by git. Overview and Apps run against fixture hubs (`e2e/fixtures.ts`: 8 apps, 60 in 6 groups with 70 rules, long data, empty), each with its rule set, that `page.route` serves over the real signed-in hub; `test/fixtures.test.ts` checks every fixture body against `hub-api.schema.json`. Pairing from Apps runs on the real hub, so Used arrives through the stream. Events, the Overview event panels and the smoothness check (ADR-0015 §13: long tasks, row elements and heap over 60 s at 50 events a second, then 30 s paused) run on `e2e/fake-hub.ts`, a `node:http` server that serves `dist/`, the Events fixtures (`boardEvents`, `longEvents`, `noEvents`) and a stream the script writes to. It also plans and starts replays as the hub would, moves a replayed call on with `settle()`, and answers rule revisions and `GET /api/v1/replays/{id}` (`auditReplays` for the Audit run). Contracts runs on its own real hub, seeded through the API from `e2e/contracts-fixtures.ts` (Budget's four versions with two rules paused, `ledger`'s 40 changes, the odd cases); only the one failed pin, loading, failure and an empty hub are `page.route`d.

## Designs

Tokens: `design/tokens.json`. Each PNG shows its artboard's first state. Tabs, filters, expanded rows, and the empty and error states are in the source: read its markup and its `Component` script ("Reading an artboard" in [`design/README.md`](../design/README.md)). A UI PR shows screenshots next to the matching PNG and names any deviation with a reason.

| Artboard                | Image                                                   | Source                                        |
| ----------------------- | ------------------------------------------------------- | --------------------------------------------- |
| Overview                | `design/artboards/dashboard/overview.png`               | `design/source/Dashboard.dc.html`             |
| Overview at 56 apps     | `design/artboards/dashboard/overview-56-apps.png`       | `design/source/OverviewScale.dc.html`         |
| Apps, Focus view        | `design/artboards/dashboard/apps-focus.png`             | `design/source/DashboardScale.dc.html`        |
| Apps, Rule lanes view   | `design/artboards/dashboard/apps-rule-lanes.png`        | `design/source/AppsRules.dc.html`             |
| Apps, Table view        | `design/artboards/dashboard/apps-table.png`             | `design/source/AppsTable.dc.html`             |
| Events                  | `design/artboards/dashboard/events.png`                 | `design/source/Events.dc.html`                |
| Rules                   | `design/artboards/dashboard/rules.png`                  | `design/source/Rules.dc.html`                 |
| Contracts               | `design/artboards/dashboard/contracts.png`              | `design/source/Contracts.dc.html`             |
| Audit log               | `design/artboards/dashboard/audit-log.png`              | `design/source/Audit.dc.html`                 |
| Settings                | `design/artboards/dashboard/settings.png`               | `design/source/Settings.dc.html`              |
| Settings, Members       | `design/artboards/dashboard/settings-members.png`       | `design/source/SettingsMembers.dc.html`       |
| Settings, Notifications | `design/artboards/dashboard/settings-notifications.png` | `design/source/SettingsNotifications.dc.html` |

Screens without a board are specified in `design/specs/` ("Specs without a board" in [`design/README.md`](../design/README.md)):

| Screen                                                                        | Spec                                          |
| ----------------------------------------------------------------------------- | --------------------------------------------- |
| Sign-in and the signed-out hub card                                           | `design/specs/dashboard-sign-in.md`           |
| Events and the Overview event panels (extends the Events board)               | `design/specs/dashboard-events.md`            |
| Audit log (extends the Audit board)                                           | `design/specs/dashboard-audit.md`             |
| Create CI token on Settings › Pairing and tokens (extends the Settings board) | `design/specs/dashboard-settings-ci-token.md` |
| Contracts (extends the Contracts board)                                       | `design/specs/dashboard-contracts.md`         |
| Rules (extends the Rules board)                                               | `design/specs/dashboard-rules.md`             |

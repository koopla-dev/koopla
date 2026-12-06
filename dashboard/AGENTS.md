# dashboard/: guide for coding agents

`@koopla/dashboard`: the hub's web UI, in React, Vite and Tailwind 4. AGPL-3.0, private, and shipped inside the hub binary. In P0 it renders a placeholder heading.

## Commands

Run from the repo root.

```sh
pnpm --filter @koopla/dashboard dev      # Vite dev server; /api goes to a hub on 127.0.0.1:7400
pnpm --filter @koopla/dashboard build    # builds to dashboard/dist
pnpm --filter @koopla/dashboard test     # Vitest with jsdom and Testing Library
pnpm exec tsc -b dashboard
pnpm exec eslint --max-warnings 0 dashboard    # includes react-hooks and jsx-a11y strict
pnpm exec prettier --check dashboard
make check                               # before you push
```

## Boundaries

- It knows nothing about the hub's code and talks to the hub over HTTP only. The hub embeds `dist/` ([ADR-0001 §6](../docs/adr/0001-monorepo-layout-and-toolchain.md#6-how-the-dashboard-is-embedded)). No other package imports the dashboard.
- Every colour, size, space, radius, shadow and motion value comes from `@koopla/design/tokens.json`, through the Tailwind `@theme` that BORG-403 generates from it. Use token utilities such as `bg-surface` or `p-12`. Arbitrary values such as `p-[13px]` are not allowed ([ADR-0002 §4](../docs/adr/0002-design-tokens.md#4-how-each-consumer-uses-the-tokens)).
- [ADR-0008](../docs/adr/0008-dashboard-serving-live-updates-and-theming.md) sets how the hub serves the build, the live stream, the folder layout and its import rules, routing and data fetching, the light theme, and where sizes that aren't tokens live. Read it before you add code.
- The target is WCAG 2.1 AA. Each page's design spec from the Designer covers its states (empty, loading, error, long or odd data) and keyboard use.
- Tests query by role and accessible name with Testing Library.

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

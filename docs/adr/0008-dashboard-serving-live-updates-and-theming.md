# ADR-0008: The dashboard: serving, live updates, client structure and theming

- **Status:** Accepted
- **Date:** 2026-12-06
- **Issue:** BORG-403

## Context

BORG-403 builds the frame every dashboard page lives in: the sidebar with the hub's name and health, a reconnect banner, the ⌘K command palette, and light and dark themes. The Designer's shell spec on BORG-403 defines what the user sees. This ADR decides what sits behind it.

Earlier ADRs fixed part of the ground:

- [ADR-0001 §6](0001-monorepo-layout-and-toolchain.md#6-how-the-dashboard-is-embedded): the hub embeds `dashboard/dist` with `//go:embed all:dist` in `hub/internal/dashboard`, and still builds without it.
- [ADR-0002](0002-design-tokens.md): `design/tokens.json` holds exactly the canvas's values, and the dashboard reads them through a generated Tailwind 4 `@theme`. The build step was left to this issue.
- [ADR-0005](0005-hub-core-storage-and-registry-api.md): the hub's API under `/api/v1`, its layering, and the rule that its bodies move into `spec/` in the first PR where TypeScript reads them. It left the live event stream to this issue.

The questions left open:

1. How the hub serves the build: SPA fallback, caching and security headers.
2. How live updates reach the browser, and the contract of that stream.
3. Where the hub's name, version and health come from, including the "degraded" state.
4. How the dashboard's code is laid out: routing, data fetching and connection state.
5. How tokens become Tailwind utilities, where the light theme's values live, and how they are tested.
6. Where component sizes that aren't tokens live.
7. How the saved theme applies before first paint without breaking a strict CSP.
8. How the fonts are bundled.

Constraints that shape the answers:

- The hub is self-hosted and may run with no internet access. It listens on loopback by default.
- The dashboard and the hub ship in one binary, so they always run the same version.
- Authentication is decided in [ADR-0007](0007-hub-authentication-pairing-tokens-and-scopes.md): the dashboard signs in with an HttpOnly session cookie.
- The designs show at most 60 apps. Nothing here pages or virtualises.

## Decision

### 1. What gets added where

```text
spec/
└── hub-api.schema.json          the bodies of /api/v1, including the stream's messages (§5)
hub/
├── cmd/koopla-hub/              mounts /api/ and /, adds --name, runs the monitor, closes streams on shutdown
└── internal/
    ├── core/
    │   ├── feed.go              Feed: in-memory fan-out of changes, published after a commit (§3)
    │   └── monitor.go           Monitor: health checks and presence changes, every 5 s (§4)
    ├── transport/httpapi/       adds GET /api/v1/hub and GET /api/v1/stream
    └── dashboard/               serves the embedded build (§2)
design/
├── tokens.light.json            the light theme's colour values (§7)
├── scripts/tailwind.ts          generates tailwind.css from both token files (§7)
└── tailwind.css                 generated and committed: Tailwind @theme, exported as @koopla/design/tailwind.css
dashboard/
├── index.html                   loads /theme.js, then the app
├── public/theme.js              applies the saved theme before first paint (§8)
└── src/                         see §6
```

```mermaid
flowchart LR
  ui["dashboard (browser)"] -- "GET /api/v1/*" --> httpapi
  ui -- "GET /api/v1/stream (SSE)" --> httpapi
  httpapi --> core["core: Registry, Feed, Monitor"]
  core --> store["store/sqlite"]
  cmd["cmd/koopla-hub"] --> httpapi & dash["dashboard handler"] & core
```

`hub/internal/dashboard` imports nothing from the hub: it serves files. The existing depguard rules already keep it apart from `store` and `transport`.

### 2. The hub serves the build

`cmd` mounts `httpapi` at `/api/` and the dashboard handler at `/`. Requests under `/api/` never reach the dashboard handler, so an unknown API route keeps its JSON `not_found` problem.

`dashboard.New(files fs.FS) http.Handler` takes the embedded `dist` directory. Tests pass an `fstest.MapFS`.

**What it serves:**

| Request                                                                   | Response                                                                                 |
| ------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| Method other than `GET` or `HEAD`                                         | 405, `Allow: GET, HEAD`                                                                  |
| A path that names a file in `dist`                                        | that file                                                                                |
| A missing path under `/assets/`                                           | 404, plain text. A missing chunk must never come back as HTML with a 200.                |
| Any other path (`/`, `/apps`, `/apps/shop`, `/nope`)                      | `index.html` with 200. The client router renders the page, or its own not-found page.    |
| Any path when `dist` has no `index.html` (Go built without the dashboard) | 503, plain text: `dashboard not built: run make build`, as ADR-0001 §6 already promises. |

The hub does not know the client's routes. Repeating the route table in Go to send 404s for unknown pages would make two lists to keep in step, so unknown pages are a 200 with the client's not-found page. The fallback doesn't look at file extensions either: page paths will hold versions and event names, such as `/apps/invoicer/versions/1.2.0`, and those must reach the client.

**Caching:**

| Files                                                         | `Cache-Control`                       | Validator                                                                   |
| ------------------------------------------------------------- | ------------------------------------- | --------------------------------------------------------------------------- |
| `/assets/*`: Vite's output, with a content hash in every name | `public, max-age=31536000, immutable` | none needed                                                                 |
| Everything else: `index.html`, `theme.js`, the favicon        | `no-cache`                            | a strong `ETag`, the SHA-256 of the file, computed once when the hub starts |

Embedded files have no modification time, so `ETag` is the only validator. The handler sets it and lets `http.ServeContent` answer `If-None-Match` with 304. There is no compression in P1: the hub runs on loopback or a LAN, and precompressed assets can be added later without changing anything else.

**Security headers** on every dashboard response:

```text
Content-Security-Policy: default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self';
  font-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self';
  frame-ancestors 'none'
X-Content-Type-Options: nosniff
Referrer-Policy: no-referrer
```

- No inline scripts and no inline `<style>` elements, so no `'unsafe-inline'`, nonces or hashes. React sets `style` through the CSSOM, which CSP does not restrict. Vite's production build injects only `<script src>` and `<link rel="stylesheet">`.
- `font-src 'self'` and `connect-src 'self'` also guarantee the dashboard never calls Google Fonts or any other host (§9).

**Development.** `pnpm --filter @koopla/dashboard dev` runs Vite with `server.proxy` sending `/api` to `http://127.0.0.1:7400`, so the dev server talks to a locally running hub. The stream works through the proxy.

### 3. Live updates: one Server-Sent Events stream

`GET /api/v1/stream` answers with `Content-Type: text/event-stream`, `Cache-Control: no-store` and `X-Accel-Buffering: no` (so nginx doesn't buffer it), and stays open. Each message is one `data:` line holding one JSON object, followed by a blank line:

```text
data: {"type":"hub","hub":{"name":"hub.local","version":"0.1.0","health":{"status":"ok","checks":[{"name":"store","status":"ok"}]}}}

data: {"type":"invalidate","topics":["apps"]}

: keep-alive

```

**Messages.** `type` tells them apart. Each `data` object is validated against `StreamMessage` in `spec/hub-api.schema.json` (§5).

| `type`       | When                                                                                                                                                                | Body                                                   |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------ |
| `hub`        | First on every connection, and again whenever the hub's health changes                                                                                              | `hub`: the same `Hub` body as `GET /api/v1/hub` (§4)   |
| `invalidate` | After a change commits that alters what a list endpoint returns                                                                                                     | `topics`: the collections that changed                 |
| `activity`   | After events are recorded or their deliveries change, at most every 250 ms ([ADR-0015 §7](0015-events-feed-read-model-activity-and-filters.md#7-activity-messages)) | `events`: their rows, and `gap` when rows were dropped |

- **Topics are collection names, and they equal the first segment of the client's query keys** (§6). P1 has `apps`. Each later issue that adds a collection adds its topic and publishes it after its commit: `rules` (BORG-396, [ADR-0010 §6](0010-events-and-rules.md#6-rule-sets-plan-and-apply)), `tokens` and `pairing-codes` (BORG-394, BORG-438), `contracts` (P2).
- **Clients ignore types and topics they don't know.** New ones are additive, as ADR-0005 §7 requires.
- **Keep-alive:** a comment line (`: keep-alive`) every 15 seconds. It keeps proxies from closing an idle connection and lets the client notice a dead one (§6).
- **No replay.** Messages carry no `id:` and the hub keeps no backlog. The stream says _what_ changed, and the client refetches it. On every connection, the first `hub` message tells the client to refetch everything it shows. That covers anything that changed while it was away, and anything that changed between its first fetch and its subscription. The event feed resumes the same way, from its list endpoint ([ADR-0015 §8](0015-events-feed-read-model-activity-and-filters.md#8-merging-and-resuming)).

**Why invalidations and not the data itself.** The REST endpoints stay the one source of every body, the stream's contract stays two small messages, and a message lost at reconnect costs nothing because the client refetches anyway. The cost is one `GET` per change, which is nothing at the rate collections change. The Events feed is different: it streams records at up to 50 a second, so BORG-405 sends them in `activity` messages instead.

**Inside the hub:**

- **`core.Feed`** is an in-memory fan-out. `Subscribe(ctx)` returns a subscription. `Publish(topic)` never blocks: each subscriber keeps a set of pending topics and a one-slot signal, so a slow client delays only itself, and repeated changes to `apps` reach it as one invalidation. `Close()` ends every subscription. It lives in `core` because it does no I/O, and a second hub instance that needs cross-process fan-out (the hosted cloud, later) can turn it into a port then.
- **Who publishes:**
  - `Registry.Publish` publishes `apps` after its `Update` commits, when it created a record or changed an app's current version. `Access.Pair` (ADR-0007 §4) publishes a manifest through the same step and does the same. Following ADR-0005 §4, nothing is published inside the transaction.
  - `Monitor` (§4) publishes `apps` when an app's presence flips, and `hub` when health changes.
  - Heartbeats publish nothing. They move `lastSeenAt` every 30 seconds per app, and refetching the app list for that would be noise. The client sees the new `lastSeenAt` with the next refetch.
- `NewRegistry` and `NewAccess` gain the feed: `core.NewRegistry(store, feed, now)` and `core.NewAccess(store, feed, now, random)`.
- **The handler** in `httpapi` subscribes first, then writes the `hub` message, then loops: it writes coalesced topics as they come and a keep-alive on a timer, and flushes after each write through `http.ResponseController`. It returns when the request's context ends or the feed closes.
- **Shutdown.** `http.Server.Shutdown` waits for open requests, and a stream never finishes by itself. `cmd` registers `feed.Close` with `srv.RegisterOnShutdown`, so every stream ends at once and the hub stops within its 10-second limit. Browsers then see the stream drop and show the reconnect banner until the hub is back.
- **Timeouts.** The server sets no `WriteTimeout`, which would cut streams. If one is ever added, the stream handler has to extend its deadline before each write.

**Authentication.** The stream and `GET /api/v1/hub` sit behind the same authentication as every other `/api/v1` read ([ADR-0007](0007-hub-authentication-pairing-tokens-and-scopes.md)): the session cookie or a bearer token. Like the app list, they are operator reads: `Monitor.Health` takes the principal and refuses anyone else, and the stream reads the health before it sends a header, so an app token gets `403`. The dashboard reads the stream with `fetch` (§6), not `EventSource`, partly so that a bearer token works as well as a cookie. ADR-0007 §7 also requires a long-lived connection to re-authenticate at least every 5 seconds and to close when that fails, so a revoked session or a reset of the operator token ends an open stream. The stream does that check every 5 seconds (BORG-445).

**One stream per tab.** Over plain HTTP/1.1 a browser opens at most 6 connections to one host, and each open tab holds one of them for its stream. That is fine for the few tabs an operator opens. If it becomes a problem, the fix is sharing one stream between tabs or serving HTTP/2, not a different transport.

### 4. The hub's name, version and health: `GET /api/v1/hub`

```json
{
  "name": "hub.local",
  "version": "0.1.0",
  "health": {
    "status": "degraded",
    "checks": [
      {
        "name": "store",
        "status": "failing",
        "detail": "The database can't be read.",
        "since": "2026-12-06T14:27:46.120Z"
      }
    ]
  }
}
```

- **`name`** comes from a new `--name` flag. It defaults to the machine's host name, or `koopla-hub` if that can't be read. `KOOPLA_HUB_NAME`, when it isn't empty, comes before the host name, and the image sets it (ADR-0029 §5, BORG-504). Storing it and editing it in Settings comes later.
- **`version`** is the binary's version, the same string `--version` prints (`dev` in local builds). "self-hosted" on the hub card is copy in the dashboard. When a hosted edition exists, the hub will say so in a new member.
- **`health.status`** is `ok` when every check passes and `degraded` when any fails. Each check has a `name`, a `status` of `ok` or `failing`, and, when failing, a `detail` for people and the `since` time of its first failure. The full error goes to the hub's log, not to the client.
- **`core.Monitor`** runs every 5 seconds from `cmd`, plus once at start. Each run does one read-only `Store.View` that lists the apps, with a 2-second timeout. From that one read it gets two things:
  - the `store` check: failing if the read errors or times out
  - presence: it compares each app's `Online(now)` with the previous run and publishes `apps` when any app flipped. Presence is still computed when it is read (ADR-0005 §2). The monitor only notices when it changes, so an app shows as offline at most 5 seconds after its 90-second timeout.
- `GET /api/v1/hub` returns the monitor's latest result. It never touches the store, so it answers even when the store is the problem.
- P1 has one check. Later issues add their own, such as the delivery queue in BORG-397. A check is a named function that the monitor runs, and only its result reaches the API.

The times on the hub card and the banner ("Offline since 14:27", "Last update 14:27:46") are the browser's: when it lost the stream and when it last received anything. The hub can't report its own disappearance (§6).

### 5. The contract lives in `spec/`

The dashboard is the first TypeScript code that reads the hub API's bodies, so the step ADR-0005 §7 planned for BORG-398 or BORG-401 happens here:

- `spec/hub-api.schema.json`, with `$id` `https://koopla.dev/spec/0.1/hub-api.schema.json`, holds every `/api/v1` body under `$defs`: `App`, `AppList`, `ManifestSummary`, `ManifestList`, `ManifestDetail`, `Problem`, `Hub` and `StreamMessage`. It is part of spec 0.1 and follows ADR-0003's versioning. The path's `/v1` changes only for a breaking change, which would also be a new major spec version.
- `spec/README.md` gets a short section that introduces the hub API and points to the schema.
- `spec/validate` gains `HubAPI(def string, doc []byte) error`. The `httpapi` golden tests check every body against it, including each `data:` of the stream tests, so the Go structs can't drift from the schema.
- **TypeScript types are generated** as ADR-0003 §4 describes: `json-schema-to-typescript`, output committed, a test fails when it is stale. They are exported as `@koopla/spec/types`. The generator lands in this issue with `hub-api.schema.json` as its first input. BORG-398 adds the manifest and call schemas to it.
- The dashboard doesn't validate responses at runtime. It ships with the hub that produced them, and the hub's tests already check every body against the schema.
- BORG-394's ADR may add its own bodies (pairing, tokens) in parallel. Whichever PR lands second adds its `$defs` to the file the first one created.

### 6. The dashboard's code

**Layout.** Dependencies point inward, and ESLint `no-restricted-imports` overrides per folder enforce it.

```text
dashboard/src/
├── main.tsx       providers (QueryClient, Live, Router) and the root render
├── routes.tsx     the route tree and the PAGES table
├── api/           the only code that calls fetch: typed errors, query options. Types from @koopla/spec/types.
├── live/          the stream: SSE parser, connection state machine, query invalidation, useHubStatus()
├── theme/         the theme preference: read, save, apply
├── ui/            small shared pieces without data: Icon, Kbd, Dot, PageHeader
├── shell/         Shell layout, Sidebar, HubCard, Nav, ReconnectBanner, CommandPalette, SkipLink
├── features/      data-reading code that several pages share (ADR-0012 §8)
├── pages/<page>/  one folder per page. Placeholders until BORG-404 and later.
└── styles/        index.css (imports) and theme.css, the dashboard's theme layer (§7)
```

| Folder                   | May import                                                                                                                                               |
| ------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `api`                    | `@koopla/spec/types` only                                                                                                                                |
| `live`                   | `api`                                                                                                                                                    |
| `theme`                  | nothing                                                                                                                                                  |
| `ui`                     | nothing                                                                                                                                                  |
| `shell`                  | `api`, `live`, `theme`, `ui`                                                                                                                             |
| `features`               | `api`, `live`, `ui`. Never another feature ([ADR-0012 §8](0012-dashboard-read-model-traffic-groups-pairing.md#8-the-dashboards-code-a-features-folder)). |
| `pages`                  | `api`, `live`, `ui`, `features`. Never `shell` or another page.                                                                                          |
| `routes.tsx`, `main.tsx` | anything                                                                                                                                                 |

**Routing: TanStack Router**, with the route tree written in code (no file-based generator).

- The root route renders the shell around an `<Outlet>`. Routes: `/`, `/apps`, `/rules`, `/events`, `/contracts`, `/audit`, `/settings`, and the root's `notFoundComponent`. Child routes such as `/apps/$app` come with their pages.
- One `PAGES` table (path, label, icon) feeds the nav, the palette's Pages group and the document title. Nothing lists the pages twice.
- Links are type-checked against the route tree, so a renamed route breaks the build instead of a link.
- Search params are validated per route with `validateSearch`, written as plain functions. `/apps` accepts `q` from BORG-403 on, so the palette's "See all matching apps" link compiles.
- The current nav item is the route that matches the first path segment: `activeOptions: { exact: false }`, except Overview, which is exact. The router sets `aria-current="page"`.
- After each client-side navigation, the shell moves focus to the page's `h1` (`tabindex="-1"`). It doesn't on the first load.

**Data: TanStack Query.**

- `api/client.ts` is a small `fetch` wrapper: same origin, JSON in and out. It turns RFC 9457 problems into `ApiError` (with `status` and the problem's `code`) and network failures into `NetworkError`. Callers branch with `instanceof` and on `code`. Credentials need nothing here: the session cookie travels with every same-origin request ([ADR-0007 §3](0007-hub-authentication-pairing-tokens-and-scopes.md#3-the-operator)).
- `api/queries.ts` defines one query-options factory per resource, with keys whose first segment is the stream's topic: `["apps"]`, `["apps", id]`, `["hub"]`.
- Defaults: `staleTime: Infinity`, `refetchOnWindowFocus: false` and `refetchOnReconnect: false`, because the stream says when data is stale. `retry: 1` for 5xx and network errors, none for 4xx.
- Nav counts come from the same lists as the pages: the Apps count is the length of `["apps"]`. The Rules and Contracts counts, and the palette's Rules group, appear when BORG-396 and P2 add their endpoints. Until then they show nothing, as the spec's loading state does.

**The connection: `live/`.**

- `live/sse.ts` parses `text/event-stream` from a `fetch` body (`ReadableStream`), handling lines split across chunks and comment lines. `EventSource` is not used: it hides its retries, so the banner couldn't show "Next try in 4 s" or retry on demand, and it can't send an `Authorization` header.
- `live/connection.ts` is a state machine with an injected clock, timers and `fetch`. It is the one source of `HubStatus`, which the hub card, the banner and Overview's pill read through `useHubStatus()`. It owns every threshold in the Designer's spec:

| Behaviour                            | Value                                                                                                                 |
| ------------------------------------ | --------------------------------------------------------------------------------------------------------------------- |
| Phase before the first `hub` message | `connecting`                                                                                                          |
| A drop                               | The body ends or errors, a non-2xx answer other than 401 and 403, or 40 s with no bytes (keep-alives come every 15 s) |
| Connect timeout                      | 5 s for the response headers, which counts as a failed attempt                                                        |
| Retries after a drop                 | after 1, 2, 4, 8 and 16 s, then every 30 s                                                                            |
| Phase after a drop                   | stays `online` for 2 s, so a shorter blip shows nowhere, then `reconnecting`                                          |
| `lost`                               | 3 failed attempts or 15 s down, or at once when the browser reports it is offline                                     |
| Browser offline                      | no attempts until the `online` event, then one at once                                                                |
| `retryNow()`                         | cancels the timer and tries at once; `attempting` is true until that try ends                                         |
| Back online                          | the first `hub` message; the banner shows "Back online" for 4 s if it was showing                                     |

- `HubStatus` carries the phase, the latest `Hub` body (name, version and health), `downSince`, `lastReceivedAt`, `nextAttemptAt` and `attempting`. "Offline since" is `downSince`. "Last update" is `lastReceivedAt`, the last time anything arrived, keep-alives included, because until then the client had missed nothing.
- A `401` or `403` is not a drop. The phase becomes `signedOut`, nothing is retried, and the shell shows the sign-in panel (BORG-445, `design/specs/dashboard-sign-in.md`). A `401` on any API request signs out too; a `403` there is the page's own error. After sign-in, `signedIn()` connects again at once. While signed out, `recheck()` tries the stream once when the tab becomes visible again, silently.
- `HubStatus.settled` says the first attempt of the page load has ended. Until then main renders nothing, so a fresh browser goes to sign-in without a page flashing first. `sessionEnded` says a signed-in page load was signed out, which shows the "Signed out of …" notice.
- On each connection's `hub` message, the live module calls `queryClient.invalidateQueries()`, so every query on screen refetches. On `invalidate`, it invalidates each topic's key prefix.

### 7. Tokens into Tailwind, and the light theme

**Light values live in their own file: `design/tokens.light.json`.** It is a DTCG file in the same format, holding only overrides: the same paths as `tokens.json`, with light `$value`s. It is not from the canvas: the Designer's shell spec is its source until the canvas gets a light theme.

- `tokens.json` stays exactly the canvas, so ADR-0002 §3's test doesn't change.
- The two new roles from the spec go into `tokens.json` itself, because their dark values are canvas values: `color.accent.fg` is `{color.accent.default}`, and `color.text.on-accent` becomes `#0A0B0D`.
- **Resolution:** a theme is `tokens.json` with the override file laid over it, and aliases are resolved after that. So `color.border.row` (`{color.bg.control}`) follows the light `bg.control` without its own entry.
- **Only colours change between themes,** plus the colour inside a shadow (`shadow.popover`). Sizes, type and motion are the same in both.
- When one role needs different colours for different uses in one theme, it gets its own alias, as `accent.fg` does for text on the accent. For example, a page that fills with `status.danger` adds `color.status.danger-fill`, because light `status.danger` is a text colour.

**`design/test/themes.test.ts`** checks the light file:

- Every path in it exists in `tokens.json` with the same `$type`.
- Every colour token under `color.bg`, `color.border`, `color.text`, `color.accent` and `color.status` that isn't an alias has a light value, including the ones that stay the same (`accent.default`). `color.terminal`, `color.badge` and `color.base` are not themed.
- Every pair in a contrast table meets its minimum in both themes: 4.5:1 for text and 3:1 for focus rings and state dots. The table starts with the Designer's §5 pairs, and pages add their own pairs. The WCAG 2.1 contrast formula is about 15 lines, with no dependency.

**The generator.** `design/scripts/tailwind.ts` reads both token files and writes `design/tailwind.css`. The file is committed and exported as `@koopla/design/tailwind.css`, so the website (P3) can use the same file. A test regenerates it in memory and fails when the committed file is stale. Run it with `pnpm --filter @koopla/design generate`. It is about 100 lines of our own code instead of Style Dictionary: the value-keyed names, `light-dark()` and the Tailwind namespaces would all need custom Style Dictionary formats anyway.

- It starts the `@theme` with `--*: initial`, as ADR-0002 §4 says.
- A themed colour becomes `light-dark(<light>, <dark>)`. A colour without a light value is emitted as it is.
- It does not set `color-scheme`, because each consumer chooses: the dashboard supports both, and a dark-only page sets `color-scheme: dark` and gets the canvas values.

**Names.** A Tailwind variable is the token's path under the Tailwind namespace for its kind, so every class maps back to exactly one token. Tailwind 4.3.5 compiles each of these (checked while writing this ADR):

| Token                       | Variable                                             | Utilities                                                                     |
| --------------------------- | ---------------------------------------------------- | ----------------------------------------------------------------------------- |
| `color.<group>.<name>`      | `--color-<group>-<name>`                             | `bg-bg-surface`, `text-text-muted`, `border-border-pane`, `outline-accent-fg` |
| `opacity.<hex>`             | `--opacity-<hex>`                                    | `bg-base-black/AA`, `opacity-40`                                              |
| `font.family.<name>`        | `--font-<name>`                                      | `font-sans`, `font-mono`                                                      |
| `font.weight.<name>`        | `--font-weight-<name>`                               | `font-medium`                                                                 |
| `font.size.<key>`           | `--text-<key>`                                       | `text-12-5`                                                                   |
| `font.display.<key>`        | `--text-display-<key>`                               | `text-display-xl`                                                             |
| `font.line-height.<key>`    | `--leading-<key>`                                    | `leading-150`                                                                 |
| `font.letter-spacing.<key>` | `--tracking-<key>`                                   | `tracking--25`                                                                |
| `spacing.<key>`             | `--spacing-<key>`                                    | `p-12`, `gap-9`, `mt-4`                                                       |
| `radius.<key>`              | `--radius-<key>`                                     | `rounded-12`, `rounded-pill`                                                  |
| `shadow.<name>`             | `--shadow-<name>`                                    | `shadow-popover`                                                              |
| `motion.easing.<name>`      | `--ease-<name>`                                      | `ease-out`                                                                    |
| `motion.duration.<key>`     | `--duration-<key>`, for the theme layer's animations | `duration-200`, which Tailwind writes as `200ms`                              |

- `bg-bg-surface` repeats the group on purpose. `bg.hover`, `border.hover` and `accent.hover` would otherwise collide, and the full path makes a misused role easy to spot in review (`text-border-hover`).
- `--opacity-*`, and the size namespaces in the theme layer below, are not in Tailwind's table of documented namespaces. Tailwind 4.3.5 reads them, and `no-unknown-classes` (below) fails if an upgrade stops it.
- **Opacity modifiers name the canvas's hex alpha.** `/AA` is 66.7%, and `/40` is `opacity.40`, which is 25.1%, not 40%.
- The test also compiles one utility per token with Tailwind's `compile()` and fails if any produces no CSS.

**The dashboard's theme layer: `dashboard/src/styles/theme.css`.** Values the dashboard needs that are not canvas tokens live here, in one reviewed file. Each comes with a comment naming the artboard or spec it comes from.

- **Component sizes**, named by role in Tailwind's per-property size namespaces (`--width-*`, `--height-*`, `--size-*`, `--max-height-*`): `--width-sidebar: 220px`, `--width-search: 210px`, `--width-palette: 560px`, `--height-control: 30px`, `--size-hub-tile: 30px`, `--size-dot: 8px`, `--max-height-palette-results: 360px`. That gives `w-sidebar`, `h-control` and `size-dot`. A size is named once and reused, so Overview's Pause button and the banner's Retry share `h-control`. Sizes are not added to `tokens.json`: ADR-0002's test covers spacing, not widths, and a component's size is the component's decision.
- **`--spacing-0: 0px`**, the one step that isn't on the canvas, for resets such as `min-w-0` and `inset-0`. Without it those classes produce nothing.
- **Keyframes** from the canvas (`beat`, `spin`, `rise` and the rest), as `@keyframes` with `--animate-*` variables built from the motion tokens. They stay here: the website's boards define keyframes with the same names but other values, so the site keeps its own ([ADR-0027 §4](0027-site-package-astro-tokens-demo-and-lighthouse.md#4-tokens-and-styles)).
- **Compositions** of tokens that differ by theme, such as the palette's backdrop: `base.black` at `opacity.AA` in dark and `opacity.30` in light, written with `light-dark()` over token variables.
- `:root { color-scheme: light dark }`, `[data-theme="light"] { color-scheme: light }` and `[data-theme="dark"] { color-scheme: dark }` (§8).

**Guards.** `eslint-plugin-better-tailwindcss` (MIT, supports ESLint 10 and Tailwind 4) runs on the dashboard, with its entry point set to `src/styles/index.css`:

- `no-unknown-classes`: a class that produces no CSS fails. That catches typos, and classes whose token was removed from the canvas, which would otherwise disappear silently.
- `no-restricted-classes`: arbitrary values (`[…]` and `(…)`) fail. So do bare-value utilities whose value is not a token key: `duration-*`, `delay-*`, `opacity-*` and `/NN` opacity modifiers. `eslint.config.js` builds these patterns from `@koopla/design/tokens.json`.

This is the lint rule that ADR-0002 §4 said review would stand in for.

### 8. The theme applies before first paint

- **System is pure CSS.** `color-scheme: light dark` on `:root` makes every `light-dark()` follow `prefers-color-scheme`, with no script. The default theme can't flash, even if JavaScript fails.
- **A saved choice** (`light` or `dark`) is in `localStorage` under `koopla.theme`. `dashboard/public/theme.js` is a classic script of a few lines, loaded with a plain `<script src="/theme.js">` in `<head>` before the stylesheet. It sets `data-theme` on `<html>` before the body is parsed. It is same-origin, so `script-src 'self'` allows it.
- `theme/` in the app saves the choice from the palette and sets or removes `data-theme`. "Use system theme" removes the key and the attribute. It also listens for the `storage` event, so other tabs follow.
- `color-scheme` also themes scrollbars and form controls, as the spec asks.
- `light-dark()` needs Chrome and Edge 123, Firefox 120 or Safari 17.5. Every one of them has shipped it since May 2024. Older browsers are not supported.

### 9. Fonts are bundled

- `@fontsource/geist` and `@fontsource/geist-mono` (OFL-1.1). `src/styles/index.css` imports one CSS file per weight: 400, 500 and 600 for each family, matching `font.weight.*`.
- Vite copies the `woff2` files into `assets/` with hashed names, so they get the immutable caching from §2. The static Fontsource packages declare the families as `Geist` and `Geist Mono`, which are the names `font.family.*` uses. The variable packages name them `Geist Variable` and would need a token change.
- `font-display: swap`, the Fontsource default.
- The OFL needs its text shipped with the fonts. The build copies it to `dist/licenses/geist-OFL.txt`, and `LICENSING.md` lists the fonts as bundled third-party assets.
- No request ever leaves the hub's origin, which the CSP enforces (§2).

### 10. Tests

| Where                            | Tests                                                                                                                                                                                                                                                                |
| -------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `hub/internal/dashboard`         | On an `fstest.MapFS`: a hashed asset is immutable; an unknown page gets `index.html` with `no-cache` and the CSP; a missing asset is a 404; `If-None-Match` gives 304; `POST` gives 405; no `index.html` gives the 503                                               |
| `hub/internal/core`              | `Feed`: topics coalesce, a stuck subscriber never blocks `Publish`, `Close` ends every subscription. `Monitor` with a fake clock: presence flips at the 90-second boundary publish `apps`; a failing store gives `degraded` and publishes `hub`; recovery clears it  |
| `hub/internal/transport/httpapi` | Golden `GET /api/v1/hub`. The stream: `hub` comes first, a publish produces `invalidate`, keep-alives come at an injected interval, the stream ends when the feed closes. Every body and every `data:` passes `validate.HubAPI`                                      |
| `hub/cmd/koopla-hub`             | `/api/nope` is still a JSON `not_found`; `/apps` serves the dashboard; shutdown returns while a stream is open                                                                                                                                                       |
| `spec`                           | `hub-api.schema.json` compiles and its `$id` matches; generated types are not stale                                                                                                                                                                                  |
| `design`                         | `tailwind.css` is not stale; every token compiles to a utility; `themes.test.ts` (§7); `tokens.test.ts` unchanged                                                                                                                                                    |
| `dashboard` (Vitest, jsdom)      | The SSE parser across chunk boundaries. The connection machine on fake timers through every row of the table in §6. Theme preference. The current nav item for each route. Palette keyboard and ARIA. Focus after navigation. `axe-core` on the shell in both themes |

Screenshots for the PR, the full-page axe run and the keyboard walkthrough the Designer asks for use a local Playwright script, `pnpm --filter @koopla/dashboard e2e`. It needs Chrome, so like `design/render.js` it does not run in CI. BORG-406's end-to-end test can decide whether CI gets a browser.

### 11. Delivery

Two PRs on BORG-403, in order. Each one works and can be checked on its own.

1. **The hub serves the dashboard and its live API:** §2 to §5 and their tests. The P0 placeholder page is served from the binary, and `curl -N localhost:7400/api/v1/stream` shows the messages. No UI changes, so there is no Designer review.
2. **The dashboard shell:** §6 to §9, the light theme and the generator in `design/`, the shell and the placeholder pages. The Designer reviews it against the spec and the artboard before QA merges it.

The second PR also adds the three gaps in the canvas the Designer listed to "Known issues in the canvas" in `design/README.md`: no light theme, no command palette and no reconnect banner.

## Options considered

- **WebSocket for the dashboard's stream.** It is two-way, and the dashboard only listens: pausing the Events feed is the page's own state. It needs a library or a hand-written framing layer in Go, it isn't plain HTTP for proxies and tests, and auth on the upgrade request is awkward. The WebSocket transport in P4 is for desktop apps, a different job. Rejected.
- **`EventSource` instead of `fetch`.** It hides its reconnects, so the banner's states, countdown and "Retry now" can't be built on it, and it can't send headers. Rejected.
- **Polling.** Simple, but it either lags or keeps the hub busy, and the Events page needs a push anyway. Rejected.
- **Streaming full resources instead of invalidations.** That makes a second copy of every body's contract, and each message has to be applied in the right order. Rejected for collections. The Events feed streams its records (`activity`).
- **Replay with `Last-Event-ID`.** It needs a backlog in the hub. Refetching after a reconnect is simpler and always correct for collections. The event feed didn't need it either ([ADR-0015 §8](0015-events-feed-read-model-activity-and-filters.md#8-merging-and-resuming)).
- **Light values as `$extensions["dev.koopla.theme"].light` on each token** (the Designer's proposal). One file, with each light value next to its dark one, and ADR-0002's test unaffected. But canvas values and designed values then share one file, and a re-export from the canvas has to carry the extensions along. A separate override file keeps `tokens.json` exactly the canvas, needs no exception in ADR-0002, and has the shape token tools use for modes: a base file plus one file per mode. Rejected, narrowly.
- **A `color.light.*` group in `tokens.json`.** It breaks ADR-0002's canvas test and doubles every colour name. Rejected.
- **`[data-theme]` blocks that redefine every variable, plus a `prefers-color-scheme` media query.** Each light value is written twice, and the system default depends on a selector order. `light-dark()` states each colour once. Rejected.
- **Applying the theme with an inline script.** It needs `'unsafe-inline'`, or a hash that the hub has to learn from the build. Rejected. **A cookie that the hub reads to template `index.html`** would mean the hub rewriting the dashboard's HTML. Rejected.
- **Per-utility colour namespaces** (`--background-color-*`, `--text-color-*`), which would give `bg-surface` and `text-muted`. Every colour used as text, fill, border, outline or ring would have to be written into each of those namespaces, and Tailwind doesn't document them. One `--color-*` variable per token works with every colour utility. Rejected for the full-path names.
- **Style Dictionary.** See §7. Rejected for now.
- **React Router.** It is simpler and better known. But TanStack Router type-checks links and search params against the route tree, which the Apps and Events filters (BORG-404, BORG-405) depend on, and it pairs with TanStack Query. Chosen narrowly.
- **Router loaders instead of TanStack Query.** Loaders fetch per route, but the shell's data (the hub, the app list for counts and the palette) belongs to no route, and the stream needs one cache to invalidate. Rejected.
- **Variable fonts** (`@fontsource-variable/*`). One file per family, but they declare `Geist Variable`, which doesn't match `font.family.*`. Rejected; static weights match the tokens and the three weights we use.
- **One PR.** It would be about 3,500 lines across Go, the spec and React, and only half of it needs the Designer's review. Rejected for the two PRs in §11.

## Consequences

- The dashboard has one pattern for every page: a query per resource, keyed by its topic, kept fresh by the stream with no polling. A new collection adds a topic and a publish after its commit, and nothing else in the live module changes.
- The hub's API, the stream included, is described by a schema in `spec/`, and Go tests hold the hub to it. TypeScript gets generated types, and ADR-0003's generator now exists.
- `tokens.json` stays exactly the canvas. The light theme is a second, smaller file with its own test, and when the canvas gets a light theme, that file gets a canvas test too.
- Class names are longer than Tailwind's defaults (`bg-bg-surface`) and map one-to-one to tokens. Lint rejects any class that isn't a token utility.
- An unknown dashboard URL returns 200 with the client's not-found page.
- The dashboard needs a 2024 browser for `light-dark()`.
- Each open tab keeps one connection to the hub for its stream.
- The hub runs one background goroutine for health and presence. ADR-0005's rule that presence is computed when read still holds: the monitor only notices changes.
- [ADR-0001 §6](0001-monorepo-layout-and-toolchain.md#6-how-the-dashboard-is-embedded), [ADR-0002](0002-design-tokens.md) (§1, §3 and §4), [ADR-0003 §4](0003-spec-layout-versioning-and-consumption.md#4-how-packages-use-the-spec) and [ADR-0005](0005-hub-core-storage-and-registry-api.md) (Context, §3 and §7) now point here for the decisions above.

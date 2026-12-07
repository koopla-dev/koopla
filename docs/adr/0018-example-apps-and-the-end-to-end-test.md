# ADR-0018: The example apps and the end-to-end test

- **Status:** Accepted
- **Date:** 2026-12-07
- **Issue:** BORG-406

## Context

BORG-406 adds two small apps that prove the whole loop works and double as the quickstart: `examples/shop` (Next.js) publishes `order.paid`, `examples/invoicer` (Express) serves the invoice action, and one rule with a JSONata map joins them. An end-to-end test in CI starts the hub, pairs both apps, fires the event, and checks the invoice and the hub's record of it. It is done when that test passes in CI on every PR, and when the quickstart can be followed with the two apps in under five minutes.

**What is already fixed elsewhere:**

- **[ADR-0001](0001-monorepo-layout-and-toolchain.md)**: `examples/*` are workspace packages named `@koopla-examples/<name>`, MIT, and never import AGPL code. A new top-level folder needs an update to ADR-0001. CI runs `make` targets only, so every failure reproduces locally.
- **[ADR-0007](0007-hub-authentication-pairing-tokens-and-scopes.md)**: the hub prints the operator token once, on stderr, at its first start (§3). The operator creates pairing codes with `POST /api/v1/pairing-codes` (§4), which is what the dashboard's Settings button sends.
- **[ADR-0011](0011-js-sdk-public-api.md)**: `export const POST = app.fetch` is the whole Next.js integration, Express uses `expressHandler(app)` before any body parser, and the SDK reads `KOOPLA_HUB`, `KOOPLA_TOKEN` and `KOOPLA_APP_URL`, environment first.
- **[ADR-0016](0016-koopla-pair-finding-the-hub-contract-check-and-the-token.md)**: `koopla pair --hub <url> --code <code>` asks nothing else, and writes `.env.local` and `.gitignore` beside `koopla.json`.
- **[ADR-0017](0017-koopla-rules-apply-rollback-audit-and-last-ran.md)**: `koopla rules apply [folder] --yes` reads the operator token from `KOOPLA_OPERATOR_TOKEN`. It writes a `rules.applied` audit entry, which BORG-411 (P2) made readable through the audit log's API ([ADR-0019](0019-audit-log-hash-chain-verify-export-and-webhook.md)).
- **`dashboard/e2e/run.ts`** already starts a real hub on a free port and reads the operator token from its stderr. It runs only locally, because it needs Chrome.

This ADR decides how the examples sit in the workspace, how a test starts the hub and pairs both apps with no prompts, and where that test lives and how CI runs it.

## Decision

### 1. The names come from the spec

- **The action is `invoicer.create_invoice`**, not the issue's `invoices.create`. The manifest schema's action names match `^[a-z][a-z0-9]*(_[a-z0-9]+)*$`, so they can't contain a dot. The spec README, the Docs quickstart artboard and the pair and Events artboards all use `create_invoice`.
- **The rule is the spec README's `rules/invoice-on-order.yaml`**, the same file the Docs artboard shows: `shop.order.paid` → `invoicer.create_invoice`, mapping `billTo: $.customer.email`, `amount: $.total` and `currency: $.currency`. P3's docs page can then show the example's files as they are.

### 2. The examples in the workspace

```text
examples/
├── README.md                     the quickstart (§6)
├── rules/invoice-on-order.yaml   the rule. Not a package: it has no package.json, so pnpm skips it
├── shop/                         @koopla-examples/shop: Next.js App Router, Node runtime
│   ├── koopla.json               written by `koopla init`, committed. Publishes order.paid, serves no actions
│   ├── .gitignore                .env.local and what Next.js generates
│   ├── src/koopla.ts             the app and its order.paid event, with a Zod schema
│   ├── src/orders.ts             the test orders, in memory
│   ├── app/page.tsx              the orders, each with a Pay button: a plain <form method="post">
│   ├── app/orders/[id]/pay/route.ts   POST: publishes order.paid, then 303 back to / (§3)
│   ├── app/api/koopla/route.ts   export const POST = app.fetch, so transport.url is real
│   └── instrumentation.ts        connects on start, so the dashboard shows the shop online
└── invoicer/                     @koopla-examples/invoicer: Express 5, run by Node from .ts
    ├── koopla.json               written by `koopla init`, committed. Serves create_invoice
    ├── .gitignore                .env.local
    ├── src/invoices.ts           create_invoice and the invoices, in memory, keyed by call id
    └── src/server.ts             POST /koopla (expressHandler), GET /invoices, connects on start
```

The file names inside each app are the Engineer's to change. The packages, routes, contracts and environment are what this ADR fixes.

**Each example is shaped like an app that installed Koopla:**

- `"private": true`, `"license": "MIT"`, `"type": "module"`, with an `AGENTS.md` and a `CLAUDE.md` that holds only `@AGENTS.md` (`examples/AGENTS.md`). `AGENTS.md` also holds the block `koopla init` adds.
- `dependencies`: `@koopla/sdk` (`workspace:*`), the framework and `zod`. `devDependencies`: `@koopla/cli` (`workspace:*`), so `pnpm koopla …` runs in the app's folder as in the Docs artboard. pnpm 12 links the `koopla` bin before `cli/dist` exists, so it works once `make build` has run. The versions are the ones `cli/`'s fixture apps already pin (`next` 16.5.0, `express` 5.3.0, `zod` 4.6.7), so the lockfile gains no second copy.
- Scripts: `dev` (the quickstart), `start` (the end-to-end test), `build` (shop only, `next build`) and `test`. `test` runs Vitest on the app's own logic, so `make test` covers it: the invoicer returns the same invoice for a retried call id, and the shop's payload passes its event schema.
- Its `tsconfig.json` is a reference in the root `tsconfig.json`, so `tsc -b` and `make lint` check it. The shop's is `noEmit`, as `dashboard/tsconfig.node.json` is. The invoicer's allows `.ts` imports and is `noEmit`, because Node 24 runs it from source (`node --env-file-if-exists=.env.local src/server.ts`) with no build step.
- ESLint gives the shop's TSX the dashboard's `react-hooks` and `jsx-a11y` strict rules.
- Its `.gitignore` already lists `.env.local`, so `koopla pair` finds it covered and leaves the repo clean.

**Ports.** The shop serves on 3000 and the invoicer on 3001, from `PORT`. Each `koopla.json`'s `transport.url` is the quickstart's address (`http://localhost:3000/api/koopla`, `http://localhost:3001/koopla`), so the quickstart needs no `KOOPLA_APP_URL`. The hub already allows plain HTTP to loopback hosts.

**No design tokens.** The shop stands in for someone else's app, and an example must still work when it's copied out of the repo, where `@koopla/design` isn't available (it is never published). Its few styles are CSS custom properties at the top of one stylesheet, set by the Designer's spec. The invoicer has no UI: `GET /invoices` answers JSON.

### 3. What each app does

**The shop.** Its test orders are made up and held in memory. The first one has a fixed id, which the end-to-end test pays (§4). The shop's `AGENTS.md` says so.

- **`POST /orders/{id}/pay`** is what the Pay button's form sends. It publishes `order.paid` with `orderPaid.publish(…)` and answers `303`:
  - when the publish succeeds: `Location: /?paid=<order>&event=<evt id>`, with the id from the hub's `EventReceipt`. The page then says the order was paid and links to the event in the dashboard (`<hub>/events?event=<id>`, ADR-0015).
  - when it fails: `Location: /?failed=<order>&reason=<KooplaErrorCode>`. The order stays unpaid, so the person can start the hub or pair the shop and press Pay again. A real shop records the payment whatever happens and keeps the event in an outbox. The example skips that so the quickstart can be retried.
  - An unknown order is `404`. A paid order publishes nothing and returns to `/`, so each order sends one event.
- **A route handler, not a Server Action.** A Server Action's endpoint is an internal id, so neither a test nor `curl` could call it. With a plain form, the test's request is exactly what the button sends, and the page needs no client JavaScript.
- **The payload** carries at least `customer.email`, `total` and `currency`, the fields the rule maps. Its exact schema is whatever `koopla init` writes from the shop's types.

**The invoicer.** `create_invoice` takes `{ billTo, amount, currency }` and returns the invoice: `id`, `status`, `billTo`, `amount`, `currency`. It is declared `idempotent: true`, and the handler keys invoices by `call.id`, so a retried call returns the first invoice and creates no second one (ADR-0013: a call id is its idempotency key). `GET /invoices` lists the invoices, newest first, as `{ "invoices": [...] }`.

### 4. The end-to-end test

**It lives in a new top-level package, `e2e/` (`@koopla/e2e`).** It tests the hub, the CLI, the SDK and both examples together, so it belongs to none of them. It is private, never published, and AGPL like the rest of the root's tooling (ADR-0001 §7). It needs no LICENSE file of its own. It imports nothing from another package except the types in `@koopla/spec/types`. Everything else it reaches as a process or over HTTP:

| Package       | How the test reaches it                                                                                    |
| ------------- | ---------------------------------------------------------------------------------------------------------- |
| the hub       | `bin/koopla-hub`, which `make e2e` builds                                                                  |
| the CLI       | `node` on the `koopla` bin, found through `@koopla/cli`'s `package.json` (a dev dependency), with `--json` |
| both examples | their `start` scripts, run by pnpm in their folders                                                        |

```text
e2e/
├── AGENTS.md, CLAUDE.md
├── package.json        "e2e": "vitest run", and no "test", so `pnpm -r test` skips it
├── tsconfig.json       a reference in the root tsconfig.json
├── vitest.config.ts    one file at a time, 120 s per test
├── src/                the harness: free ports, processes and their logs, waiting, the hub's API
└── test/quickstart.test.ts   the steps below, in the quickstart's order
```

**Isolation.** Each run gets a fresh temporary folder for the hub's database and the pairing copies, and a free loopback port for each process, found the way `dashboard/e2e/run.ts` finds them. A run never writes into the repo, never touches a developer's `.env.local`, and can run while their own hub uses port 7400. Every child gets the test's environment with all `KOOPLA_*` variables removed, then only the ones the test sets.

**The steps.** No step asks anything: every answer is a flag, and `--json` makes a missing one fail with `E-NEEDS-ANSWER` instead of waiting.

| #   | Quickstart step         | The test                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| --- | ----------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 0   | (`koopla init`)         | In each example's folder, `koopla init --dry-run --yes --json` gives an empty `changes`: the committed `koopla.json` is what init writes from the code. Nothing is written.                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| 1   | Run the hub             | Starts `bin/koopla-hub --listen 127.0.0.1:<port> --db <tmp>/hub.db --name e2e`, and reads the operator token from stderr by its format alone (`^ {2}(kpl_op_[0-9a-f]{64})$`). It is ready when `GET /api/v1/hub` with no credential answers `401 unauthenticated`, the probe `koopla pair` uses.                                                                                                                                                                                                                                                                                                                                                     |
| 2   | Create two codes        | `POST /api/v1/pairing-codes` `{}` twice, with the operator token: the request the Settings button sends.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| 3   | Pair each app           | Copies the app's `koopla.json` into `<tmp>/<app>/` and runs `koopla pair --hub <hub> --code <code> --json` there, with `KOOPLA_APP_URL` set to the app's loopback URL. Expects `ok`, then reads `KOOPLA_TOKEN` from `<tmp>/<app>/.env.local` with `util.parseEnv`.                                                                                                                                                                                                                                                                                                                                                                                   |
| 4   | Apply the rule          | In `examples/shop`, runs the README's `koopla rules apply ../rules`, plus `--hub <hub> --yes --json`, with `KOOPLA_OPERATOR_TOKEN`. Expects `ok` with `invoice-on-order` added. It only reads the repo.                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| 5   | Start both apps         | Starts each app with its `start` script (the shop's serves the `next build` output), with `PORT`, `KOOPLA_HUB`, `KOOPLA_TOKEN` and `KOOPLA_APP_URL`. The environment wins over any `.env.local` there, in Next.js and in `node --env-file-if-exists`. Each is ready when `GET /` (shop) or `GET /invoices` (invoicer) answers `200`.                                                                                                                                                                                                                                                                                                                 |
| 6   | Pay a test order        | `POST /orders/<first order>/pay` on the shop, with an empty form-encoded body, without following redirects. Expects `303` with an `event` id in `Location`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| 7   | Watch it run            | Waits until the invoicer's `GET /invoices` holds one invoice and `GET /api/v1/events/<id>` shows the event `valid` with one delivery for `invoice-on-order` that is `delivered`. Its first attempt is `ok`, and its response is that invoice. The invoice's `billTo`, `amount` and `currency` equal the payload's `customer.email`, `total` and `currency`, and the delivery's `input` holds the same values.                                                                                                                                                                                                                                        |
| 8   | (`koopla replay`)       | With the rule applied again at 1 attempt from the run's folder, the invoicer stopped and a second order paid, the call fails with `attempts_exhausted`. Once the invoicer is back, `koopla replay <event> --yes --json` sends it, the invoicer bills it once, and a second replay finds nothing to replay ([ADR-0024 §12](0024-replay-runs-selection-rule-versions-and-audit.md#12-tests)).                                                                                                                                                                                                                                                          |
| 9   | (`koopla audit verify`) | `koopla audit verify --hub <hub> --json` gives `intact`, and the audit log holds each step before it, oldest first ([ADR-0019 §12](0019-audit-log-hash-chain-verify-export-and-webhook.md#12-tests)).                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| 10  | (`koopla test`)         | In the invoicer's paired copy, `koopla test --hub <hub> --json` exits 0 with `publish` `unchanged`: the copy's `transport` differs from the published one, which the check ignores. With `currency`, which `invoice-on-order` maps, removed from `create_invoice`'s input, it exits 1 with `E-RULES-INCOMPATIBLE`, naming the rule and its map entry ([ADR-0021 §10](0021-koopla-test-the-check-endpoint-ci-tokens-and-output.md#10-build-order-and-tests)). The copy holds only `koopla.json`, so `drift` is `skipped` with `no_project`.                                                                                                           |
| 11  | (`koopla test`)         | On a copy of `examples/invoicer` with its code, the committed `koopla.json`, its `node_modules` linked and the paired copy's `.env.local`, `koopla test --hub <hub> --json` gives `drift.status` `current`. With a field added to the `Invoice` interface in `src/invoices.ts`, it exits 0 with `drift.status` `behind`, a `changed` change for the schema `Invoice` and `W-MANIFEST-DRIFT`. After `koopla init --yes --no-install` and `version` set to `1.3.0`, it exits 0 with `drift` `current`, `publish` `new` and one safe finding ([ADR-0021 §11.8](0021-koopla-test-the-check-endpoint-ci-tokens-and-output.md#118-build-order-and-tests)). |

- **Why pair a copy.** `pair` writes `.env.local` and `.gitignore` beside `koopla.json`. In the real folder it would replace a developer's own token. The copy goes through the same code: reading the file, applying `KOOPLA_APP_URL`, the exchange and both writes. The apps then get the token from the environment, as they would in production.
- **The same `KOOPLA_APP_URL` for `pair` and the app,** so the app's own publish on connect sends the same document and gets `200`, not `version_conflict` (ADR-0011 §3).
- **"The audit entry".** The audit log has no read API before BORG-411, and the test reads no store. So in P1, the entry the test checks is the hub's record of the event, which the Events page shows (step 7). BORG-411 added the API: step 4 now checks its `rules.applied` entry, and step 8 runs `koopla audit verify` and checks that the log holds each step (ADR-0019 §12).
- **Waiting.** Every wait polls every 100 ms. The hub may take up to 10 s, each app 30 s, and the invoice and its delivery 15 s. A wait that runs out fails, naming the step and what it last saw.
- **Stopping.** Each long-running child starts in its own process group and is stopped by `SIGTERM` to the group, then `SIGKILL` after 5 s. This happens in `afterAll`, whether the test passed or failed, and then the temporary folder is removed. pnpm's and Next.js's child processes stop with the group. Windows isn't supported (ADR-0001 §5).
- **When a step fails,** the test prints the last 100 lines of each process's output (hub, shop, invoicer), each line prefixed with the process's name, and the `--json` result of the CLI step that failed. The CI log then holds everything, so no artifact upload is needed. The hub prints the operator token only to stderr. That token is for a throwaway database that is deleted when the run ends, so printing it is harmless. The hub never prints app tokens.

### 5. `make` and CI

```make
## e2e: the quickstart end to end, on real processes: the hub, the CLI and both examples (ADR-0018).
e2e: build-sdk
	pnpm exec tsc -b cli
	go build -o bin/koopla-hub ./hub/cmd/koopla-hub
	pnpm --filter @koopla-examples/shop build
	pnpm --filter @koopla/e2e e2e
```

- **`make check` becomes `lint all e2e`,** so it still runs everything CI enforces. `make` (`all`) stays the build and unit-test loop.
- **The hub is built without the dashboard.** The test uses only `/api/`, and the dashboard's routes answer `503` without a build (ADR-0001 §6).
- **A new CI job, `e2e`,** is shaped like the others: `actions/checkout`, `./.github/actions/setup`, `make e2e`, `timeout-minutes: 10`, with `NEXT_TELEMETRY_DISABLED: 1`. `ci` needs it, so it gates every PR. The repo is public, so its minutes are free. It should take about three minutes, most of it the install and `next build`.
- **`next build` then `next start` in the test, `next dev` in the quickstart.** A dev server compiles each route on its first request, which makes CI slow and timing-dependent. A build is deterministic, and it also proves the shop builds. The app's code is the same in both modes.

### 6. The quickstart: `examples/README.md`

Until P3's docs site, the quickstart lives in `examples/README.md`, in the Docs artboard's five steps, adapted to the repo. The Designer reviews its copy.

1. **Run the hub:** `bin/koopla-hub`, keep the operator token it prints, and sign in at `http://localhost:7400`.
2. **(Add the SDK):** already done in both apps. The README points at `src/koopla.ts` in each, and says `koopla.json` came from `pnpm koopla init`.
3. **Pair each app:** create a code under Settings › Pairing and tokens, then run `pnpm koopla pair` in `examples/invoicer` and in `examples/shop`. Each finds the hub on `localhost:7400` and asks for the code.
4. **Apply the rule:** in `examples/shop`, `export KOOPLA_OPERATOR_TOKEN=…` and `pnpm koopla rules apply ../rules`.
5. **Watch it run:** `pnpm dev` in each app, open `http://localhost:3000`, press Pay, follow the link to the event in the dashboard, and see the invoice at `http://localhost:3001/invoices`.

- **The five minutes start after `make install build`.** That is the one-off build every contributor runs. From P3 a reader gets the published binary and packages instead, which the Docs artboard's step 1 assumes.
- **The test follows the README.** Each step in §4 names the README step it stands for. A PR that changes one changes the other, and the Designer checks the README against the test's steps.

## Options considered

- **The test in Go, under `hub/`.** `go test ./...` would then need Node, pnpm and the built examples, and the Go side would no longer build and test on its own (ADR-0001 §5). Rejected.
- **The test inside `examples/`,** as `examples/e2e`. The `examples/*` glob would treat it as an example app. Examples are MIT and meant to be copied, and a test harness is neither. Rejected.
- **The test in `cli/test/`.** The CLI's tests would then depend on the hub binary and the examples, and dependencies would point outward. Rejected.
- **A hub flag or variable that sets the operator token** (`--operator-token-file`, or the hub reading `KOOPLA_OPERATOR_TOKEN`). That adds a way to plant the hub's master credential just for a test. Reading stderr follows ADR-0007 §3, and the dashboard's e2e already does it. Revisit with P3's Docker image, which needs a headless first start anyway, through an update to ADR-0007. Rejected for now.
- **`--listen 127.0.0.1:0`, with the address read from the hub's log.** The log isn't a contract, and a free port works. Rejected.
- **Pairing through the API instead of `koopla pair`.** That would leave out the CLI, which the quickstart uses. Rejected.
- **Pairing in the real example folders.** That overwrites a developer's `.env.local` and leaves the tree dirty. Rejected for the copy (§4).
- **Clicking Pay in a browser with Playwright.** The button is a plain form, so its request is the click. A browser in CI adds minutes and flakiness for nothing more. The Designer reviews the shop from screenshots. Rejected.
- **`next dev` in the test.** Rejected (§5).
- **A Server Action for Pay.** Rejected (§3).
- **The audit log read from SQLite.** That would tie the test to the hub's storage, which belongs to the hub. Rejected for the event record, and since BORG-411 the audit log's API (§4).
- **The shop on `@koopla/design` tokens.** Rejected (§2).

## Consequences

- Every PR runs the quickstart. A change to the hub, the SDK, the CLI or the spec that breaks two real apps talking fails CI, even when every unit test passes.
- The examples' `koopla.json` files can't drift from their code (step 0), so they are also `koopla init`'s check on a real Next.js app and a real Express app.
- `make check` takes about a minute longer, mostly `next build`.
- The test depends on the shop's first order id, the shop's `303` locations, `GET /invoices`, and the CLI's `--json` results. Each of those is named in its package's `AGENTS.md`, so a change to one updates the test in the same PR.
- `dashboard/e2e/run.ts` and `e2e/src/` both start a hub and read its token. If a third user appears, the harness moves into one place, through an update to this ADR.
- BORG-411 added the `rules.applied` check and step 8, `koopla audit verify`.
- P3's docs quickstart can take its files from `examples/` unchanged, because the names and the rule are the spec's (§1).

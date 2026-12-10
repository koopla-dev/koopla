# Good first issues for v0.1

Drafts of the first issues labelled `good first issue`. Each one is a real gap in the code at the launch commit, small enough for one PR in one package, with the test to extend. They are created on GitHub after the launch PR merges, with the labels in brackets, and this file is then deleted.

## 1. `koopla init`: find Express routes declared with `router.route(path)`

Labels: `good first issue`, `area: cli`, `app-integration`

The Express finder reads a route's path from the call's first argument (`cli/src/manifest/finders/express.ts:102`). In `router.route("/orders").get(handler)` that argument is the handler, so `koopla init` skips the route without saying so.

**Done when:** a `.route(path)` chain on an app or a router gives one action per verb, a `use(prefix, router)` prefix still applies, and the case is in the `express-orders` fixture app (`cli/test/fixtures/apps/express-orders/`) and `cli/test/manifest/finders.test.ts`, with the init snapshots updated. [ADR-0014 §2](../adr/0014-koopla-init-finders-schemas-and-re-runs.md) describes how finders and their fixtures fit together.

## 2. `koopla init`: find Next.js handlers exported by name, `export { handler as GET }`

Labels: `good first issue`, `area: cli`, `app-integration`

Both Next.js finders only look at statements that carry the `export` keyword (`cli/src/manifest/finders/next-routes.ts:73`, `next-server-actions.ts:69`). An export list such as `export { handler as GET, handler as POST }`, common in auth route handlers, isn't seen.

**Done when:** the finders also read export lists and resolve each name to its function, with a route in the `next-shop` fixture app and a case in `cli/test/manifest/finders.test.ts`.

## 3. SDK: name the option or the variable that held a bad URL

Labels: `good first issue`, `area: sdk`

When the hub's or the app's URL isn't an absolute `http:` or `https:` URL, the error always names `KOOPLA_HUB` or `KOOPLA_APP_URL` (`sdk-js/src/config.ts:91-108`), even when the value came from the `hub` or `url` option. `koopla({ hub: "localhost:7400" })` says `KOOPLA_HUB is "localhost:7400"`.

**Done when:** the message names whichever one supplied the value, and the URL cases in `sdk-js/test/config.test.ts` check the wording as well as `setting`.

## 4. `koopla-hub`: say which argument it didn't expect

Labels: `good first issue`, `area: hub`

An extra argument, such as `koopla-hub start`, prints the flag list and exits 2 without saying what was wrong (`hub/cmd/koopla-hub/main.go:99`). The test only checks that something went to stderr (`hub/cmd/koopla-hub/main_test.go:44`).

**Done when:** stderr starts with a line such as `koopla-hub: unexpected argument "start"`, then the usage, and `TestRunFlags` checks that line.

## 5. Spec: fixtures for the rule limits the schema already enforces

Labels: `good first issue`, `area: spec`

`spec/rule.schema.json` limits `on` and `call` to 128 characters and makes `retry` an object with an integer `attempts`, but `spec/fixtures/rules/invalid/` has no case for any of them.

**Done when:** `on-too-long`, `call-too-long`, `retry-not-an-object` and `retry-attempts-not-an-integer` cases are added in the existing format (`rule-too-long.json` is a template), each expecting `code: "schema"` at the right pointer. Every conformance suite (Go, TypeScript, CLI, SDK and hub) then runs them, so `make conformance` is the test.

## 6. Examples: how to run the MCP mailer

Labels: `good first issue`, `area: examples`, `documentation`

`examples/README.md` lists `mailer/` as not part of the quickstart, and no page a user reads says how to run it. The commands are only in `examples/mailer/AGENTS.md`.

**Done when:** `examples/README.md` has a short "Try the MCP mailer" section after the quickstart: build and start it over HTTP, pair it with `koopla pair --mcp`, and wire one of its tools with a rule shown inline. The rule doesn't go in `examples/rules/`, because the quickstart applies that whole folder, and the quickstart's e2e test doesn't change.

## 7. Docs: paging through events and the audit log in the hub's API

Labels: `good first issue`, `area: site`, `documentation`

`site/src/content/docs/hub-api.md` covers what every request has in common, but not paging. `GET /api/v1/events` and `GET /api/v1/audit` take `limit` and `before` and return a `next` cursor (`hub/internal/transport/httpapi/eventlog.go`, `audit.go`; `EventPage` and `AuditPage` in `spec/hub-api.schema.json`).

**Done when:** a "Pages" section shows a `curl` call with `limit`, then the next page with `before` set to `next`, and `pnpm --filter @koopla/site test` and `make site` pass.

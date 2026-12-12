# ADR-0005: Hub core, storage and the registry API

- **Status:** Accepted
- **Date:** 2026-12-06
- **Issue:** BORG-393

## Context

BORG-393 is the hub's first real code: it registers apps, keeps every manifest version they publish, tracks whether each app is online, and lets the dashboard and the CLI read all of that. [ADR-0001 §2](0001-monorepo-layout-and-toolchain.md#2-go-one-module-at-the-root) fixed the layers (`domain`, `core`, adapters, `cmd`) and their import rules. It left four questions to this ADR: the domain model and typed errors, the ports `core` declares, the storage driver and migrations, and the shape of the hub's HTTP API.

What we decide here becomes the pattern for the issues that follow:

- **BORG-394** (pairing and tokens) puts authentication in front of this API.
- **BORG-395** (calls) reads the current manifest of each app to route and check calls.
- **BORG-396** (rules) and **BORG-402** (`rules apply`) write rules next to manifests.
- **BORG-407 and BORG-408** (contract checks, auto-pause) compare a new manifest with the previous one and pause rules in the same step as the publish.
- **Postgres** comes later, behind the same port as SQLite.
- **The P3 release** cross-compiles one static binary for macOS, Linux and Windows.

This ADR does not decide authentication or scopes (BORG-394, decided in [ADR-0007](0007-hub-authentication-pairing-tokens-and-scopes.md)), how the hub sends JSON-RPC calls to apps (BORG-395, decided in [ADR-0009](0009-hub-calls-to-apps.md)), or the dashboard's live event stream ([ADR-0008](0008-dashboard-serving-live-updates-and-theming.md)).

## Decision

### 1. Packages

```text
hub/
├── cmd/koopla-hub/        flags, opens the store, wires core and the HTTP API, serves (§8)
└── internal/
    ├── domain/            AppID, Version, Manifest, App, presence, typed errors (§2, §6). Pure.
    ├── core/              Registry: the use cases (§3). Declares the Store port (§4).
    ├── store/sqlite/      implements core.Store on SQLite, with its migrations (§5)
    └── transport/httpapi/ the hub's HTTP API under /api/v1 (§7)
```

```mermaid
flowchart LR
  cmd["cmd/koopla-hub"] --> httpapi["transport/httpapi"] --> core
  cmd --> sqlite["store/sqlite"] --> core
  core --> domain --> validate["spec/validate"]
```

- `transport/httpapi` is new. ADR-0001 §2 named only `transport/jsonrpc`, which BORG-395 still creates for the calls the hub sends to apps ([ADR-0009](0009-hub-calls-to-apps.md)). The two transports never import each other.
- Domain types carry no JSON tags and no SQL. Each adapter maps them to its own wire or row types, so the API and the database can change without touching the model.
- depguard gets one new rule in the implementation PR: `modernc.org/sqlite` is allowed only in `hub/internal/store/sqlite`, the same way the JSON Schema validator is kept inside `spec/validate`.

### 2. Domain model

| Type             | Holds                                                                                                                                |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| `AppID`          | An app id, as a `string` type.                                                                                                       |
| `Version`        | A semantic version: `ParseVersion`, `String` (the exact text), and `Compare` (semver 2.0.0 precedence).                              |
| `Manifest`       | `App`, `Version`, `Transport`, the names of its actions and events, `Document` (canonical bytes) and `Digest`.                       |
| `Transport`      | `Kind` (`TransportHTTP`, `TransportWebSocket`, `TransportMCP`) and `URL`.                                                            |
| `ManifestRecord` | A `Manifest` plus `PublishedAt`. Never changes once stored.                                                                          |
| `App`            | `ID`, `Current` (the version it last published) and `LastSeen`. `(App).Online(now)` is true when `now - LastSeen < PresenceTimeout`. |

Two functions build a `Manifest`:

- **`ParseManifest(doc []byte) (Manifest, error)`** is for input from outside. It checks `doc` with `validate.Manifest` from `spec/validate`, the only manifest validation in the hub. Then it computes the canonical form and digest, and decodes. The hub never copies a spec pattern or schema into Go, so an app id from a URL is looked up as it is: it can only exist if a checked manifest created it.
- **`DecodeManifest(document []byte) (Manifest, error)`** is for documents the store already holds. They passed `ParseManifest` when they were published, so it only decodes them and hashes the bytes for `Digest`.

BORG-393 decodes only what it uses: the app, the version, the transport and the action and event names. Later issues add fields when their code reads them.

The rules:

- **A version never changes.** Publishing `invoicer@1.2.0` a second time with the same digest succeeds and changes nothing, because the SDK publishes on every connect. With a different digest it fails with `*VersionConflictError`. Contract checks and pinned rules (P2) rely on a version meaning one contract.
- **Version identity is the exact string**, build metadata included. `1.2.0+a` and `1.2.0+b` are two versions. Lists sort by semver precedence, highest first, and then by `PublishedAt`, newest first.
- **The current version is the last one published, not the highest.** If an app rolls back its deploy and publishes `1.1.0` again, `1.1.0` is current, because that is what it serves.
- **Canonical form.** The hub decodes the document with `UseNumber` and encodes it again with `encoding/json` and `SetEscapeHTML(false)`: object keys sorted, no whitespace, numbers exactly as written. `Digest` is `sha256:` followed by the hex SHA-256 of the canonical bytes. Two publishes that differ only in key order or whitespace are the same version. Unknown top-level fields stay in the document (README §2 says to ignore them, not to drop them).
- **Presence.** `PresenceTimeout` is 90 seconds. Every publish and every heartbeat (§7) sets `LastSeen`. SDKs send a heartbeat every 30 seconds, so an app is offline after three missed ones. From BORG-395, an answered call also counts ([ADR-0009 §2](0009-hub-calls-to-apps.md#2-the-call-use-case)). Online or offline is worked out when it is read, never stored, so nothing has to run in the background to mark apps offline. From BORG-397, `App` also keeps `UnreachedAt`, the last call that didn't reach the app, which the dispatcher uses instead of presence ([ADR-0013 §5](0013-delivery-retries-idempotency-and-the-offline-queue.md#5-offline-detecting-it-holding-calls-and-the-reconnect)).
- **Time** comes from a `func() time.Time` that `cmd` passes in, in UTC and truncated to milliseconds, so stored and read values compare equal in tests.

> [ADR-0031](0031-websocket-transport-sessions-offline-hold-and-sdk.md) §4 adds `App.Kind`, the current manifest's transport kind, and `App.ConnectedAt`, set while a `websocket` app has a session open. A `websocket` app is online exactly while it has one.

### 3. Core: the registry

```go
package core

func NewRegistry(store Store, now func() time.Time) *Registry // gains a *Feed in ADR-0008 §3

func (r *Registry) Publish(ctx context.Context, doc []byte) (Published, error)
func (r *Registry) Heartbeat(ctx context.Context, app domain.AppID) error
func (r *Registry) Apps(ctx context.Context) ([]AppStatus, error)
func (r *Registry) App(ctx context.Context, app domain.AppID) (AppStatus, error)
func (r *Registry) Manifests(ctx context.Context, app domain.AppID) ([]domain.ManifestRecord, error)
func (r *Registry) Manifest(ctx context.Context, app domain.AppID, version string) (domain.ManifestRecord, error)

type Published struct {
	Record  domain.ManifestRecord
	Created bool // false when the same version and digest were already stored
}

type AppStatus struct {
	App     domain.App
	Current domain.ManifestRecord
	Online  bool
}
```

`Publish` runs `domain.ParseManifest` before it opens a transaction, so validating and compiling schemas never holds the write lock. In one `Update` it then:

1. looks up the version
2. returns the stored record, or a `*VersionConflictError`, or adds the new record
3. sets the app's `Current` and `LastSeen`

BORG-408 adds its contract check and its rule pauses to the same transaction.

`Manifest` and `Manifests` look up the app first in the same `View`, so an unknown app gives "app not found" and an unknown version of a known app gives "manifest not found". `Manifest` looks up `version` as an exact string and does not parse it.

### 4. The store port

`core` declares the port. Adapters implement it.

```go
package core

// Store keeps the hub's state.
type Store interface {
	// View runs fn in a read-only transaction that sees one consistent snapshot.
	View(ctx context.Context, fn func(ReadTx) error) error
	// Update runs fn in a read-write transaction. Its writes commit together
	// if fn returns nil, and are rolled back otherwise.
	Update(ctx context.Context, fn func(Tx) error) error
	Close() error
}

type ReadTx interface {
	App(ctx context.Context, id domain.AppID) (domain.App, error)
	Apps(ctx context.Context) ([]domain.App, error) // ordered by id
	Manifest(ctx context.Context, id domain.AppID, version string) (domain.ManifestRecord, error)
	Manifests(ctx context.Context, id domain.AppID) ([]domain.ManifestRecord, error) // any order; core sorts
}

type Tx interface {
	ReadTx
	PutApp(ctx context.Context, app domain.App) error                 // insert or replace
	AddManifest(ctx context.Context, m domain.ManifestRecord) error   // a new (app, version)
}
```

The contract every adapter keeps:

- **Update transactions are serialisable:** the result is as if they ran one at a time. An adapter may retry `fn` after a serialisation failure, so `fn` reads and writes only through `tx`. It sends nothing, calls nothing and publishes nothing. Side effects happen after `Update` returns.
- A lookup that finds nothing returns a `*domain.NotFoundError` (§6). Any other failure is the adapter's own error, wrapped with context. Callers treat it as internal.
- `fn` must not keep `tx` after it returns.
- The port grows with the issues that need it, such as rules in BORG-396 ([ADR-0010 §8](0010-events-and-rules.md#8-storage)). It adds methods to `ReadTx` and `Tx`, not new stores, so a use case can change apps, manifests and rules in one transaction.

One unit-of-work port, and not one atomic method per use case, keeps the business rules in `core`: idempotent republish, version conflicts and, later, pausing rules on a breaking change. The adapters stay plain reads and writes. That is also what makes a second adapter cheap.

### 5. SQLite adapter and migrations

**Driver:** `modernc.org/sqlite` (BSD-3-Clause, pure Go, currently v1.64.0) through `database/sql`, with SQL written by hand in the adapter. No cgo means `go build` cross-compiles the release binary for every platform with no C toolchain.

**Connections.** `sqlite.Open(ctx, path)` opens two pools on one file:

- **writer:** one connection; transactions start with `BEGIN IMMEDIATE` (`_txlock=immediate`), so a transaction that reads and then writes never fails part-way with `SQLITE_BUSY`
- **readers:** a pool with `query_only`, used by `View`

Both set `journal_mode=WAL`, `foreign_keys=ON` and `busy_timeout=5000`. WAL lets readers see a snapshot while the writer works. `:memory:` gives each connection its own database, so tests use a file in `t.TempDir()`.

**Schema** (`migrations/0001_registry.sql`):

```sql
CREATE TABLE manifests (
  app          TEXT    NOT NULL,
  version      TEXT    NOT NULL,  -- the exact version string
  digest       TEXT    NOT NULL,  -- sha256:<hex> of document
  document     TEXT    NOT NULL,  -- the canonical manifest (§2)
  published_at INTEGER NOT NULL,  -- Unix milliseconds, UTC
  PRIMARY KEY (app, version)
) STRICT;

CREATE TABLE apps (
  app             TEXT    PRIMARY KEY,
  current_version TEXT    NOT NULL,
  last_seen_at    INTEGER NOT NULL,  -- Unix milliseconds, UTC
  FOREIGN KEY (app, current_version) REFERENCES manifests (app, version)
) STRICT;
```

**Migrations:**

- They are files named `migrations/NNNN_snake_name.sql`, numbered from `0001` with no gaps, embedded with `go:embed`, and applied by about 40 lines of code in the adapter. A test checks the numbering.
- `PRAGMA user_version` holds the number of the last migration applied. `Open` applies each pending file in its own write transaction, which also sets `user_version`, so a migration that fails leaves the database as it was.
- Migrations only go forward. There are no down migrations, and a merged migration file is never edited: a fix is a new migration.
- If `user_version` is higher than the newest migration the binary knows, `Open` fails with `*sqlite.SchemaTooNewError`, so an older binary never writes to a newer database. `cmd` prints the error and exits with code 1.
- Migrations run before the server listens.

**Postgres, later.** It becomes a second adapter, `store/postgres`, with its own SQL and migrations. Three things make it a drop-in:

- **Tests:** the SQLite adapter's tests are black-box. They live in package `sqlite_test` and use only `Open` and the port. When Postgres arrives, they move unchanged into a shared `store/storetest` suite that both adapters run. We don't build that suite now, because one adapter doesn't need it.
- **Columns:** `document` stays `TEXT`, not `JSONB`, because `JSONB` rewrites the document and the digest would stop matching. Timestamps become `BIGINT`.
- **Transactions:** Postgres meets §4's serialisable contract with `SERIALIZABLE` isolation, and `Update` retries on SQLSTATE `40001`.

### 6. Errors

Callers branch on these with `errors.As` or `errors.Is`. Messages are for people only.

| Go error (package `domain` unless named)                                                                  | From                                      | HTTP          | API `code`                                         |
| --------------------------------------------------------------------------------------------------------- | ----------------------------------------- | ------------- | -------------------------------------------------- |
| `*InvalidManifestError{Problems []validate.Problem}`, whose `Unwrap` returns the `*validate.InvalidError` | `Publish`                                 | 422           | `manifest_invalid`                                 |
| `ErrNotJSON`, which wraps `validate.ErrNotJSON`                                                           | `Publish`                                 | 400           | `not_json`                                         |
| `*VersionConflictError{App, Version}`                                                                     | `Publish`                                 | 409           | `version_conflict`                                 |
| `*NotFoundError{App, Version}`, with `Version` empty when the app itself is missing                       | stores; `App`, `Manifest(s)`, `Heartbeat` | 404           | `app_not_found` or `manifest_not_found`            |
| transport only: body over 1 MiB, wrong `Content-Type`, unknown route                                      | `httpapi`                                 | 413, 415, 404 | `too_large`, `unsupported_media_type`, `not_found` |
| `*sqlite.SchemaTooNewError`                                                                               | `sqlite.Open`                             | n/a           | n/a (the hub doesn't start)                        |
| anything else                                                                                             | any                                       | 500           | `internal`                                         |

- `*InvalidManifestError` unwraps to the checker's error, so the conformance runner sees the problems (ADR-0004 §4).
- A 500 response says only that something went wrong. The details go to the log (`log/slog`), never to the client.
- An unsupported `koopla` version needs no special case. The checker reports a `schema` problem at `/koopla` whose message names the accepted value (`value must be '0.1'`). That meets README §2: the hub says which versions it supports.
- Every API `code`, with its status and a summary, is listed in `spec/problem-codes.json`, and a hub test fails on a code the hub can send that isn't there ([ADR-0028 §6](0028-docs-spec-and-changelog-pages.md#6-the-cli-reference-and-the-error-pages)). Each code's docs page is the problem's `type` URL.
- BORG-394 adds `unauthenticated` (401) and `forbidden` (403). It also adds the check that a token may publish only its own app's manifest. That check belongs in `core`, because it is a rule about apps. The transport only authenticates. [ADR-0007 §6 and §8](0007-hub-authentication-pairing-tokens-and-scopes.md#6-layering-transport-authenticates-core-authorises) decide them, and give every `Registry` method a `who domain.Principal` argument.

### 7. The HTTP API

The hub's own API is resource-oriented JSON over HTTP under `/api/v1`. The SDK, the CLI and the dashboard all use it. JSON-RPC 2.0 stays what spec §7 defines it for: the calls the hub sends to apps.

| Method and path                              | Does                                         | Success                                                                   |
| -------------------------------------------- | -------------------------------------------- | ------------------------------------------------------------------------- |
| `POST /api/v1/manifests`                     | Publish a manifest; the body is the manifest | 201 with `Location`, or 200 for an identical republish; `ManifestSummary` |
| `POST /api/v1/apps/{app}/heartbeat`          | Mark the app as seen                         | 204                                                                       |
| `GET /api/v1/apps`                           | List apps                                    | 200 `{ "apps": [App] }`, ordered by id                                    |
| `GET /api/v1/apps/{app}`                     | Get an app                                   | 200 `App`                                                                 |
| `GET /api/v1/apps/{app}/manifests`           | List an app's versions                       | 200 `{ "manifests": [ManifestSummary] }`, highest version first           |
| `GET /api/v1/apps/{app}/manifests/{version}` | Get one version                              | 200 `ManifestSummary` plus `"manifest"`: the canonical document           |

```json
{
  "app": "invoicer",
  "transport": {
    "kind": "http",
    "url": "https://invoicer.acme.internal/koopla"
  },
  "presence": { "status": "online", "lastSeenAt": "2026-12-06T15:20:15.091Z" },
  "current": {
    "app": "invoicer",
    "version": "1.2.0",
    "digest": "sha256:3b4c…",
    "publishedAt": "2026-12-06T15:20:15.091Z",
    "actions": 2,
    "events": 1
  }
}
```

That is an `App`; its `current` is a `ManifestSummary`. `transport` comes from the current manifest, and `presence.status` is `online` or `offline`.

**Errors** are [RFC 9457](https://www.rfc-editor.org/rfc/rfc9457) problem details, `Content-Type: application/problem+json`, with two extension members: `code` from §6, and for `manifest_invalid`, the checker's `problems` exactly as the fixtures write them.

```json
{
  "type": "https://koopla.dev/docs/errors/manifest-invalid",
  "title": "The manifest is invalid",
  "status": 422,
  "detail": "The manifest breaks 1 rule of the Koopla spec.",
  "code": "manifest_invalid",
  "problems": [
    {
      "code": "schema",
      "at": "/actions/void_invoice/timeout",
      "message": "additional properties 'timeout' not allowed"
    }
  ]
}
```

- `type` is `https://koopla.dev/docs/errors/` followed by the `code` with hyphens, the same docs links the CLI prints ("CLI help and errors" artboard). The pages arrive with the docs site in P3. Until then the URLs are names only, like the schema `$id`s.
- `title` says what happened and `detail` says why. Together with the docs link, that gives the CLI's error kit (BORG-399) its three parts. A `version_conflict` also carries `app` and `version`, and its `detail` says to publish the change under a new version. `app_not_found` carries `app`, and `manifest_not_found` carries `app` and `version`.
- Clients branch on `code` and ignore members they don't know.

**Conventions for every endpoint, now and later:**

- Members are camelCase, as in the manifest (`timeoutMs`).
- Times are RFC 3339 in UTC with milliseconds (`2026-12-06T15:20:15.091Z`).
- Lists come wrapped in an object (`{ "apps": [...] }`), so paging can be added later without breaking clients. P1 doesn't page: the designs show at most 60 apps.
- Adding a member is not a breaking change. Removing or changing one needs `/api/v2`.
- Writes require `Content-Type: application/json` (415 otherwise). That forces a CORS preflight, which the hub never answers, so a web page on another site can't post to a hub on localhost. The dashboard is served from the same origin and needs no CORS.
- Request bodies are limited to 1 MiB (413).
- Routing uses the method and path patterns of `net/http.ServeMux`, with no router library. A catch-all on `/api/` answers unknown routes with the `not_found` problem.

**Where the contract lives.** Spec 0.1 doesn't cover the hub's API, and in BORG-393 only Go reads it. ADR-0004 §3 waited for a second language before putting rules and event messages into `spec/`, and the API follows the same rule. In the first PR where TypeScript reads these bodies, which turned out to be the dashboard shell (BORG-403, [ADR-0008 §5](0008-dashboard-serving-live-updates-and-theming.md#5-the-contract-lives-in-spec)):

- the bodies become a JSON Schema in `spec/`, and the TypeScript types are generated from it as ADR-0003 §4 describes
- `httpapi`'s tests start checking every response against that schema through `spec/validate`

Until then, this section is the contract, and golden tests in `httpapi` hold the hub to it.

### 8. Wiring

`cmd/koopla-hub` takes:

- `--listen`, default `127.0.0.1:7400`. The port matches the CLI and docs designs. The default stays on loopback now that [ADR-0007](0007-hub-authentication-pairing-tokens-and-scopes.md) adds tokens, because the hub doesn't terminate TLS.
- `--db`, default `koopla-hub.db` in the working directory
- `--version`, as today

Starting the hub then works like this:

1. It opens the store, which runs the migrations.
2. It builds `core.NewRegistry(store, clock)` and mounts `httpapi` under `/api/`. The dashboard is mounted at `/` in BORG-403.
3. It serves until `SIGINT` or `SIGTERM`, then shuts the server down within 10 seconds and closes the store.

### 9. Tests

The tests are written before the code they cover:

| Package             | Tests                                                                                                                                                                                        |
| ------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `domain`            | `Version.Compare` against the semver 2.0.0 precedence examples; canonical form and digest (key order, whitespace, unknown fields kept); `Online` at the 90-second boundary                   |
| `store/sqlite`      | Black-box against the port: round trips, `NotFoundError`, a rolled-back `Update` writes nothing, migrations from empty and from every earlier version, `SchemaTooNewError`                   |
| `core`              | Package `core_test`, on the SQLite adapter in `t.TempDir()` with a fake clock: identical republish, version conflict, current follows the last publish, presence, both not-found cases       |
| `transport/httpapi` | Golden tests of each endpoint's status, headers and body, including every error in §6, on the SQLite adapter in `t.TempDir()`. The `transport` depguard rule skips `_test.go` files for this |
| `conformance`       | See below                                                                                                                                                                                    |

The manifest subject in `hub/internal/conformance` switches from the checker to the hub (ADR-0004 §5), and the `TODO(BORG-393)` stand-in goes:

- For each fixture, the subject opens a fresh store in `t.TempDir()` and `POST`s the document to the `httpapi` handler through `httptest`.
- On a 201, it `GET`s the same version and requires the fixture back, compared as JSON values. Any other outcome, such as a 400 or a failed read, returns an error that is not an `*InvalidError`, and the runner fails the case.
- On a 422, it decodes `problems` into a `*validate.InvalidError` and returns it, so the runner compares `code` and `at` exactly as the API sends them to clients.

That covers every invalid manifest fixture through the real request path, which is BORG-393's first "done when". Its second, that two versions of one app can both be fetched, is a `core` test and an `httpapi` test.

## Options considered

- **One atomic store method per use case,** such as `PublishManifest(record) (created bool, err)`. It is simpler for BORG-393 alone. But the conflict rule would be written in SQL in each adapter, and BORG-408 would need a new combined method to publish and pause rules in one transaction. Rejected for the unit-of-work port (§4).
- **An in-memory fake store for `core` tests.** It is a second implementation to keep in step with SQLite, and it would hide SQLite's behaviour. SQLite on a temp file is fast enough. Rejected.
- **A shared `store/storetest` suite now.** With one adapter it is speculative. Deferred until Postgres; the black-box tests make the move mechanical.
- **JSON-RPC for the hub's own API.** It would match the call protocol. But we would lose HTTP status codes, plain `fetch` and `curl`, and cacheable `GET`s, and the dashboard and CLI would need a JSON-RPC client. Desktop apps (P4) can make HTTP requests to the hub they already open a WebSocket to. Rejected.
- **A plain error object instead of RFC 9457.** It is a few members shorter, but it is not a standard, and the docs link would be one more field we invent. Rejected.
- **`mattn/go-sqlite3`.** It is faster, but it needs cgo, which complicates cross-compiling and the release pipeline. Rejected. **`ncruces/go-sqlite3`** (WebAssembly, no cgo) is credible, but younger. Kept as the fallback if `modernc` causes trouble.
- **goose, golang-migrate or Atlas for migrations.** A forward-only runner over `user_version` is about 40 lines and needs no dependency. Rejected for now; worth revisiting if Postgres needs the same runner and it grows.
- **sqlc or an ORM.** There are about a dozen queries, and sqlc needs a query file per dialect anyway. Rejected; hand-written SQL in the adapter.
- **Storing the bytes exactly as received.** Then a client that reorders keys on every connect would hit false version conflicts. Rejected for the canonical form.
- **RFC 8785 (JCS) canonicalisation.** Only the hub computes digests, so a Go-specific canonical form is enough, and JCS needs careful number formatting. Rejected while nothing outside the hub has to reproduce the digest.
- **One version per precedence, ignoring build metadata.** That matches semver precedence, but republishing with a new `+build` tag would always conflict, because the digest covers the version string. Rejected.
- **The hub probing HTTP apps for presence.** Spec 0.1 defines no health message, and probing needs a scheduler and outbound requests in P1. Rejected for heartbeats.
- **Storing online and offline.** It needs a background job to flip apps offline. Rejected; presence is worked out when it is read.

## Consequences

- The hub has one pattern for every later use case: domain rules as pure functions, a `core` use case around one `View` or `Update`, a thin adapter on each side.
- An app's versions are immutable. An app that changes its manifest without bumping the version gets a 409 that says what to do. That keeps P2's contract checks sound.
- The hub builds with `CGO_ENABLED=0`. `modernc.org/sqlite` is slower than cgo SQLite, which doesn't matter at the scale the designs show.
- A hub database written by a newer binary can't be opened by an older one. Downgrading means restoring a copy from before the upgrade. Taking that copy automatically before migrating is left to the P3 release work.
- Until BORG-394, anything that can reach the hub's address can publish a manifest. The loopback default limits that to the local machine. [ADR-0007](0007-hub-authentication-pairing-tokens-and-scopes.md) puts a credential in front of every endpoint.
- The API's bodies are pinned by Go golden tests, not yet by a schema in `spec/`. The first TypeScript client moves them there (§7).
- Spec 0.1 manifests have no display name, so the dashboard shows the app id. A display name would be a spec change.
- [ADR-0001](0001-monorepo-layout-and-toolchain.md) §2 now lists `transport/httpapi`, and its "Next ADRs" points here for hub core and storage.

# ADR-0030: MCP server credentials: bearer tokens, sealed storage, the serving token and revocation

- **Status:** Accepted
- **Date:** 2026-12-12
- **Issue:** BORG-486

## Context

[ADR-0025](0025-mcp-servers-as-apps-lifecycles-tools-versions-and-pairing.md) connects MCP servers that need no authorization. A server that answers `401` or `403` fails pairing with `502` `mcp_unreachable`, and its detail says it needs authorization (§7). A call that gets `401` is `unreachable` (§6). Many hosted MCP servers need authorization, so they can't join a hub.

BORG-486's scope:

- let the hub authorize to an HTTP MCP server, with MCP's OAuth 2.1 flow, a static bearer token, or both
- store the credential the hub sends, decide how it is protected and rotated
- let `koopla pair --mcp` and the dashboard supply it
- keep credentials out of manifests, URLs, logs and the audit log

It is done when a rule calls a tool on an MCP server that needs authorization, end to end, and when revoking the app's token stops the calls and deletes the stored credential with it.

**What is already fixed elsewhere:**

- **[ADR-0007 §2](0007-hub-authentication-pairing-tokens-and-scopes.md#2-formats-and-storage):** the hub stores secrets as hashes only, and a secret appears only in the response that creates it, the `Authorization` header, the session cookie and the pairing body. **§7:** a revoke is one `Update`, and the next request sees it.
- **[ADR-0009 §8](0009-hub-calls-to-apps.md#8-signed-calls-borg-444):** the call key is the one secret the hub stores as it is, because it signs with it. A copy of the database can sign calls to the hub's own apps.
- **[ADR-0025 §2, §7](0025-mcp-servers-as-apps-lifecycles-tools-versions-and-pairing.md#7-pairing-an-mcp-server):** a paired server may be called while it has an active `actions:serve` token. Nothing presents that token: the hub draws it, hashes it and drops the secret. stdio servers come from the operator's MCP config, whose entries already carry `env`.
- **[ADR-0013](0013-delivery-retries-idempotency-and-the-offline-queue.md):** an `unreachable` call is held until the hub hears from the app again, and a successful tool list is hearing from it (ADR-0025 §4).

**MCP's authorization.** Over streamable HTTP a client sends `Authorization: Bearer <token>` (RFC 6750) on every request. The spec gets that token through OAuth 2.1: discovery from the `401`'s `WWW-Authenticate` (RFC 9728), client registration, the authorization code flow with PKCE in a browser, resource indicators (RFC 8707) and refresh tokens. Many hosted servers also take a personal or API token as the bearer. A stdio server takes its credentials from its environment.

**A server credential isn't like the call key.** A leaked call key signs calls to the hub's own apps, so a stolen database costs nothing more than the hub. A server credential is someone else's secret, such as a GitHub token, so a stolen database would also open a system the hub doesn't own.

**No artboard** covers any of this. Settings lists the MCP server's token as `mailer (MCP)` with `actions:serve` (BORG-438, ADR-0025 §10).

This ADR decides:

- what the hub presents, and what it leaves to BORG-507
- how the credential is sealed, and with which key
- what owns it, and when it is sent
- revocation, re-pairing and rotation
- the API, the CLI and the dashboard surface
- how it stays out of manifests, URLs, logs and the audit log

## Decision

### 1. Scope: a bearer token now, OAuth 2.1 in BORG-507

**The hub presents a static bearer token,** which the operator or the pairing supplies. It goes in `Authorization: Bearer <token>` on every HTTP request the hub sends to that server: `tools/list`, `tools/call`, the listen or GET stream, and the session's `DELETE`.

**OAuth 2.1 is BORG-507, a `[Later]` issue of its own.** It is a second capability, not a bigger bearer token:

- **A new public route** for the redirect, which is an update to ADR-0007 §6, and an address the operator's browser can reach the hub at. The hub listens on loopback by default.
- **Client registration.** A Client ID Metadata Document has to be served at an HTTPS URL the authorization server can fetch, which a loopback hub doesn't have. Dynamic registration needs its own storage.
- **A refresher** that runs without anyone present, and a "needs consent again" state when a refresh fails.

Each is a decision with its own surface. This ADR leaves the seams BORG-507 needs: a credential `kind`, `Endpoint.Bearer` (the access token is sent the same way), sealing, the binding to a token and an origin, and the Settings row.

> [ADR-0034](0034-mcp-oauth-discovery-registration-callback-and-refresh.md) decides BORG-507. A hub that listens on loopback only needs no setup for OAuth, because only the operator's browser has to reach the callback. A hub behind a reverse proxy sets `--public-url`.

**Not changed:**

- **stdio servers** keep taking credentials from the MCP config's `env`, as MCP's spec says.
- **Other header schemes,** such as `X-API-Key`. No user has asked for one. A new `kind` adds it without breaking anything.

### 2. What changes, by package

```text
spec/
├── README.md               §7 "MCP servers": the hub may present a bearer token; §8: the route and problems (§7)
├── hub-api.schema.json     BearerToken, McpPairingRequest.mcp.bearer, ServerCredentialRequest, Token.serverCredential,
│                           Problem.reason, AuditAction token.credential_set (§7)
└── problem-codes.json      server_credential_invalid (422), not_serving_token (409)

hub/internal/
├── domain/                 Secret, SealingKey, SealedCredential (Seal, Open), ServingToken, Endpoint,
│                           MCPAuthorizationRefused, the audit entry (§3 to §6)
├── core/                   Calls and MCP read and open the serving token's credential; MCP.Pair seals it and
│                           supersedes; MCP.SetCredential; Access.RevokeToken deletes it (§4, §5, §7)
├── store/sqlite/           migrations/0017_server_credentials.sql and the port's methods (§4)
└── transport/
    ├── mcp/                the bearer on every request; one connection per url and bearer; the two 401 reasons (§6)
    ├── jsonrpc/            Send takes a domain.Endpoint and ignores its Bearer (§6)
    └── httpapi/            the pairing form's bearer, the PUT route, Token.serverCredential, Problem.reason (§7)
hub/cmd/koopla-hub/         --sealing-key-file, made on the first start (§3)

cli/                        pair --mcp: the secret prompt, --bearer-stdin, E-MCP-AUTHORIZATION (§8)
dashboard/                  Settings › Pairing and tokens: the credential on MCP token rows, Set and Replace (§9)
design/specs/               cli-pair.md §9 additions, dashboard-settings-server-credential.md (the Designer, §12)
examples/mailer/            MAILER_BEARER: /mcp answers 401 without it (§11)
e2e/                        test/mcp-auth.test.ts: the "done when" (§11)
```

No new dependency: sealing uses the standard library's `crypto/aes` and `crypto/cipher`.

### 3. Sealing: the hub's sealing key

**Server credentials are sealed with AES-256-GCM under a key the hub keeps outside its database.** A copy of the database alone (`sqlite3 .backup`, Litestream, a file attached to a bug report) gives away no server credential. Someone who can read the hub's host has both files and the process's memory, and that is outside this design, as it is for the call key.

**The key file:**

- **`--sealing-key-file <path>`,** default the database path plus `.key` (`koopla-hub.db.key`), so the published image keeps it beside the database on the same volume. An operator who wants it elsewhere points the flag at it, such as a Docker secret.
- **Its text** is `kpl_seal_` followed by 64 lowercase hex characters (32 bytes from `crypto/rand`) and a newline. The prefix lets secret scanners match it, as ADR-0007 §2's prefixes do.
- **`cmd` reads it when the hub serves.** When the file is missing, `cmd` creates it with `O_EXCL` and mode `0600`, before listening, and logs its path once at `Info`. A malformed file stops the hub with exit 2 and the path. On Unix, a file that group or others can read logs a `Warn` at start. `--reset-operator-token` neither reads nor makes it.
- **`cmd` passes it to `core`** as a `domain.SealingKey`. No adapter sees it.

**The seal** is pure, in `domain`:

```go
// SealCredential seals secret for token, as kind, for the server at origin.
// nonce must be fresh random bytes; core draws them before its Update. at
// is when it was set, which Settings shows (setAt).
func SealCredential(key SealingKey, nonce [12]byte, label CredentialLabel, secret Secret, at time.Time) SealedCredential

// Open returns the secret, or ErrCredentialUnreadable when key isn't the one
// it was sealed with, or the sealed bytes or their label were changed.
func (c SealedCredential) Open(key SealingKey) (Secret, error)
```

- **The additional data** is `koopla server credential v1`, the token id, the kind and the origin, separated by NUL bytes. A sealed value copied to another token's row, or moved to another origin by editing the database, doesn't open.
- **`sealed`** is the 12-byte nonce followed by the ciphertext and its tag. Random nonces are safe far past the number of credentials a hub seals under one key.
- **`key_id`** is the first 16 hex characters of the key's SHA-256. Each credential stores it, so the hub can tell "sealed with another key" without trying to open it, and a later rotation of the sealing key can re-seal by id.

**At start,** after the migrations, `core` returns the apps whose credentials carry another `key_id`, and `cmd` logs one `Warn` naming them and the key file. Nothing is deleted, so starting again with the right file brings them back. Until then the hub sends those servers no credential (§4), and Settings shows each one as unreadable (§9).

**Backups.** The docs say to back the key file up separately. A database restored without it loses only its MCP server credentials, which have to be given again. Nothing else depends on the key.

**Rotating the sealing key** is not in this issue. `key_id` makes it an addition: a flag that re-seals every credential under a new key.

### 4. The server credential belongs to the serving token

**`migrations/0017_server_credentials.sql`:**

```sql
CREATE TABLE server_credentials (
  token  TEXT    PRIMARY KEY REFERENCES tokens (id),
  kind   TEXT    NOT NULL CHECK (kind IN ('bearer')),
  origin TEXT    NOT NULL,   -- scheme://host[:port] of the url it was given for
  key_id TEXT    NOT NULL,   -- first 16 hex characters of the SHA-256 of the sealing key
  sealed BLOB    NOT NULL,   -- 12-byte nonce, then the AES-256-GCM ciphertext and tag
  set_at INTEGER NOT NULL    -- Unix milliseconds, UTC, as in 0001
) STRICT;
```

> [ADR-0034 §8](0034-mcp-oauth-discovery-registration-callback-and-refresh.md#8-the-sealed-grant-and-the-schema): `kind` gains `oauth`, and the table gains the grant's issuer, expiry, refresh schedule and refresh failure.

**The store port:**

```go
// ReadTx
ServerCredential(ctx context.Context, token domain.TokenID) (domain.SealedCredential, error) // *domain.CredentialNotFoundError when none
ServerCredentials(ctx context.Context) ([]domain.SealedCredential, error)                    // every one, any order

// Tx
PutServerCredential(ctx context.Context, c domain.SealedCredential) error // insert or replace
DeleteServerCredential(ctx context.Context, token domain.TokenID) error    // nothing to delete is not an error
```

**The serving token** is the app's newest active app token with `actions:serve`:

```go
// ServingToken returns the token the hub calls an MCP server under: the
// newest of tokens that Serves at now. It is pure.
func ServingToken(tokens []Token, now time.Time) (Token, bool)
```

Calls, syncs and "Last used" all go by it. `CanReceiveCalls` doesn't change: it is true exactly when `ServingToken` finds one, or for a stdio app. `useServeTokens` marks only the serving token as used, not every serving token as before.

**The hub presents a credential only when all of these hold.** Otherwise it sends no `Authorization` header:

1. the app's current manifest is `mcp` with a `url`
2. its serving token has a credential
3. the credential's origin is the url's origin
4. it opens with the key

So a credential never reaches a server it wasn't given for, even when an operator's hand-published manifest moves the url (ADR-0025 §5). A credential that can't be used becomes "the server needs authorization", which is the state Settings shows and the operator fixes (§9).

**Why the token, not the app.** The token is already the hub's grant to call the server (ADR-0025 §7), and the credential is what makes the grant usable. They live and die together, so one revoke ends both in one `Update`. Settings already lists the token, so the credential has a row to sit on.

### 5. Revocation, re-pairing and rotation

**A revoke deletes the credential.** `Access.RevokeToken` deletes the token's server credential in the same `Update` that sets `revoked_at`. `token.revoked`'s detail gains `serverCredential: "bearer"` when it deleted one. The next call is refused `not_serving`, and the next sync lists nothing (ADR-0025 §8), as for any revoked MCP token. That is the second "done when".

**Re-pairing an MCP server supersedes the app's old tokens.** In the pairing's `Update`, the app's other active app tokens are revoked with their credentials, each with a `token.revoked` entry by the pairing's actor, written before `app.paired`. CI tokens stay.

- Nothing presents an MCP app's token, so no running process loses its token. An app id that a running app used before now names the MCP server, so that app's tokens go too, as they should.
- Before this, each re-pairing left one more token in Settings, each showing "Last used". Re-pairing with a new bearer would also have kept the old bearer, sealed, under the old token.

**Rotation has two paths.** Each replaces the credential in one `Update` and keeps no old copy:

- **Replace, in the dashboard:** the operator gives the serving token a new bearer (§7, §9). No pairing code is needed.
- **Re-pair, from the CLI:** a new code pairs again with the new bearer (§8), and the old token goes with its credential.

**A new credential is checked before it is stored.** The hub lists the server's tools with it, and a list that fails stores nothing.

### 6. Presenting it: `Endpoint`, the adapter and egress

**The ports take an endpoint, not a bare transport or url:**

```go
// Endpoint is where the hub sends a request: the app's transport from its
// current manifest, and the bearer token it presents there, "" for none.
type Endpoint struct {
	Transport Transport
	Bearer    Secret
}

// core.Caller
Send(ctx context.Context, to domain.Endpoint, req domain.CallRequest) (domain.Answer, error)

// core.MCPServers: a stdio server is to.Transport.Stdio()
ListTools(ctx context.Context, app domain.AppID, to domain.Endpoint) ([]domain.MCPTool, error)
```

- **`core` fills in `Bearer`** only for an `mcp` app with a `url`, under §4's rules. `transport/jsonrpc` ignores it.
- **`core` reads the credential in the `View` that reads the tokens** (`Calls.target`, `MCP.target`), so a revoke and its deleted credential are seen together, and opens it after the `View`. Opening a short value takes microseconds, so it is done per call, with no cache.

**`transport/mcp`:**

- **One connection per url and bearer.** A paired app's connection keeps its url and, in memory only, the SHA-256 of its bearer. It connects again when either changes, so a Replace takes effect at the next request.
- **Its HTTP client** wraps `egressTransport` in one that sets `Authorization: Bearer <token>` on every request to that server. stdio never gets one.
- **Egress doesn't change:** no redirects, so the header never follows one to another origin; `https://` anywhere; `http://` on loopback unless `--allow-http-apps`.

**`401` and `403`:**

| Request      | The hub sent a bearer | Result                                                                                 |
| ------------ | --------------------- | -------------------------------------------------------------------------------------- |
| `tools/list` | no                    | `*domain.MCPUnreachableError`, reason `authorization` (as now), with the status        |
| `tools/list` | yes                   | `*domain.MCPUnreachableError`, new reason `authorization_refused`, with the status     |
| `tools/call` | either                | `unreachable` with the status, as ADR-0025 §6. ADR-0013's offline hold keeps the calls |

- **A fixed credential releases the held calls.** A Set or Replace lists the tools, which is hearing from the app, so the held calls go out without a replay: at once, or when their backoff ends if that is later (ADR-0013 §5), which is 30 seconds after a first attempt by default.
- **`mcp_unreachable` gains a `reason` member,** one of the reasons, so the CLI and the dashboard branch on it rather than on `detail`.

### 7. The API

| Route                                       | Who      | Body → answer                                         | Fails with                                                                                                                                                                                                                             |
| ------------------------------------------- | -------- | ----------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `POST /api/v1/pairings`                     | public   | the `mcp` form, with an optional `bearer` → `Pairing` | ADR-0025 §7's. A bad `bearer` is `422` `pairing_request_invalid`                                                                                                                                                                       |
| `PUT /api/v1/tokens/{id}/server-credential` | operator | `ServerCredentialRequest` → `200` `McpSync`           | `404` `token_not_found` (unknown or revoked); `409` `not_serving_token` (not the serving token of a paired MCP app, such as a CI token); `422` `server_credential_invalid`; `502` `mcp_unreachable`, with `reason`, and nothing stored |

**`BearerToken`** is 1 to 4,096 characters from `!` to `~`: visible ASCII with no spaces. Every RFC 6750 token fits, and no CR or LF can reach a header. `McpPairingRequest.mcp.bearer` and `ServerCredentialRequest.bearer` both use it.

**Pairing with a bearer** is ADR-0025 §7's steps. Step 2 lists the tools with the bearer. Step 3's `Update` also seals the credential for the new token, supersedes the app's old tokens (§5), and writes `token.credential_set` after `app.paired`.

**`MCP.SetCredential(ctx, who, token, bearer)`**, behind the `PUT`:

1. **Authorise** the operator.
2. **One `View`:** the token is active, is its app's serving token, and the app's current manifest is `mcp` with a `url`.
3. **List the tools** with the bearer, outside any transaction, within 10 seconds.
4. **One `Update`:** check step 2 again, and start over once if the app moved, as `Sync` does. Seal and put the credential, publish the list as a sync does (which may publish a version and pause rules), mark the token used, and write `token.credential_set`.
5. **Answer** with the sync, and publish `tokens` and whatever the sync publishes after the commit.

**`hub-api.schema.json`:**

- **`Token.serverCredential`:** `null`, or `{ kind: "bearer", origin, setAt, state }`. `state` is `ok`; `unreadable` when the credential was sealed with another key; or `other_origin` when the app's server has moved since. `core` works it out from `key_id` and the current manifest, without opening anything. A `Pairing`'s `token` carries it too.
- **`Problem.reason`:** for `mcp_unreachable`, the reason of §6 and ADR-0025 §7.
- **`AuditAction` `token.credential_set`,** with the detail `{ token, prefix, kind, origin }`. `token.revoked`'s detail gains an optional `serverCredential`.
- **`problem-codes.json`:** `server_credential_invalid` (422) and `not_serving_token` (409).

### 8. The CLI: `koopla pair --mcp`

**It asks only when the server needs a token.** `pair --mcp` sends no bearer the first time. When the hub answers `mcp_unreachable` with the reason `authorization` or `authorization_refused`, and the run is interactive (ADR-0006), pair asks "Bearer token" with a secret prompt and sends the pairing again with the same code. A server that can't be listed doesn't spend the code, so the second request costs nothing. A refused token is asked for again in place. Most servers need no token, so most pairings never see the prompt.

**`--bearer-stdin`** is for scripts and CI:

```sh
printf %s "$MAILER_TOKEN" | koopla pair --mcp https://mailer.acme.internal/mcp --app mailer --code KPL-7Q4-M2X --bearer-stdin
```

- It reads stdin to the end, drops one trailing newline, checks the token against `BearerToken` before anything is sent, and sends it with the first request.
- **No flag takes the token as a value.** Arguments show up in `ps`, shell history and CI logs.

**When it can't ask:** a run that isn't interactive and has no `--bearer-stdin` fails with `E-MCP-AUTHORIZATION` (exit 1). So does a refused `--bearer-stdin`. Its why says whether the server needs a token or refused this one, with the status, then "The code isn't spent." Its try names `--bearer-stdin`.

**The rest:**

- **`W-PLAIN-HTTP` applies again** when a bearer goes to a hub over `http://` that isn't loopback (ADR-0016 §5), before the request that carries it.
- **Output:** the paired block gains a `credential` row (`bearer token`) when one was stored, and `PairResult.mcp` gains `credential: "bearer" | null`. The token never prints, in any mode.
- **The kit gains a secret prompt** in `cli/src/kit/prompt.ts`: it echoes nothing, has no default, and its answered line shows no value.
- **No other command.** From the CLI, rotation is re-pairing with a new code (§5).
- **The Designer** writes the copy as additions to `design/specs/cli-pair.md` §9 before the build: the prompt and its hint, the in-place refusal, `E-MCP-AUTHORIZATION`'s rows, the `credential` row and `--json`, `--bearer-stdin` in the help, and the snapshot list. The Designer may rename the flag and the code in the spec, before the build.

### 9. The dashboard: Settings › Pairing and tokens

The credential is supplied where the token already sits. No new page.

- **A paired MCP app's token row** (`mailer (MCP)`) shows its server credential: none, a bearer token set on a date, unreadable with this hub's key, or given for another address.
- **"Set bearer token"** (none) or **"Replace bearer token"** (any other state) sits on a line under the token's row, with the state, below Revoke: the action column is too narrow for it beside Revoke (the Designer's spec, §1). It opens an inline panel under the row, as Create CI token does (BORG-482): one password field, Save and Cancel. Save sends the `PUT` and waits up to 10 seconds for the server. Success closes the panel, updates the row and announces what the hub listed, and the paused rules if the sync paused any. A failure keeps the panel open and shows the problem from its `reason`. Nothing was stored.
- **The secret lives only in the field's state.** It never goes into the query cache, a URL, storage or a log, and a save that works, Cancel, Esc and unmounting drop it (a failed save keeps it in the field to send again), as the CI token's secret is handled (`design/specs/dashboard-settings-ci-token.md`).
- **Revoke's confirmation row** says the stored bearer token is deleted too, when there is one.
- **No artboard has any of this.** The Designer writes `design/specs/dashboard-settings-server-credential.md` (states, keyboard and focus, WCAG 2.1 AA, copy) before the build. It is the target, and the canvas gets a line under "Known issues in the canvas".
- **The Apps page doesn't change.** An MCP server that refuses the hub goes offline, as now.

### 10. Out of manifests, URLs, logs and the audit log

- **`domain.Secret`** is a string type whose `String`, `GoString`, `Format`, `MarshalJSON`, `MarshalText` and `LogValue` all give `[redacted]`. Only `Reveal()` gives the value, and two places call it: `SealCredential` and `transport/mcp`'s header. `httpapi` decodes `bearer` straight into a `Secret`.
- **Manifests** hold the url only. The url can't carry user info (ADR-0025 §7), and the credential never enters a manifest.
- **URLs.** The bearer travels only in a request body and the header, never in a route or a query. A server that takes its key in the url's query isn't supported, because the url is part of the manifest and the audit log. The docs say to give the key as a bearer.
- **Logs and problems.** `httpapi` never logs a body (ADR-0007 §10). The hub checks `bearer` itself before the schema's problems are made, so a problem names `/mcp/bearer` or `/bearer` and never repeats the value.
- **The audit log** records the kind and the origin, never the value.
- **Call records** keep the call's params and the server's answer, which never carry the header.

### 11. Tests and the "done when"

**`examples/mailer` gains `MAILER_BEARER`.** When it is set, `/mcp` over HTTP answers `401` with `WWW-Authenticate: Bearer` unless a request carries that token, and logs each request it answers to a file the test reads. stdio ignores it.

**`e2e/test/mcp-auth.test.ts`**, on processes, as ADR-0018 runs them:

1. Start the hub and the mailer with `--http` and `MAILER_BEARER=<token>`.
2. Run `koopla pair --mcp <url> --app mailer --code … --yes --json` without a token: `E-MCP-AUTHORIZATION`, and the code isn't spent.
3. Pipe the token to the same command with `--bearer-stdin` and the same code: `mailer@1.0.0` is published, and `mcp.credential` is `bearer`.
4. Publish `examples/shop/koopla.json` and apply `receipt-on-order`. Post a `shop.order.paid` event: the outbox gets one receipt, and the call is `ok`. **The first "done when".**
5. Restart the mailer with another token. Post an event: its call is `unreachable` with `401` and is held. `PUT /api/v1/tokens/{id}/server-credential` with the new token answers `200`, and the held call is delivered.
6. `DELETE /api/v1/tokens/{id}`. Post an event: its call is refused `not_serving`, and the mailer's request log has no request after the revoke. The `token.revoked` entry has `serverCredential: "bearer"`. **The second "done when"**, with the core test below that the row is gone.
7. Neither token appears in the hub's captured stderr, the CLI's output, `GET /api/v1/tokens`, the events feed or the audit export.

**Tests first, by package:**

| Package             | Tests                                                                                                                                                                                                                                                                                                                                                                                                                      |
| ------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `domain`            | `Secret` gives `[redacted]` through every `fmt` verb, `slog` and JSON. `SealCredential` then `Open` round trips. `Open` fails with another key, another token, another kind, another origin, and a changed byte. `SealingKey` parsing and `key_id`. `ServingToken`: none, one, several, revoked, a CI token. `BearerToken`'s bounds                                                                                        |
| `store/sqlite`      | A round trip of every field. The `CHECK`. Delete of a missing row. Migrating a database created by `0015`                                                                                                                                                                                                                                                                                                                  |
| `core`              | On SQLite with a fake clock, fixed random bytes and fake `MCPServers` and `Caller` that record the `Endpoint`. Pairing with a bearer seals it and supersedes old tokens and their credentials. A revoke deletes the credential in its `Update`. No bearer is sent for another origin or another key, and `state` says which. A failed Set stores nothing. A Set releases held calls. The start-up check names foreign keys |
| `transport/mcp`     | Against the Go SDK server behind a middleware that demands a bearer, on both protocol revisions: the header on every request kind, none for stdio, a new connection when the bearer changes, `authorization` and `authorization_refused`                                                                                                                                                                                   |
| `transport/httpapi` | Golden bodies for both forms and the `PUT`, checked against the schema. Every new problem. A sentinel token through every route and failure, then searched for in the captured log, problems and stream messages                                                                                                                                                                                                           |
| `cmd/koopla-hub`    | The key file is made with mode `0600` and reused. A malformed one is exit 2. A wide mode warns. Credentials sealed with another key are named in the log                                                                                                                                                                                                                                                                   |
| `cli`               | `pretty`, `no-color` and `json` snapshots of §8's states, from the Designer's list. The token in no output                                                                                                                                                                                                                                                                                                                 |
| `dashboard`         | The row's four states, the panel's busy, success and each failure, focus and Esc, and the secret out of the query cache                                                                                                                                                                                                                                                                                                    |
| `e2e`               | The steps above                                                                                                                                                                                                                                                                                                                                                                                                            |

### 12. Delivery

**One PR, which this ADR opens.** Its commits, in order:

1. this ADR
2. the Designer's specs: the `design/specs/cli-pair.md` §9 additions and `design/specs/dashboard-settings-server-credential.md`
3. the spec: the schema, README §7 and §8, the problem codes and the generated types
4. `domain`, then `store/sqlite`, then `core`
5. `transport/mcp` and `transport/jsonrpc`, then `httpapi`, then `cmd`
6. the CLI
7. the dashboard
8. `examples/mailer`, then e2e
9. the docs

**The docs:**

- `hub/AGENTS.md`: server credentials are sealed, the call key is the one secret stored as it is, and `--sealing-key-file`
- `cli/AGENTS.md`, `dashboard/AGENTS.md`, `examples/AGENTS.md` (`MAILER_BEARER`) and `e2e/AGENTS.md`
- the site's self-hosting page: the key file, backing it up, and Docker secrets

**Pointers in older ADRs:**

- ADR-0007 §2: where a secret appears gains the pairing's `bearer` and the `PUT`'s body. §7: a revoke deletes the server credential.
- ADR-0009 §4: `Send` takes an `Endpoint`. §8: server credentials are sealed, unlike the call key.
- ADR-0025 §6: the bearer. §7: superseding, the bearer and `reason`. §8: the route. "Not decided here": BORG-486 decided here.

The Designer reviews the CLI and dashboard on the PR before QA.

## Options considered

**What the hub presents**

- **OAuth 2.1 in this PR.** It needs a public callback route, an address the browser can reach, client registration and a refresher, each its own decision and surface. Split out as BORG-507 (§1).
- **Any header the operator names.** More general, but no user has asked for it, and every row and copy would need a header name. Deferred: a new `kind` adds it.
- **The key in the url's query.** It would land in the manifest and the audit log. Rejected (§10).

**Storing it**

- **As it is, like the call key.** It is a third party's secret, so a copy of the database would open a system the hub doesn't own. Rejected (§3).
- **The OS keychain.** Headless servers and containers have none. Rejected.
- **A KMS or Vault.** New infrastructure for a single-binary hub. Rejected. A later key provider could supply the sealing key.
- **A key derived from the operator token.** The hub stores only its hash and has to call servers while nobody is signed in. Rejected.
- **The key only from an environment variable.** `docker inspect` shows it, and a hub with no variable set would need a fallback anyway. Rejected for a file, which can be a Docker secret.
- **Deleting credentials that don't open at start.** A mistyped `--sealing-key-file` would destroy them. Rejected: they stay, unused, until the right key returns or they are replaced.

**What owns it**

- **The app.** A revoke of one of several tokens would have to decide whether to keep it, and Settings has no app row to put it on. Rejected for the serving token (§4).
- **Every token keeps its own, and re-pairing leaves the old token active.** An old bearer would stay sealed under a token nobody uses. Rejected for superseding (§5).
- **Sending it wherever the app's url points.** A hand-published manifest could send it to another host. Rejected for the origin binding (§4).

**Supplying it**

- **`--bearer <value>`.** It shows up in `ps`, history and CI logs. Rejected for the prompt and `--bearer-stdin`.
- **`KOOPLA_MCP_BEARER`.** Child processes and `/proc` see the environment, and it would be a third way in. Rejected.
- **Asking for a token on every `pair --mcp`.** Most servers need none. Rejected: pair asks when the hub says so.
- **A dashboard form that pairs MCP servers.** Pairing from the dashboard is its own capability. Out of scope: the dashboard sets and replaces the credential of a paired server.
- **A separate `DELETE` for the credential alone.** Nobody needs it yet: revoking ends the grant and the credential. Deferred.

**Answers**

- **A new call outcome for `401`.** The outcome list is closed, and `unreachable` with its status already holds the calls until the credential is fixed. Rejected (§6).

## Consequences

- **MCP servers that take a bearer token can join a hub,** by `koopla pair --mcp` or, once paired, through Settings. Servers that accept only OAuth wait for BORG-507.
- **The hub keeps a second kind of secret,** sealed under a key outside its database. A database copy alone leaks none. Losing the key file loses only these credentials, which Settings shows as unreadable.
- **The hub has one more file:** `koopla-hub.db.key`, made on the first start, to back up separately.
- **An MCP app has one active token.** Re-pairing revokes the old one, with its credential and an audit entry.
- **A credential goes only to the origin it was given for.**
- **Fixing a refused credential delivers the calls that were held,** without a replay.
- **Deleted rows may stay in SQLite's free pages or WAL** until they are reused or checkpointed. They are sealed, so reading them still needs the key file.
- **A sync that fails, for any reason, still shows only as an offline app.** Showing why on the Apps page is a gap this ADR doesn't close, for authorization or anything else.
- **`Caller.Send` and `MCPServers.ListTools` take a `domain.Endpoint`.** Every caller changes once, mechanically.
- **Spec 0.1 changes in place** (ADR-0003 §2): the pairing request, `Token`, `Problem`, the audit actions and two problem codes.

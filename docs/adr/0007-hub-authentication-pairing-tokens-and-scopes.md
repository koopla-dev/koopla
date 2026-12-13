# ADR-0007: Hub authentication: the operator, pairing codes, app tokens and scopes

- **Status:** Accepted
- **Date:** 2026-12-06
- **Issue:** BORG-394

## Context

[ADR-0005](0005-hub-core-storage-and-registry-api.md) built the registry API with no authentication. Anything that can reach the hub's address can publish a manifest or read every app, and the only defence is the loopback default. BORG-394 adds three things:

- an app joins a hub with a short one-time code and from then on uses its own token
- every request checks the token's scopes
- a revoked token stops working immediately, and expired or reused codes are rejected

Several later issues depend on what we decide here:

- **BORG-401** (`koopla pair`) trades the code for a token, publishes the manifest and saves the token to `.env.local` as `KOOPLA_TOKEN` ("koopla pair" artboard).
- **BORG-398** (the SDK) sends that token on every request.
- **BORG-438** (dashboard Settings) creates codes, lists tokens and revokes them ("Hub: Settings" artboard, Pairing and tokens).
- **BORG-395 and BORG-396** (calls, events) check scopes in their own use cases ([ADR-0009 §5](0009-hub-calls-to-apps.md#5-who-may-send-a-call-and-who-may-receive-one), [ADR-0010 §2](0010-events-and-rules.md#2-publishing-an-event)).
- **BORG-402** (`koopla rules apply`) acts as the operator.

v0.1 is single-user: members, roles and per-person sign-in are BORG-427 (Later).

This ADR decides:

- how the operator authenticates
- the format and storage of codes and tokens
- the scope grammar, and the layer that checks scopes
- how revocation works
- the typed errors
- what happens to the registry endpoints

It does not decide how the hub authenticates the calls it sends to apps. Spec §7 leaves that to a later draft, and [ADR-0009 §8](0009-hub-calls-to-apps.md#8-signed-calls-borg-444) decides it.

## Decision

### 1. Principals and credentials

A request acts for one **principal**. There are three kinds:

| Principal | Credential                                                                                        | Comes from                                                                                                                                     | May                                                  |
| --------- | ------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------- |
| operator  | the operator token (CLI, `curl`), or a session cookie that the operator token created (dashboard) | printed once when the hub first starts; `--reset-operator-token` (§3)                                                                          | everything                                           |
| app       | an app token                                                                                      | exchanging a pairing code (§4)                                                                                                                 | what its scopes allow, and only for its own app (§5) |
| CI        | a CI token                                                                                        | the operator creates one for an app ([ADR-0021 §3](0021-koopla-test-the-check-endpoint-ci-tokens-and-output.md#3-who-may-check-and-ci-tokens)) | check its own app's contracts, and nothing else      |

> [ADR-0038 §2](0038-members-roles-settings-notifications-and-audit.md#2-people-the-operator-and-members): a fourth principal, `member`, signs in with a `kpl_mem_` member token and may do what its role (owner, editor or viewer) allows. The operator acts as an owner.

Every credential is a bearer secret. Only one request needs no credential: the pairing exchange, where the code in the body is the credential.

> [ADR-0035 §4](0035-team-hub-link-linked-apps-link-credential-and-dropped-links.md#4-the-link-credential-a-new-principal-with-its-own-token): a fourth principal, `link`, is a local daemon linked to this hub. It acts only for the apps named `<link>-<app>`, with `actions:serve`, `contracts:publish` and `events:publish`, and its token comes from exchanging a link code at `POST /api/v1/links`.

### 2. Formats and storage

| Credential     | Format                                                                          | Example                        | Lives                                                       |
| -------------- | ------------------------------------------------------------------------------- | ------------------------------ | ----------------------------------------------------------- |
| Pairing code   | `KPL-`, 3 characters, `-`, 3 characters, from `ABCDEFGHJKMNPQRSTUVWXYZ23456789` | `KPL-7Q4-M2X`                  | 10 minutes, single use                                      |
| App token      | `kpl_live_` + 64 lowercase hex characters (32 random bytes)                     | `kpl_live_3f9a…`               | until revoked                                               |
| Operator token | `kpl_op_` + 64 lowercase hex characters                                         | `kpl_op_9c1e…`                 | until reset                                                 |
| CI token       | `kpl_ci_` + 64 lowercase hex characters                                         | `kpl_ci_55f1…`                 | until revoked; a reset of the operator token keeps it       |
| Session        | `kpl_sess_` + 64 lowercase hex characters                                       | in the `koopla_session` cookie | 30 days, or until sign-out or a reset of the operator token |

- **Code and token formats.** The code format and the `kpl_live_` prefix are the ones the Settings, CLI and Docs artboards show. The code alphabet drops `0`, `O`, `1`, `I` and `L`, so a code read aloud or copied by hand stays unambiguous. The hub reads a code case-insensitively, ignores spaces and hyphens, and accepts it with or without `KPL`.
- **Prefixes.** Each kind of secret has its own prefix, so a leaked secret is easy to recognise and secret scanners can match it. `kpl_ci_` marks CI tokens (`contracts:check`, as on the Settings artboard), which [ADR-0021 §3](0021-koopla-test-the-check-endpoint-ci-tokens-and-output.md#3-who-may-check-and-ci-tokens) adds.
- **Randomness.** All secrets come from `crypto/rand`. `cmd` passes it to `core` as an `io.Reader`, so tests can use fixed bytes.
- **Hashed at rest.** The hub never stores a secret. It stores `sha256:` followed by the hex SHA-256 of the secret. For a code, that is the hash of its 6 characters after normalising. Lookups go by this hash, which has a `UNIQUE` index.
  - For tokens, a fast hash is the right choice. 256 random bits can't be guessed, so bcrypt or argon2 would only add cost to every request.
  - For codes, the hash keeps them out of backups and query logs. But 30 bits can be brute-forced from a stolen hash in seconds. What actually protects a code is its 10 minutes, single use and the attempt limit (§4).
- **Prefix shown in lists.** The hub also stores the kind prefix plus the first 4 hex characters (`kpl_live_3f9a`) for the token list, as the Settings artboard shows. That reveals 16 of the 256 bits.
- **Ids.** Tokens have ids `tok_` + 16 hex characters, and codes `pc_` + 16 hex characters. The API names tokens and codes by id, never by secret or hash.
- **Where a secret appears.** Only in the response that creates it, the `Authorization` header, the session cookie, and the body of the pairing exchange. Never in a URL, a log line, a problem's `detail` or a list.

> [ADR-0036 §9](0036-koopla-dev-dev-hub-live-model-terminal-renderer-and-rules-on-save.md#9-o-a-one-time-sign-in-link): one exception. A sign-in link's secret (`kpl_link_`, 60 seconds, one use, only to create a session) rides in a URL's fragment, which the dashboard removes before it signs in.

- **An MCP server's bearer token** ([ADR-0030 §3](0030-mcp-server-credentials-bearer-tokens-sealed-storage-and-revocation.md#3-sealing-the-hubs-sealing-key)) is a third party's secret the hub must present, so it is sealed rather than hashed. It appears only in the pairing's `mcp.bearer`, the body of `PUT /api/v1/tokens/{id}/server-credential`, and the `Authorization` header the hub sends that server.
- **An MCP server's OAuth grant** ([ADR-0034 §8](0034-mcp-oauth-discovery-registration-callback-and-refresh.md#8-the-sealed-grant-and-the-schema)) is sealed the same way. The authorization code and the state appear only in the query of the hub's OAuth callback, which the hub never logs.

> [ADR-0035 §4](0035-team-hub-link-linked-apps-link-credential-and-dropped-links.md#4-the-link-credential-a-new-principal-with-its-own-token): a link token is `kpl_hub_` and 64 lowercase hex characters, hashed like the others. A daemon seals the one it holds under its sealing key. A link code is a pairing code that names a link instead of granting scopes.

### 3. The operator

**Bootstrap.** When `koopla-hub` starts and the store has no active operator token, `core` creates one. `cmd` then prints it once to stderr with `fmt`, not through `slog`, before it listens:

```text
Operator token (shown once, keep it somewhere safe):

  kpl_op_9c1e…

Use it to sign in to the dashboard and with the koopla CLI.
Lost it? Run: koopla-hub --db koopla-hub.db --reset-operator-token
```

**Reset.** `koopla-hub --reset-operator-token` opens the store, revokes the operator token and every session, creates a new operator token, prints it and exits with code 0.

- It works while the hub is running. It is a second process on the same SQLite file in WAL mode, and its writer waits through `busy_timeout`.
- Every request checks the store (§7), so the running hub rejects the old token on its next request.

> [ADR-0032 §2](0032-local-daemon-single-user-hub-autostart-and-discovery.md#2-the-hubs-single-user-mode---home-dir): a hub started with `--home <dir>` (the local daemon) never prints the operator token. It writes it to `<dir>/operator-token` (`0600`), and `--reset-operator-token --home <dir>` rewrites that file. At each start it renews the token when the file is missing or no longer authenticates.

There is exactly one active operator token. Members (BORG-427) bring per-person sign-in and their own ADR.

> [ADR-0038 §2](0038-members-roles-settings-notifications-and-audit.md#2-people-the-operator-and-members): members sign in with their own `kpl_mem_` tokens, and `POST /api/v1/session` accepts one. A session records the token that created it (`parent`), so revoking that token or removing the member ends it.

**Dashboard sessions.** The dashboard should not keep the operator token in JavaScript. It renders strings that apps supply, such as manifest descriptions and event payloads, so a single XSS bug would leak the hub's master credential. Instead:

- **Sign in.** `POST /api/v1/session` with `Authorization: Bearer kpl_op_…` creates a session and answers `204` with:
  - `Set-Cookie: koopla_session=kpl_sess_…; Path=/; HttpOnly; SameSite=Strict; Max-Age=2592000`
  - `Secure` added when the request came over TLS
- **Sign out.** `DELETE /api/v1/session` revokes the session that made the request and clears the cookie. A request authenticated with a bearer token gets `204` and nothing changes.
- **Cleanup.** Creating a session deletes expired ones in the same transaction.
- **The sign-in screen.** It is a paste box for the operator token. No artboard has one yet, so the dashboard issues need a Designer spec for it.

**Cross-origin writes.** Cookies bring CSRF. The API handler is wrapped in Go's `http.CrossOriginProtection` (standard library since Go 1.25). It refuses non-GET browser requests whose `Sec-Fetch-Site` or `Origin` shows another origin, and that includes another port on `localhost`, which `SameSite` alone treats as the same site. Its deny handler answers with the `cross_origin` problem. Non-browser clients send neither header and pass. ADR-0005 §7's rules also stay:

- the hub answers no CORS requests
- writes with a body require `Content-Type: application/json`

### 4. Pairing

```mermaid
sequenceDiagram
  participant Op as Operator (dashboard)
  participant Hub
  participant CLI as koopla pair
  Op->>Hub: POST /api/v1/pairing-codes
  Hub-->>Op: 201 { id, code: "KPL-7Q4-M2X", expiresAt }
  Note over Op,CLI: the operator passes the code to whoever runs koopla pair
  CLI->>Hub: POST /api/v1/pairings { code, manifest }
  Note over Hub: one transaction: check code, publish manifest, create token, spend code
  Hub-->>CLI: 201 { secret: "kpl_live_…", token, manifest }
  CLI->>CLI: write KOOPLA_TOKEN to .env.local
```

**Creating a code.** `POST /api/v1/pairing-codes` (operator) takes `{}` or `{ "scopes": [...] }`. Without `scopes`, or with an empty list, a code grants the default set: `actions:serve`, `events:publish` and `contracts:publish`. The answer is `201` with `Location`:

```json
{
  "id": "pc_4be27a10c9d3e865",
  "code": "KPL-7Q4-M2X",
  "scopes": ["actions:serve", "contracts:publish", "events:publish"],
  "createdAt": "2026-12-06T15:20:15.091Z",
  "expiresAt": "2026-12-06T15:30:15.091Z",
  "status": "active"
}
```

- `code` appears only in this response.
- `GET /api/v1/pairing-codes/{id}` (operator) returns the same body without `code`. `status` is `active`, `used` or `expired`. A used code also carries `usedAt`, `app` and `tokenId`. That covers BORG-438's countdown card, which shows when a code has expired or been used.
- A code is not tied to an app, matching the Settings artboard: one button, no form. The app id comes from the manifest exchanged with it.

**Exchanging a code.** `POST /api/v1/pairings` needs no credential. Its body:

```json
{
  "code": "KPL-7Q4-M2X",
  "manifest": { "koopla": "0.1", "app": "shop", "version": "2.4.1", "…": "…" }
}
```

`core.Access.Pair` does the following:

1. If the attempt limit is used up (below), it fails with `*TooManyAttemptsError` before it looks at the code.
2. It runs `domain.ParseManifest` on `manifest`, outside the transaction, as `Publish` does (ADR-0005 §3).
3. In one `Update`, it:
   - looks the code up by its hash. An unknown, used or expired code fails, and each of those failures spends one attempt.
   - checks that the code's scopes allow what the manifest declares (§5)
   - runs the same publish step as `Registry.Publish`, which republishes identical versions idempotently and reports version conflicts
   - adds the app token
   - marks the code as used, with the token's id
4. It answers `201`:

```json
{
  "secret": "kpl_live_3f9a2c…",
  "token": {
    "id": "tok_5d1c0b7e9a2f4c11",
    "app": "shop",
    "prefix": "kpl_live_3f9a",
    "scopes": ["actions:serve", "contracts:publish", "events:publish"],
    "createdAt": "2026-12-06T15:21:40.502Z",
    "lastUsedAt": null
  },
  "manifest": {
    "app": "shop",
    "version": "2.4.1",
    "digest": "sha256:9e0a…",
    "publishedAt": "2026-12-06T15:21:40.502Z",
    "actions": 3,
    "events": 2
  }
}
```

`token` is the token resource that `GET /api/v1/tokens` lists, and `manifest` is ADR-0005's `ManifestSummary`. [ADR-0016 §4](0016-koopla-pair-finding-the-hub-contract-check-and-the-token.md#4-the-exchange-and-the-contract-check) adds `hub`, the hub's name, and `rules`, the check of the rules that use the app.

**Why the manifest travels with the code:**

- **It's atomic.** An invalid manifest or a version conflict does not spend the code. The developer fixes `koopla.json` and runs `koopla pair` again with the same code.
- **The app id has been checked.** It comes from a manifest the spec checker accepted, so the hub never needs a copy of the spec's app id pattern (ADR-0005 §2).
- **One response feeds the whole CLI session.** The artboard's "Code accepted" and "Published shop@2.4.1" lines both come from it. BORG-408's contract check joins the shared publish step, so it runs on pairing exactly as on `POST /api/v1/manifests`, and its result can feed the "Checking contracts" line.

**Rules:**

- **Single use** comes from the serialisable `Update` (ADR-0005 §4). When two exchanges race for one code, one wins and the other gets `pairing_code_used`.
- **A dead code reports `used` before `expired`.** A code that was used still says so after its 10 minutes.
- **Codes are kept for 24 hours after they expire,** so a late attempt learns why the code failed instead of getting `pairing_code_invalid`. Creating a code deletes older ones in the same transaction. If a new code's hash matches a stored one, `core` draws another code.
- **Re-pairing is allowed.** A code may pair an app id that already exists, for example from a new machine or after losing `.env.local`. It adds a token, and older tokens stay valid until they are revoked. This means whoever holds a code can take over an existing app id. We accept that:
  - only the operator creates codes
  - a code lasts 10 minutes and works once
  - the token list shows the new token at once
  - if this ever needs closing, codes can gain an optional `app`, which is an additive change

**The attempt limit.** `core` keeps a budget of 10 failed exchanges per minute for the whole hub, in memory: a token bucket with room for 10 that gets one back every 6 seconds on the hub's clock.

- **What happens when it's empty.** Every exchange fails with `429 too_many_attempts` and `Retry-After` until the bucket refills, so a lucky guess can't get through.
- **What it buys.** There are 31⁶ ≈ 8.9 × 10⁸ codes, and at most 100 guesses fit into one code's 10 minutes. The chance of hitting any of _n_ live codes is below _n_ × 1.2 × 10⁻⁷.
- **Why per hub, not per address.** Behind a proxy every client has the same address, and IPv6 makes new addresses cheap.
- **The cost.** Someone who floods the endpoint can hold up pairing for everyone. On a single-operator hub that is a nuisance, not a breach.

### 5. Scopes

```text
scope = area ":" verb [ ":" app-id ]
```

A scope names one thing an app may do. The token's app is the resource: a token for `shop` acts only for `shop`, whatever its scopes. A scope's third part names another app. P1 accepts exactly these:

| Scope                | Lets the token's app                                                   | Checked                                                                                                                                                                             |
| -------------------- | ---------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `contracts:publish`  | publish its manifest                                                   | `POST /api/v1/manifests` (BORG-394)                                                                                                                                                 |
| `actions:serve`      | offer actions: publish a manifest that declares any, and be sent calls | publishing and pairing (BORG-394); before each call the hub sends (BORG-395); WebSocket connect (P4)                                                                                |
| `events:publish`     | publish events: publish a manifest that declares any, and send them    | publishing and pairing (BORG-394); taking in events (BORG-396)                                                                                                                      |
| `actions:call:<app>` | call `<app>`'s actions directly                                        | by the first endpoint that lets an app call another app. Spec 0.1 has none: every call comes from a rule                                                                            |
| `contracts:check`    | check its manifest against the live one and the rules that use it      | `POST /api/v1/manifests/check`, where `contracts:publish` is also enough ([ADR-0021 §3](0021-koopla-test-the-check-endpoint-ci-tokens-and-output.md#3-who-may-check-and-ci-tokens)) |

- **Granting.** The operator grants scopes when creating a code. The dashboard button sends none, so it grants the default set (§4). The "koopla pair" artboard lists two scopes, but that is sample data: the CLI prints what the response says.
- **Unknown scopes are refused** with `422 scope_invalid`, and so is `events:subscribe:<app>`, which appears on the Settings artboard but has no issue yet. `contracts:check` is accepted since [ADR-0021 §3](0021-koopla-test-the-check-endpoint-ci-tokens-and-output.md#3-who-may-check-and-ci-tokens); a CI token always has it, and an operator may grant it on a code too.
- **The `<app>` part** must name an app the hub already has, the same rule BORG-396 applies to rules. That also keeps the app id pattern in the spec only.
- **Storage.** Scopes are sorted and deduplicated. They are a JSON array in the API and space-separated text in the database.
- **Changing a token's scopes.** A token keeps its scopes for life. To change them, create a code with the new scopes, pair again and revoke the old token.
- **Heartbeats** need a token for that app and no particular scope, because every app has presence.
- **The operator** passes every check. [ADR-0038 §4](0038-members-roles-settings-notifications-and-audit.md#4-roles-and-the-one-check): `RequireOperator` becomes `RequireRole(viewer | editor | owner)`, and the operator passes every role.

> [ADR-0031](0031-websocket-transport-sessions-offline-hold-and-sdk.md) §3: `actions:serve` also lets an app's own token open its WebSocket session, `GET /api/v1/apps/{app}/socket`. The operator token never opens one, which keeps the dashboard's cookie from opening a session from another site.

### 6. Layering: transport authenticates, core authorises

```mermaid
flowchart LR
  req["request"] --> cop["CrossOriginProtection"] --> authn["httpapi: authenticate"]
  authn -- "secret" --> access["core.Access.Authenticate"]
  authn -- "domain.Principal" --> uc["core use case: authorise first, then act"]
  uc --> rules["domain: Principal.Allows / ActsFor (pure)"]
```

- **`httpapi` authenticates.** It takes the secret from `Authorization: Bearer`, or else from the `koopla_session` cookie, and calls `core.Access.Authenticate`, which returns a `domain.Principal`.
  - A missing or rejected credential gets `401 unauthenticated`.
  - The transport never looks at scopes.
  - Its public routes are listed in one place: in P1 that is only `POST /api/v1/pairings`. Adding a public route means updating this ADR.
  - [ADR-0034 §5](0034-mcp-oauth-discovery-registration-callback-and-refresh.md#5-consents) adds the second: `GET /api/v1/oauth/callback`, where a single-use `state` is the credential.
  - [ADR-0038 §3](0038-members-roles-settings-notifications-and-audit.md#3-invites-accepting-and-sign-in-resets) adds `POST /api/v1/invites/accept`, where the `kpl_inv_` invite secret is the credential.
  - [ADR-0035 §4](0035-team-hub-link-linked-apps-link-credential-and-dropped-links.md#4-the-link-credential-a-new-principal-with-its-own-token) adds the third, `POST /api/v1/links`, where a link code is the credential, as a pairing code is here.
- **`core` authorises.** Every use case takes `who domain.Principal` as the argument after `ctx` and checks it before doing anything else, using pure `domain` functions: `who.Allows(scope)` and `who.ActsFor(app)`. The registry's methods become `Publish(ctx, who, doc)`, `Heartbeat(ctx, who, app)`, `Apps(ctx, who)` and so on.
  - `Publish` checks `contracts:publish` before it parses.
  - After parsing, it checks the app and the scopes for declared actions and events. That way an app without the scope can't use the hub as a free validator.
- **Why authorisation lives in core:**
  - ADR-0005 §6 already put the own-app rule in `core`, because it needs the parsed manifest. Scope checks sit next to it, in one place.
  - The JSON-RPC transport (BORG-395) and the WebSocket transport (P4) reuse the checks instead of copying a route table.
  - A use case can't be called without a principal, so a missing check is a compile error rather than a review finding.
- **The `Principal` type.** `domain.Principal` holds `Kind` (`PrincipalOperator` or `PrincipalApp`), `App`, `Scopes` and `Token` (the credential's id, for `lastUsedAt` and P2's audit log). The zero value allows nothing.

> [ADR-0035 §10](0035-team-hub-link-linked-apps-link-credential-and-dropped-links.md#10-the-spec-and-the-api): `POST /api/v1/links`, which exchanges a link code, is the second public route.

### 7. Revocation

- **Revoking.** `DELETE /api/v1/tokens/{id}` (operator) sets `revoked_at` in one `Update`.
  - It answers `204`, also when the token was already revoked, and `404 token_not_found` for an unknown id.
  - It can't be undone. The artboard's "Undo" is BORG-438's job: its confirmation step happens before the request is sent.
  - Revoked tokens stay stored for the audit log (BORG-411) but are never listed.
- **A revoke deletes the token's server credential** in the same `Update`, and re-pairing an MCP server revokes the app's older tokens with theirs ([ADR-0030 §5](0030-mcp-server-credentials-bearer-tokens-sealed-storage-and-revocation.md#5-revocation-re-pairing-and-rotation)).
- **"Stops working immediately".** Every request authenticates against the store: one lookup by hash on the read pool, with no cache. Any request that starts after the revoke commits gets `401`. Requests already in progress finish.
- **Long-lived connections**, such as the dashboard's event stream (BORG-403) and WebSockets (P4), re-authenticate at least every 5 seconds and close when that fails. That also covers a reset made by another process.
- **The hub's calls to the app.** BORG-395 sends a call only to an app that still has an active token with `actions:serve`. Revoking an app's last token therefore also stops the hub from sending it calls. An app that has never paired, such as one only the operator published, gets no calls. P2's MCP apps (BORG-414) settle how they are allowed calls: a paired MCP server by its token, as here, and a stdio server by the hub's MCP config ([ADR-0025 §2](0025-mcp-servers-as-apps-lifecycles-tools-versions-and-pairing.md#2-two-transports-two-lifecycles)). [ADR-0009 §5](0009-hub-calls-to-apps.md#5-who-may-send-a-call-and-who-may-receive-one) decides who may send a call.
- **`lastUsedAt`.** `Authenticate` writes it only when the stored value is more than a minute old. That is at most one write per token per minute, not one per request, which is precise enough for the artboard's "just now" and "2 min ago".

> [ADR-0031](0031-websocket-transport-sessions-offline-hold-and-sdk.md) §3: a revoked token or a removed scope ends the app's open sessions within 5 seconds, with close code `4001` or `4003`.

### 8. Errors

The table extends ADR-0005 §6. Callers branch on these errors with `errors.Is` or `errors.As`.

| Go error (package `domain`)                         | From                    | HTTP                                   | API `code`                                  |
| --------------------------------------------------- | ----------------------- | -------------------------------------- | ------------------------------------------- |
| `ErrUnauthenticated`                                | `Access.Authenticate`   | 401 with `WWW-Authenticate: Bearer`    | `unauthenticated`                           |
| `*ForbiddenError{Scope, App}`                       | every use case          | 403                                    | `forbidden`, with `scope` or `app` when set |
| `ErrPairingCodeInvalid` (malformed or unknown)      | `Pair`                  | 400                                    | `pairing_code_invalid`                      |
| `ErrPairingCodeExpired`                             | `Pair`                  | 410                                    | `pairing_code_expired`                      |
| `ErrPairingCodeUsed`                                | `Pair`                  | 410                                    | `pairing_code_used`                         |
| `*TooManyAttemptsError{RetryAfter}`                 | `Pair`                  | 429 with `Retry-After` (whole seconds) | `too_many_attempts`                         |
| `*InvalidScopeError{Scope}`                         | `CreatePairingCode`     | 422                                    | `scope_invalid`, with `scope`               |
| `*TokenNotFoundError{ID}`                           | stores; `RevokeToken`   | 404                                    | `token_not_found`                           |
| `*PairingCodeNotFoundError{ID}`                     | stores; `PairingCode`   | 404                                    | `pairing_code_not_found`                    |
| transport only: a cross-origin write from a browser | `CrossOriginProtection` | 403                                    | `cross_origin`                              |

- **One `unauthenticated` covers** a missing, malformed, unknown, revoked or expired credential. Its `detail` says what to do: send a token in `Authorization: Bearer`, or run `koopla pair` again if the token was revoked. Telling a revoked token from an unknown one would help only an attacker.
- **`ForbiddenError` says what was missing:**
  - with `Scope` set, the scope that would have allowed the request
  - with `App` set, the app the request acts for, which belongs to someone else
  - with neither, that the request needs the operator
- **`Pair` can also fail with ADR-0005's manifest errors:** `manifest_invalid`, `not_json` and `version_conflict`. None of them spends the code.
- **`not_json` now covers every request body,** not only manifests. Its `detail` text changes, and the code stays the same.

### 9. The API

The new endpoints follow ADR-0005 §7's conventions: camelCase, RFC 3339 times with milliseconds, lists wrapped in an object, RFC 9457 problems and the 1 MiB limit. `null` marks a time that hasn't happened yet.

| Method and path                  | Who                            | Does                                                                                                                                    | Success                           |
| -------------------------------- | ------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------- |
| `POST /api/v1/pairing-codes`     | operator                       | Create a code (§4)                                                                                                                      | 201 with `Location`               |
| `GET /api/v1/pairing-codes/{id}` | operator                       | A code's status (§4)                                                                                                                    | 200                               |
| `POST /api/v1/pairings`          | no credential: the code is one | Exchange a code and publish the manifest (§4)                                                                                           | 201 `{ secret, token, manifest }` |
| `GET /api/v1/tokens`             | operator                       | Active app and CI tokens, ordered by app id, newest first within an app                                                                 | 200 `{ "tokens": [Token] }`       |
| `POST /api/v1/tokens`            | operator                       | Create a CI token for an app ([ADR-0021 §3](0021-koopla-test-the-check-endpoint-ci-tokens-and-output.md#3-who-may-check-and-ci-tokens)) | 201 `{ secret, token }`           |
| `DELETE /api/v1/tokens/{id}`     | operator                       | Revoke a token (§7)                                                                                                                     | 204                               |
| `POST /api/v1/session`           | operator token as bearer       | Sign the dashboard in (§3)                                                                                                              | 204 with `Set-Cookie`             |
| `DELETE /api/v1/session`         | a session                      | Sign out (§3)                                                                                                                           | 204                               |

The existing endpoints after this ADR:

| Method and path                                                                               | Who                                                                                                                                                                                                              |
| --------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `POST /api/v1/manifests`                                                                      | the app's own token with `contracts:publish`, plus `actions:serve` if the manifest declares actions and `events:publish` if it declares events; or the operator                                                  |
| `POST /api/v1/manifests/check`                                                                | the app's own token with `contracts:check` or `contracts:publish`, a CI token for the app, or the operator ([ADR-0021 §2](0021-koopla-test-the-check-endpoint-ci-tokens-and-output.md#2-what-the-check-answers)) |
| `POST /api/v1/apps/{app}/heartbeat`                                                           | an app token for `{app}`, or the operator                                                                                                                                                                        |
| `GET /api/v1/apps`, `/apps/{app}`, `/apps/{app}/manifests`, `/apps/{app}/manifests/{version}` | the operator                                                                                                                                                                                                     |

- Nothing else needs reads yet. When an app or a CI token does, a scope for it arrives with that issue. `koopla test` reads no manifest: it sends its own to `POST /api/v1/manifests/check`, and the hub compares ([ADR-0021 §2](0021-koopla-test-the-check-endpoint-ci-tokens-and-output.md#2-what-the-check-answers)).
- ADR-0005's rule that writes require `Content-Type: application/json` applies to writes that have a body. `DELETE` has none, and browsers always preflight it.
- Behind the 401 every response is the same for a hub with no apps and a hub with many, so an unauthenticated client learns nothing but that a Koopla hub is there. If `koopla pair` needs more to find a hub on `localhost` (BORG-401), it adds a public endpoint through an update to this ADR.

### 10. Packages, ports and storage

No new packages. The work goes into the existing layers (ADR-0005 §1):

- **`domain`**: `Principal`, `Scope` and `ParseScope`, `Token`, `TokenKind`, `TokenID`, `PairingCode`, `PairingCodeID` and the code status, plus the errors in §8. It also holds the pure functions that turn random bytes into a secret, its prefix and its hash, and that normalise a code. Domain does no I/O, so randomness comes in as bytes.
- **`core`**: a new `Access`, next to `Registry`:

```go
func NewAccess(store Store, now func() time.Time, random io.Reader) *Access

func (a *Access) Authenticate(ctx context.Context, secret string) (domain.Principal, error)
func (a *Access) EnsureOperator(ctx context.Context) (secret string, created bool, err error)
func (a *Access) ResetOperator(ctx context.Context) (secret string, err error)
func (a *Access) SignIn(ctx context.Context, who domain.Principal) (secret string, expires time.Time, err error)
func (a *Access) SignOut(ctx context.Context, who domain.Principal) error
func (a *Access) CreatePairingCode(ctx context.Context, who domain.Principal, scopes []string) (CreatedCode, error)
func (a *Access) PairingCode(ctx context.Context, who domain.Principal, id domain.PairingCodeID) (CodeStatus, error)
func (a *Access) Pair(ctx context.Context, code string, doc []byte) (Paired, error)
func (a *Access) Tokens(ctx context.Context, who domain.Principal) ([]domain.Token, error)
func (a *Access) RevokeToken(ctx context.Context, who domain.Principal, id domain.TokenID) error
func (a *Access) CreateToken(ctx context.Context, who domain.Principal, req domain.TokenRequest) (CreatedToken, error) // CI tokens, ADR-0021 §3
```

`Pair` and `Registry.Publish` share one unexported publish step that runs inside a `Tx`. `CodeStatus` pairs a code with its `status` on the hub's clock, as `AppStatus` does for presence, so the transport needs no clock.

- **The store port** grows as ADR-0005 §4 foresaw. Lookups that find nothing return the matching not-found error from §8.

```go
// ReadTx
Token(ctx context.Context, id domain.TokenID) (domain.Token, error)
TokenByHash(ctx context.Context, hash string) (domain.Token, error)
Tokens(ctx context.Context) ([]domain.Token, error) // every token, any order; core filters and sorts
PairingCode(ctx context.Context, id domain.PairingCodeID) (domain.PairingCode, error)
PairingCodeByHash(ctx context.Context, hash string) (domain.PairingCode, error)

// Tx
PutToken(ctx context.Context, t domain.Token) error             // insert or replace
PutPairingCode(ctx context.Context, c domain.PairingCode) error // insert or replace
DeletePairingCodes(ctx context.Context, expiredBefore time.Time) error
DeleteSessions(ctx context.Context, expiredBefore time.Time) error
```

- **`store/sqlite`**: `migrations/0002_access.sql`:

```sql
CREATE TABLE tokens (
  id           TEXT    PRIMARY KEY,          -- tok_<16 hex>
  hash         TEXT    NOT NULL UNIQUE,      -- sha256:<hex> of the secret
  kind         TEXT    NOT NULL CHECK (kind IN ('operator', 'session', 'app')),
  app          TEXT    REFERENCES apps (app),
  scopes       TEXT    NOT NULL,             -- sorted, space-separated; empty unless kind = 'app'
  prefix       TEXT    NOT NULL,             -- e.g. kpl_live_3f9a
  created_at   INTEGER NOT NULL,             -- Unix milliseconds, UTC, as in 0001
  expires_at   INTEGER,                      -- sessions only
  last_used_at INTEGER,
  revoked_at   INTEGER,
  CHECK ((kind = 'app') = (app IS NOT NULL))
) STRICT;

CREATE TABLE pairing_codes (
  id         TEXT    PRIMARY KEY,            -- pc_<16 hex>
  hash       TEXT    NOT NULL UNIQUE,        -- sha256:<hex> of the 6 normalised characters
  scopes     TEXT    NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  used_at    INTEGER,
  token      TEXT    REFERENCES tokens (id),
  CHECK ((used_at IS NULL) = (token IS NULL))
) STRICT;
```

- **`migrations/0013_ci_tokens.sql`** ([ADR-0021 §3](0021-koopla-test-the-check-endpoint-ci-tokens-and-output.md#3-who-may-check-and-ci-tokens)) rebuilds `tokens` with SQLite's table-rebuild steps, because SQLite can't alter a `CHECK`: `kind` also accepts `ci`, and `CHECK ((kind IN ('app', 'ci')) = (app IS NOT NULL))`. It rebuilds `pairing_codes` in the same transaction, since its `token` column references `tokens`, and every row is kept.

- **`transport/httpapi`**:
  - `New` takes the `Access` alongside the `Registry`.
  - The handler it returns is wrapped in `CrossOriginProtection`, so its tests cover it.
  - It never logs the `Authorization` header, the cookie or a request body.
- **`cmd/koopla-hub`**:
  - builds `core.NewAccess(store, clock, rand.Reader)`
  - calls `EnsureOperator` after the migrations and before listening, and prints a new token as in §3
  - adds the `--reset-operator-token` flag
  - keeps `--listen` on loopback by default, because the hub doesn't terminate TLS, and a token sent over plain HTTP on a network can be read by anyone on the path

depguard needs no new rule: `crypto/rand` is only imported by `cmd`, and `core` sees an `io.Reader`.

### 11. Tests

They are written before the code they cover, as in ADR-0005 §9:

| Package             | Tests                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| ------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `domain`            | `ParseScope`: accepted, reserved, unknown, malformed. `Allows` and `ActsFor` for the operator, the own app and another app, for each scope. Code normalising: case, spaces, hyphens, optional `KPL`, wrong length or characters. A code's status at the 10-minute boundary. A session at its expiry. Secret, prefix and hash from fixed bytes                                                                                                                                                                                                                                                                  |
| `store/sqlite`      | Black-box round trips for tokens and codes, lookups by hash, the not-found errors, the `CHECK` constraints, and migrating a database created by `0001`                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `core`              | On SQLite with a fake clock and fixed random bytes: pairing, then a second exchange (`used`), an exchange at exactly 10 minutes (`expired`), an unknown code. Two concurrent exchanges of one code: exactly one wins. An invalid manifest or a version conflict leaves the code active. Declared actions without `actions:serve`. The own-app rule. Revoke, then `Authenticate` fails. A reset revokes the operator token and sessions. The attempt limit: 10 failures, then 429 with `RetryAfter`; the budget refills; a correct code is refused while it's empty. `lastUsedAt` written at most once a minute |
| `transport/httpapi` | Golden files for every new endpoint and every new problem. Each existing endpoint answers 401 with no credential, and 403 when an app token calls an operator endpoint. Cookie authentication and the `Set-Cookie` attributes. A cross-origin `POST` gets `cross_origin`. Secrets never appear in the log, checked by capturing it                                                                                                                                                                                                                                                                             |
| `conformance`       | The manifest subject calls `EnsureOperator` on its fresh store and publishes with that token. Nothing else changes                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `cmd/koopla-hub`    | The first start prints a token and the second start doesn't. `--reset-operator-token` prints a new token, and the old one then gets 401                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |

Each "done when" has a test:

- **"A revoked token stops working immediately":** an `httpapi` test makes a request that succeeds, revokes the token, and gets `401` on the next request with it.
- **"Expired or reused codes are rejected":** the `core` and `httpapi` tests above.

### 12. What goes into `spec/`

BORG-394 adds nothing to `spec/`. Only Go reads these bodies, so golden tests pin them, as ADR-0005 §7 says. ADR-0005 §7's rule then moves them into `spec/` in the first PR where TypeScript reads them:

- **BORG-401 (`koopla pair`) is the first reader of the pairing exchange.** It moves these into a JSON Schema in `spec/`:
  - the request and 201 body of `POST /api/v1/pairings`, with `Token`, `ManifestSummary` and the scope list
  - the problem shape, with the codes in §8

  BORG-401 then generates the TypeScript types (ADR-0003 §4) and switches the `httpapi` tests to check those responses against the schema.

  Done in BORG-401: `hub-api.schema.json` has `PairingRequest`, `Pairing` (with ADR-0016 §4's `hub` and `rules`), `PairingCodeText` and `Problem.scope`, and the `httpapi` tests check every pairing body and authentication problem against it. Only the session's body is still pinned by its golden file alone.

- **BORG-398 (the SDK)** only sends `Authorization: Bearer $KOOPLA_TOKEN` and branches on `unauthenticated` and `forbidden`. If it lands first, it moves the problem shape and the publish bodies, and BORG-401 adds the pairing bodies.
- **BORG-438 (dashboard Settings)** moves the pairing-code and token bodies it reads.

If BORG-395 needs something from pairing to authenticate the hub's calls to an app, such as a key the app verifies calls with, it adds a member to the pairing response. That is an additive change. It turned out not to need one: apps read the hub's public key with their own token ([ADR-0009 §8](0009-hub-calls-to-apps.md#8-signed-calls-borg-444)).

## Options considered

**How the operator signs in**

- **Trust loopback: no credential from `127.0.0.1`.** Rejected:
  - Behind Docker's port mapping or a reverse proxy, either everything looks local or nothing does.
  - It gives every local process, including apps paired on the same machine, the operator's rights.
  - It makes "every request checks its scopes" false.
- **Operator accounts with passwords now.** These are members (BORG-427, Later). A token needs no password policy and no reset flow. Rejected for v0.1.
- **An operator token set by flag or environment variable.** The secret ends up in process arguments, where `ps` shows it, or in the environment, and it is a second path to test. Rejected; `--reset-operator-token` covers "give me a new one".

**How the dashboard keeps its credential**

- **The operator token in `sessionStorage`, sent as a bearer token.** It needs no session code in the hub, but any XSS from strings that apps supply would leak the master credential. Rejected in favour of HttpOnly sessions.
- **The cookie holds the operator token itself.** One browser can't be signed out on its own, and a stolen cookie works until a reset. Rejected.

**Token format and checks**

- **Signed stateless tokens (JWT, PASETO).** They need a signing key, and revocation still needs a lookup, which takes away the reason to use them. Rejected for opaque random tokens looked up on every request.
- **bcrypt or argon2 for token hashes.** A 256-bit random secret can't be brute-forced, so a slow hash costs time on every request and buys nothing. Rejected.
- **Caching authenticated tokens in memory.** It saves a lookup that costs microseconds, delays revocation, and needs invalidating across the reset process. Rejected.

**Pairing codes**

- **Longer pairing codes instead of an attempt limit.** People type these codes, and the artboards use the 6-character `KPL-` form. A short code plus a limit is the pattern of OAuth's device flow. Rejected.
- **Attempt limits per client address.** Rejected (§4).
- **Exchanging `{ code, app }`, with the CLI publishing in a second request.** The two steps can half-fail, leaving a spent code and an unpublished manifest. The hub would also need the spec's app id pattern to check `app`. Rejected (§4).
- **Codes bound to an app when they are created.** This would stop an app id being taken over. But the artboard has no field for it, and re-pairing would mean the operator types the id. Deferred, since adding it later is additive.

**Scopes**

- **Scope checks in the transport, as a route table.** That is a second place next to the own-app rule already in `core`, and each transport would copy it. Rejected (§6).
- **`hub:admin` as a scope instead of an operator principal.** A scope that no one can grant is a special case dressed as a rule. Rejected.
- **Granting whatever the manifest declares.** Then scopes would restrict nothing. Rejected.

## Consequences

- **Every API request except the pairing exchange needs a credential.** The `httpapi` golden tests and the conformance subject gain an operator token, and the registry's methods take a `who`.
- **The dashboard can read nothing until it signs in.** Its sign-in screen has no artboard yet, so it needs a Designer spec before the first dashboard page that reads the API.
- **The first start prints a secret to stderr,** which under Docker ends up in `docker logs`. If logs are shared, rotate it with `--reset-operator-token`.
- **Authentication no longer depends on listening on loopback, but TLS does.** Tokens sent over plain HTTP can be read on the network, and the hub doesn't terminate TLS. The P3 release (BORG-418) decides on built-in TLS or a reverse-proxy recipe, and the Docker image's listen address. Decided in [ADR-0029 §5](0029-release-pipeline-artefacts-signing-dry-runs-and-notes.md#5-the-hub-image-its-listen-address-and-tls): a reverse proxy, with no built-in TLS in v0.1, and `0.0.0.0:7400` inside the container, published on `127.0.0.1` by the documented `docker run`.
- **Accepted risks:**
  - A pairing code can claim an existing app id (§4).
  - Someone flooding the pairing endpoint can delay pairing by up to a minute at a time.
- **`actions:call:<app>` can be granted and listed, but nothing checks it** until an app can call another app directly.
- **Storage grows** by two tables and one migration, and the store port by the methods ADR-0005 §4 anticipated.
- **The older ADRs point here:** ADR-0005 §3, §6, §7 and §8. ADR-0001's "Next ADRs" now records that apps' authentication to the hub is decided here. How the hub authenticates its calls to apps is decided by the call transport, in [ADR-0009](0009-hub-calls-to-apps.md).

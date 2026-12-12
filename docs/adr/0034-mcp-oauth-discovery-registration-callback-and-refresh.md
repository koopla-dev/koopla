# ADR-0034: MCP servers that need OAuth 2.1: discovery, registration, the hub's callback, sealed grants and the refresher

- **Status:** Accepted
- **Date:** 2026-12-12
- **Issue:** BORG-507

## Context

[ADR-0030](0030-mcp-server-credentials-bearer-tokens-sealed-storage-and-revocation.md) lets the hub present a static bearer token to an HTTP MCP server. Hosted MCP servers that accept only MCP's OAuth 2.1 flow still can't join a hub. ADR-0030 §1 split OAuth out as BORG-507, because it brings four decisions of its own: a public callback route, an address the operator's browser can reach the hub at, client registration, and a refresher.

BORG-507's scope:

- discovery, client registration, the authorization code flow with PKCE and resource indicators, and refreshing
- the hub's callback route, the hub's own address for the redirect, and what a hub that listens on loopback only does
- storing the access token, refresh token, expiry and client registration, sealed as ADR-0030 seals a bearer token, and deleted with the token
- a refresher, and a "needs consent again" state when a refresh fails
- the CLI and dashboard surface that starts the flow

It is done when `koopla pair --mcp` pairs a server that accepts only OAuth after the operator consents in a browser, and a rule calls one of its tools end to end. The hub must also refresh the access token with nobody present, and a refresh that fails must show on the token's row in Settings. Revoking the app's token must stop the calls and delete every stored OAuth secret.

**What is already fixed elsewhere:**

- **[ADR-0030](0030-mcp-server-credentials-bearer-tokens-sealed-storage-and-revocation.md):**
  - **§3:** server credentials are sealed with AES-256-GCM under the hub's key file. The additional data binds each credential to its token, kind and origin.
  - **§4:** the credential belongs to the app's serving token, and the hub sends it only to the origin it was given for.
  - **§5:** a revoke deletes it in the same `Update`, and re-pairing supersedes the app's old tokens.
  - **§6:** `Endpoint.Bearer` carries the header. A `401` on `tools/list` is `mcp_unreachable` with the reason `authorization`. A `401` on `tools/call` is `unreachable` and is held, and a list that works releases the held calls.
  - **§8, §9:** `pair --mcp` asks for a token only when the hub says the server needs one, and Settings shows a credential line under an MCP server's token row.
- **[ADR-0007 §6](0007-hub-authentication-pairing-tokens-and-scopes.md#6-layering-transport-authenticates-core-authorises):** httpapi lists its public routes in one place, and so far there is one, `POST /api/v1/pairings`. **§3:** the dashboard's session cookie is `SameSite=Strict`, and `CrossOriginProtection` refuses cross-origin writes.
- **[ADR-0025](0025-mcp-servers-as-apps-lifecycles-tools-versions-and-pairing.md) §2:** the hub reaches MCP servers through `transport/egress`, which allows `https://` anywhere and `http://` on loopback, and follows no redirects. **§7:** pairing checks the code, lists the tools outside any transaction, then runs one `Update`.
- **[ADR-0029 §5](0029-release-pipeline-artefacts-signing-dry-runs-and-notes.md#5-the-hub-image-its-listen-address-and-tls):** the hub listens on `127.0.0.1:7400` by default. The image listens on `0.0.0.0:7400` inside its container, and the documented `docker run` publishes it on `127.0.0.1`. A hub that other machines reach sits behind a reverse proxy.

**MCP's authorization (2025-11-25):**

- A server answers `401` with `WWW-Authenticate: Bearer resource_metadata="…"` and may add `scope`. A client that gets no `resource_metadata` tries the well-known URLs.
- Its protected resource metadata (RFC 9728) names the authorization servers. Their metadata comes from RFC 8414, with OpenID Connect discovery as the fallback.
- PKCE `S256` is required. A client must refuse an authorization server that doesn't advertise `code_challenge_methods_supported`.
- A client registers with a pre-registered client, a Client ID Metadata Document (CIMD) or dynamic registration (RFC 7591).
- The `resource` parameter (RFC 8707) goes in the authorization and token requests.
- A redirect URI is either a localhost URL or an HTTPS URL.

**The Go SDK we pin (v1.9.0)** has a client for all of this, `auth.AuthorizationCodeHandler`. It starts the flow when a request gets `401`, blocks until a callback function returns a code, and keeps the tokens in memory. That suits a client with a person at it. Its building blocks take an `*http.Client`, so they can run through egress: `oauthex.ParseWWWAuthenticate`, `oauthex.GetProtectedResourceMetadata`, `auth.GetAuthServerMetadata` and `oauthex.RegisterClient`. `golang.org/x/oauth2`, already in our module graph through the SDK, does PKCE, the code exchange and refreshing.

**No artboard** covers any of this. ADR-0030's specs extend the Settings board.

This ADR decides:

- the answer for a hub that listens on loopback only, and the hub's address for browsers
- discovery and registration
- consents: starting one, the authorization request and the callback
- pairing with OAuth, and consenting again from Settings
- the sealed grant, the schema and the refresher
- revocation, the API, the CLI and the dashboard

## Decision

### 1. Scope, and the loopback answer

**The hub runs OAuth 2.1's authorization code flow with PKCE for paired HTTP MCP servers.** It registers itself by dynamic registration and keeps the grant sealed on the serving token. It refreshes the grant with nobody present, and shows "needs consent again" on the token's row when a refresh is refused.

**A hub that listens on loopback only needs nothing more:**

- **The redirect is a browser navigation.** The authorization server sends the operator's browser to the redirect URI and never connects to the hub itself. Only the browser has to reach the hub.
- **Loopback redirect URIs are standard.** RFC 8252 §7.3 defines `http` loopback redirects for clients that listen on loopback, and MCP allows localhost redirect URIs. The hub uses the IP literal, as RFC 8252 §8.3 advises: `http://127.0.0.1:7400/api/v1/oauth/callback`.
- **So consent works with no flag** from a browser on the hub's machine. That covers the binary on a laptop, the local daemon (BORG-421) and the documented `docker run`, which publishes port 7400 on the host's loopback.
- **A browser on another machine** reaches a loopback hub through a tunnel that keeps the port, such as `ssh -L 7400:127.0.0.1:7400 <host>`. The self-hosting docs show it.
- **A hub that browsers reach at another address,** such as one behind a reverse proxy, says so with `--public-url` (§3). Without it, the browser goes back to `127.0.0.1` on its own machine, so the CLI and the dashboard warn first (§12, §13).
- **What a loopback hub can't do is be fetched.** A Client ID Metadata Document must sit at an HTTPS URL that the authorization server fetches. So the hub uses dynamic registration (§4), whether it listens on loopback or not.

**Not in this ADR:**

- **Client ID Metadata Documents and pre-registered clients** (§4, Options). Either adds a registration kind inside the sealed grant (§8), with no migration.
- **Step-up authorization**, a `403` with `insufficient_scope`. A `403` stays ADR-0030 §6's `unreachable`. The hub asks for every scope the server lists (§4), so step-ups are rare, and consenting again (§7) asks for them again.
- **stdio servers** keep taking credentials from the MCP config's `env`.
- **Pairing an MCP server from the dashboard** stays out of scope, as in ADR-0030. The dashboard consents again for a paired server, or switches it from a bearer token to OAuth.

### 2. What changes, by package

```text
spec/
├── README.md               §7 "MCP servers": OAuth; §8: the routes, the problems and the topic (§11)
├── hub-api.schema.json     McpPairingRequest.mcp.oauth, PairingPending, Consent, Token.serverCredential (oauth),
│                           Problem.authorizationServer, AuditAction token.consent_lapsed, topic consents (§11)
└── problem-codes.json      oauth_unavailable (502), consent_failed (409), consent_not_found (404)

hub/internal/
├── domain/                 OAuthGrant, Consent, PKCE and state from bytes, RedirectURI, AuthChallenge,
│                           AuthorizationServer, ClientRegistration, RefreshAt, the errors (§3 to §9)
├── core/                   Consents (start, the callback, waiting), Refresher, MCP.Pair's oauth form;
│                           RevokeToken, SetCredential and superseding revoke the grant they replace (§5 to §10)
├── store/sqlite/           migrations/0018_oauth_credentials.sql and the port's methods (§8)
└── transport/
    ├── oauth/              new: core.AuthorizationServers over egress, with oauthex and x/oauth2 (§4)
    ├── mcp/                the 401's challenge on MCPUnreachableError (§4)
    └── httpapi/            the pairing's oauth form and 202, the consent routes, the callback (§11)
hub/cmd/koopla-hub/         --public-url; runs the Refresher (§3, §9)

cli/                        pair --mcp: the choice, --oauth, waiting, E-MCP-SIGN-IN, W-CALLBACK-ADDRESS (§12)
dashboard/                  the credential line's OAuth states and action, the consent panel, /oauth/result (§13)
design/specs/               cli-pair.md §9, dashboard-settings-server-credential.md, dashboard-oauth-result.md (§16)
examples/mailer/            MAILER_OAUTH: its own authorization server, and /mcp wants its tokens (§15)
e2e/                        test/mcp-oauth.test.ts: the "done when" (§15)
```

- **No new module.** `golang.org/x/oauth2` is already in `go.mod` as an indirect dependency of the MCP SDK, and becomes direct. `oauthex` and `auth` are packages of the SDK we pin.
- **depguard** gains `transport/oauth`. It may import `domain`, `transport/egress`, the SDK's `oauthex` and `auth`, and `x/oauth2`. Only `cmd` imports it.
- **The migration's number** is the next free one when the build lands. `0018` is free today.

### 3. The hub's address for browsers: `--public-url`

**`--public-url <url>`** is the address browsers reach the hub at. The redirect URI is that address plus `/api/v1/oauth/callback`.

- **It is** an absolute `https://` URL, or an `http://` URL with a loopback host (`127.0.0.0/8`, `[::1]`, `localhost`), as MCP requires of redirect URIs. It has no user info, query or fragment. A path is kept, for a hub behind a proxy at a prefix (ADR-0016 §2), and a trailing `/` is dropped. Anything else exits 2, naming the flag.
- **The default** is `http://127.0.0.1:<port>`, with the port of `--listen`, or `http://[::1]:<port>` when `--listen`'s host is `::1`. It is right for the binary on loopback and the daemon. It is also right for the documented `docker run`, whose container listens on `0.0.0.0:7400` and whose host publishes `127.0.0.1:7400`.
- **The hub can't work it out itself.** A client can send any `Host`, and a reverse proxy may rewrite it. The operator sets the address once.
- **`cmd` passes the redirect URI to `core`** as a `domain.RedirectURI`. Nothing else uses the public URL in this issue.
- **Changing it is safe.** Refreshing doesn't send the redirect URI, so existing grants keep working. The next consent for a grant whose registration names the old address registers again (§4).

### 4. Discovery and registration (`transport/oauth`)

**The port**, declared in `core`:

```go
// AuthorizationServers speaks OAuth 2.1 to MCP servers' authorization
// servers. transport/oauth implements it through egress.
type AuthorizationServers interface {
	// Discover finds the authorization server of the MCP server at url, from
	// the challenge of its 401, or from the well-known URLs when it names none.
	Discover(ctx context.Context, url string, challenge domain.AuthChallenge) (domain.AuthorizationServer, error)
	// Register registers the hub as a client whose one redirect URI is client.RedirectURI.
	Register(ctx context.Context, as domain.AuthorizationServer, client domain.ClientMetadata) (domain.ClientRegistration, error)
	// Exchange trades an authorization code for tokens.
	Exchange(ctx context.Context, c domain.Consent, code domain.Secret) (domain.OAuthTokens, error)
	// Refresh uses the grant's refresh token.
	Refresh(ctx context.Context, g domain.OAuthGrant) (domain.OAuthTokens, error)
	// Revoke asks the authorization server to revoke the grant's tokens
	// (RFC 7009). The hub doesn't depend on it succeeding.
	Revoke(ctx context.Context, g domain.OAuthGrant) error
}
```

**Discovery** follows MCP 2025-11-25, as the SDK's own client does:

1. **The challenge.** `transport/mcp` already turns a `401` into `*domain.MCPUnreachableError` with the reason `authorization`. The error now also carries a `domain.AuthChallenge`: the `resource_metadata` and `scope` of the `Bearer` challenge, parsed with `oauthex.ParseWWWAuthenticate`.
2. **Protected resource metadata (RFC 9728).** The hub tries `resource_metadata` when the challenge gives it, then `/.well-known/oauth-protected-resource/<path>`, then `/.well-known/oauth-protected-resource`. It fetches each with `oauthex.GetProtectedResourceMetadata`, which checks that `resource` names the URL the metadata was found for. Metadata without `authorization_servers` stops discovery. The hub uses the first authorization server.
3. **Authorization server metadata:** `auth.GetAuthServerMetadata` tries RFC 8414, then OpenID Connect discovery, and checks `issuer`.
4. **Usable when** `code_challenge_methods_supported` includes `S256`, there is a `registration_endpoint`, and every endpoint is `https://` or loopback `http://`. That includes the authorization endpoint, which only the browser opens.

- **No fallback to the 2025-03-26 defaults** (`/authorize`, `/token` and `/register` at the server's root). The hub's MCP connections speak 2025-11-25 and later (ADR-0025).
- **Every request goes through egress,** under ADR-0025 §2's rules: no redirects, no proxy and 1 MiB bodies. All of discovery gets 10 seconds.
- **Scopes:** the challenge's `scope`, else the resource metadata's `scopes_supported`, else none. The hub adds `offline_access` when the authorization server lists it, as MCP advises clients that keep refresh tokens.

**Registration is dynamic (RFC 7591), and nothing else:**

- **The request:**
  - `client_name`: `Koopla hub (<name>)` with the hub's `--name`, or `Koopla hub` for the fallback name (`cli-pair.md` §9.8.7)
  - `client_uri`: `https://koopla.dev`
  - `redirect_uris`: the redirect URI alone
  - `grant_types`: `authorization_code` and `refresh_token`
  - `response_types`: `code`
  - `token_endpoint_auth_method`: `none`
  - `application_type`: `native` for a loopback redirect URI, `web` for HTTPS, as the SDK infers it
- **A public client with PKCE.** If the authorization server issues a `client_secret` anyway, the hub seals it in the grant and authenticates with the method the server returned.
- **One registration per grant.** It lives in the grant (§8) and goes when the grant goes. A new consent for the same token reuses it while the issuer and the redirect URI are unchanged, and registers again otherwise. Registrations the hub drops stay at the authorization server, because RFC 7592's delete is optional and rarely offered.
- **Why dynamic registration only.** A loopback hub has no URL an authorization server can fetch, so CIMD can't work there. A hub with an HTTPS `--public-url` could serve one, but can't tell whether the authorization server can reach it, for example when the hub is on a private network. A failed fetch would show only on the authorization server's page in the browser. A failed registration shows in the hub's own answer, at once. MCP's order, CIMD before dynamic registration, is a SHOULD for clients that support several methods, and the hub supports one.
- **An authorization server without a registration endpoint** gives `oauth_unavailable` with the reason `no_registration`. Its `detail` says to use a bearer token if the server takes one.

### 5. Consents

A **consent** is one run of the authorization code flow. A request starts it, and the callback finishes it.

```go
// Consent is one run of the authorization code flow, from the request that
// starts it to the callback. It lives in core's memory only.
type Consent struct {
	ID        ConsentID           // "cs_" + 16 hex characters
	For       ConsentTarget       // a pairing (code hash, app and url) or a token
	Server    AuthorizationServer // from discovery
	Client    ClientRegistration  // reused or new (§4)
	State     Secret              // 32 random bytes, base64url
	Verifier  Secret              // PKCE, 32 random bytes, base64url
	Scope     []string
	Resource  string              // the protected resource metadata's resource
	ExpiresAt time.Time
	Outcome   ConsentOutcome      // pending, done or failed with a reason
}
```

- **Consents live in `core.Consents`' memory, not in the store.** A consent lasts at most 10 minutes, and its state, its verifier and any fresh client secret are needed only until the callback. A restart drops pending consents, and their callbacks answer `expired`. Nothing is written until the callback has a grant to keep. `core/attempts.go` already keeps the pairing attempt counts in memory the same way.
- **One pending consent per target.** Starting again returns the pending consent, for the same app and url in a pairing's case, so a retried run registers nothing new. A pairing code starts at most 5 consents, so a public request can't make the hub register clients without end.
- **A consent lasts 10 minutes,** and never beyond its pairing code's expiry. A consent that is done or has failed is kept until then too, so a client that lost the answer can fetch it again.
- **The authorization URL** carries `response_type=code`, `client_id`, `redirect_uri`, `scope`, `state`, `code_challenge`, `code_challenge_method=S256` and `resource`. The verifier never leaves the hub.

**The callback, `GET /api/v1/oauth/callback`,** is the hub's second public route (ADR-0007 §6):

1. **Find the consent** by `state`. A state the hub doesn't know goes to step 5 with `expired`. A finished consent goes to step 5 with its own outcome, and nothing runs again.
2. **Check the answer.**
   - An `error` fails the consent: `denied` for `access_denied`, and `refused` for any other error. `refused` keeps the error code, at most 64 characters of RFC 6749's error characters. `error_description` is dropped.
   - `iss` (RFC 9207) must equal the issuer when it is present. It must be present when the server's metadata advertises `authorization_response_iss_parameter_supported`. A mismatch is `refused`.
3. **Exchange** the code with the verifier, `redirect_uri` and `resource`, within 10 seconds. A failure, a response without `access_token`, or a `token_type` other than `Bearer` (in any case) is `token_request_failed`.
4. **Finish the job** for the consent's target (§6, §7): list the tools with the new access token, then run one `Update`. A list that fails is `tools_unlisted`, and the hub revokes the tokens it just got, best effort.
5. **Answer `303 See Other`** to the dashboard's `/oauth/result?outcome=connected|failed&app=<app>&reason=<reason>`, with `Cache-Control: no-store` and `Referrer-Policy: no-referrer`. The page (§13) is static text chosen by those values. The code and the state never reach it.

- **The callback needs no session.** The authorization server sends the browser there with a cross-site navigation, which carries no `SameSite=Strict` cookie. The `state` is the credential: 256 random bits, used once, for one consent. A code can't be redeemed without the verifier, which stays in the hub.
- **It is a `GET` that changes state,** as every OAuth redirect is. `CrossOriginProtection` lets `GET` through, and the route acts only on a `state` the hub knows.

### 6. Pairing a server that needs OAuth

ADR-0025 §7's `mcp` form gains `oauth`:

```json
{ "code": "KPL-7Q4-M2X", "mcp": { "app": "mailer", "url": "https://mailer.acme.internal/mcp", "oauth": {} } }
{ "code": "KPL-7Q4-M2X", "mcp": { "app": "mailer", "url": "https://mailer.acme.internal/mcp", "oauth": { "consent": "cs_4f1c09a2e7b3d815" } } }
```

- **`oauth: {}` starts a consent.**
  - Step 1 checks the code, as now.
  - Step 2 lists the tools without a credential. If the list works, the hub pairs at once, as it does without `oauth`, because the server didn't need it.
  - On a `401` the hub runs discovery and registration and answers **`202`** with `{ "consent": Consent }`. The code isn't spent.
- **`oauth: { consent }` waits for it.**
  - The consent must have been started with this code, for the same app and url. The hub compares the code's hash in constant time, and a mismatch counts as a failed attempt, as a wrong code does.
  - Pending: `202` again.
  - Done: `201` with the `Pairing`, on every repeat.
  - Failed: `409` `consent_failed` with its `reason`.
  - Unknown or expired: `409` `consent_failed` with the reason `expired`.
  - The CLI polls every 2 seconds. Each poll is a lookup in memory.
- **The callback pairs.** Its step 4 is ADR-0025 §7's step 3 with the grant. It checks the code again, publishes, creates the token, seals the grant on it and supersedes the app's old tokens (ADR-0030 §5). Then it spends the code and writes `contract.published`, `app.paired` and `token.credential_set`. The consent keeps the `Pairing` for the next poll.
- **`bearer` and `oauth` together** are `422` `pairing_request_invalid`.
- **A pairing with neither** answers `502` `mcp_unreachable` with the reason `authorization`, as now (ADR-0030 §8). When discovery finds a usable authorization server, the problem gains `authorizationServer`, its issuer, so the CLI can offer a browser. Discovery runs only then, on a `401` during pairing, within the 10-second limit.
- **Why poll the pairing route.** The person running `pair` holds a code, and may not be the operator. Polling `POST /api/v1/pairings` with the code needs no new kind of credential. The pairing exchange and the callback stay the only public routes.

### 7. Consenting from Settings

**`POST /api/v1/tokens/{id}/consents`** (operator) starts a consent for a paired MCP server's serving token (ADR-0030 §4):

1. **Authorise** the operator.
2. **One `View`:** the token is active and is its app's serving token, and the app's current manifest is `mcp` with a `url`. Otherwise ADR-0030 §7's `404` `token_not_found` or `409` `not_serving_token`.
3. **Find the challenge:** list the tools without a credential, within 10 seconds. A `401` gives its challenge. Any other answer gives none, and discovery tries the well-known URLs.
4. **Discovery and registration** (§4), reusing the grant's registration when it fits.
5. **Answer `201`** with the `Consent` and `Location: /api/v1/consents/{id}`.

- **The callback's step 4** is ADR-0030 §7's `SetCredential` steps 4 and 5, with the grant. One `Update` checks the token again and seals the grant, replacing a bearer token or an older grant. It publishes the sync, marks the token used and writes `token.credential_set`. After the commit the hub publishes `tokens`, `consents` and whatever the sync publishes. The list counts as hearing from the app, so held calls go out (ADR-0030 §6).
- **`GET /api/v1/consents/{id}`** (operator) reads a consent of either kind. The stream's new `consents` topic says that one finished, and the dashboard refetches (ADR-0008).
- **The current credential keeps working** while a consent is pending, and after one fails.

### 8. The sealed grant and the schema

**A new `kind`, `oauth`.** Its sealed secret is a JSON document, `domain.OAuthGrant`:

```json
{
  "v": 1,
  "access": "…",
  "refresh": "…",
  "scope": "mail.send offline_access",
  "issuer": "https://auth.acme.internal",
  "tokenEndpoint": "https://auth.acme.internal/token",
  "revocationEndpoint": "https://auth.acme.internal/revoke",
  "clientId": "…",
  "clientSecret": "…",
  "authMethod": "none",
  "resource": "https://mailer.acme.internal/mcp",
  "redirectUri": "http://127.0.0.1:7400/api/v1/oauth/callback"
}
```

- **Everything the hub sends to the authorization server is sealed,** endpoints included. AES-GCM authenticates the whole document, so editing the database can't point the refresh token at another token endpoint. ADR-0030 §3's additional data (token id, kind, origin) binds the document to its row.
- **`Endpoint.Bearer` is `access`,** the seam ADR-0030 §6 left. ADR-0030 §4 still decides when the hub sends it.
- **`access`, `refresh` and `clientSecret`** are `domain.Secret` once opened.

**`migrations/0018_oauth_credentials.sql`** rebuilds `server_credentials`, because SQLite can't change a `CHECK`. It creates the new table, copies the rows, drops the old table and renames the new one, in the migration's transaction:

```sql
CREATE TABLE server_credentials (
  token         TEXT    PRIMARY KEY REFERENCES tokens (id),
  kind          TEXT    NOT NULL CHECK (kind IN ('bearer', 'oauth')),
  origin        TEXT    NOT NULL,
  key_id        TEXT    NOT NULL,
  sealed        BLOB    NOT NULL,
  set_at        INTEGER NOT NULL,  -- when it was set or consented to
  issuer        TEXT,              -- oauth: the authorization server, for Settings
  expires_at    INTEGER,           -- oauth: when the access token expires; NULL when the server didn't say
  refresh_at    INTEGER,           -- oauth: when the refresher refreshes next; NULL when it won't
  failed_at     INTEGER,           -- oauth: the first refresh failure since the last success
  failure       TEXT    CHECK (failure IN ('refused', 'unreachable', 'no_refresh_token')),
  failure_error TEXT,              -- refused: the authorization server's error code
  CHECK ((kind = 'oauth') = (issuer IS NOT NULL)),
  CHECK ((failed_at IS NULL) = (failure IS NULL))
) STRICT;
```

- **The plain columns** are what Settings and the refresher's schedule read without opening anything, as ADR-0030 §7's `state` is worked out. None of them is secret. To refresh, the hub uses only the sealed document.
- **The store port** gains a read of the `oauth` rows due by a time and of the earliest `refresh_at`, and `PutServerCredential` takes the new columns.
- **`domain.RefreshAt(issued, expiresIn)`** schedules a refresh 5 minutes before expiry for a token that lives over 10 minutes, and at half its life otherwise. The schedule is `NULL` when the server gave no `expires_in` or no refresh token. Then a `401` is what starts a refresh (§9).

### 9. The refresher and "needs consent again"

**`core.Refresher`** runs from `cmd`, beside `MCPWatch`. It wakes at the earliest `refresh_at`, between 1 and 30 seconds after it last woke, and whenever something calls `Trigger(token)`.

**A refresh:**

1. **One `View`:** read the row and open it. A row that doesn't open is skipped, as ADR-0030 §3 leaves it.
2. **`Refresh`,** within 10 seconds and outside any transaction. It sends `grant_type=refresh_token`, the refresh token and `resource`, and authenticates the client.
3. **One `Update`.**
   - The row must still hold the same `sealed` bytes. If a revoke, a Replace or a consent came in between, it wins and the result is dropped.
   - Seal the new access token, and the new refresh token when the server rotated it (the old one otherwise). Take the new `scope` when one is given, and set `expires_at` and `refresh_at`. Clear `failed_at`.
   - Publish `tokens` when a failure was cleared.

- **One refresh per token at a time,** under a per-token lock, so the hub never uses a rotated refresh token twice.
- **A `401` triggers one.** When a call or a sync to an MCP app with an OAuth grant gets `401`, `core` calls `Trigger` for its token, at most once every 30 seconds per token. A refresh that works then triggers `MCPWatch` for the app. A list that works counts as hearing from the app, so held calls go out (ADR-0013, ADR-0030 §6).

**Failures:**

| The authorization server                                                                                | `failure`                 | The token's row in Settings | The refresher                      |
| ------------------------------------------------------------------------------------------------------- | ------------------------- | --------------------------- | ---------------------------------- |
| answers `400` or `401` with `invalid_grant`, `invalid_client`, `unauthorized_client` or `invalid_scope` | `refused`, with the error | needs consent again         | stops for this grant               |
| gave no refresh token, and a `401` came                                                                 | `no_refresh_token`        | needs consent again         | has nothing to do                  |
| can't be reached, times out, answers `5xx` or something the hub can't read                              | `unreachable`             | couldn't refresh, retrying  | retries after 1, 2, 4 … 30 minutes |

- **"Needs consent again"** is `refused` or `no_refresh_token`. The hub writes `token.consent_lapsed`, with the actor `hub` and the detail `{ token, prefix, issuer, failure, error }`. It also publishes `tokens` and logs one `Warn`.
  - The hub keeps sending the access token until the server refuses it, since it may work until it expires.
  - Calls refused after that are `unreachable` and held (ADR-0013). A new consent (§7) releases them, unless the hold gives up first.
- **`unreachable`** writes `failed_at` once per run of failures and publishes `tokens`, so Settings shows it. A success clears it. The backoff lives in memory, so after a restart the hub retries at once.
- **A refresh that works writes no audit entry.** An hourly token would write 24 a day for each server, and nothing anyone granted has changed.

### 10. Revocation, replacing and superseding

- **A revoke deletes the grant** in the same `Update` (ADR-0030 §5). The access token, the refresh token and any client secret are all in that one row. `token.revoked`'s detail says `serverCredential: "oauth"`. That is the third "done when".
- **Then the hub asks the authorization server to revoke them,** best effort. If the server's metadata had a `revocation_endpoint`, `Revoke` posts the refresh token and then the access token (RFC 7009), within 10 seconds of the commit. A failure logs a `Warn` and changes nothing, because the revoke is already done. Without this, a refresh token from an old backup, with its key file, would still work at the authorization server.
- **A grant that is replaced gets the same treatment,** whether by a bearer token (`PUT …/server-credential`), by a new consent, or by a re-pairing that supersedes its token. The `Update` that removes the grant reads it first, and the hub opens it and calls `Revoke` after the commit.
- **Pending consents for a revoked token are dropped.** Their callbacks answer `expired`.

### 11. The API

| Route                               | Who              | Body → answer                                                           | Fails with                                                                                                                                                             |
| ----------------------------------- | ---------------- | ----------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `POST /api/v1/pairings`             | public           | the `mcp` form with `oauth` → `202` `PairingPending` or `201` `Pairing` | ADR-0025 §7's and ADR-0030's; `422` `pairing_request_invalid` for `bearer` with `oauth`; `502` `oauth_unavailable` with `reason`; `409` `consent_failed` with `reason` |
| `POST /api/v1/tokens/{id}/consents` | operator         | → `201` `Consent`                                                       | `404` `token_not_found`; `409` `not_serving_token`; `502` `mcp_unreachable` when the server can't be reached at all; `502` `oauth_unavailable` with `reason`           |
| `GET /api/v1/consents/{id}`         | operator         | → `200` `Consent`                                                       | `404` `consent_not_found`                                                                                                                                              |
| `GET /api/v1/oauth/callback`        | public (browser) | the authorization server's query → `303` to `/oauth/result`             | never a problem: every outcome is the redirect                                                                                                                         |

**`hub-api.schema.json`:**

- **`McpPairingRequest.mcp.oauth`:** `{}` or `{ consent }`, never with `bearer`. **`PairingPending`:** `{ consent: Consent }`.
- **`Consent`:** `{ id, app, token, issuer, authorizationUrl, redirectUri, expiresAt, state, reason, error }`.
  - `token` is `null` for a pairing.
  - `state` is `pending`, `done` or `failed`.
  - `reason` is `null` or one of `denied`, `refused`, `token_request_failed`, `tools_unlisted` and `expired`.
  - `error` is the authorization server's error code for `refused`, and `null` otherwise.
- **`Token.serverCredential`:**
  - `kind` gains `oauth`.
  - For `oauth` it adds `issuer`, `expiresAt` (`null` when unknown) and `refreshFailure`, which is `null` or `{ at, failure, error }`.
  - `state` gains `needs_consent`, for `refused` and `no_refresh_token`. When several apply, the first of `unreadable`, `other_origin`, `needs_consent` and `ok` wins.
- **`Problem.authorizationServer`**, on `mcp_unreachable` with the reason `authorization`.
- **`Problem.reason`:**
  - For `oauth_unavailable`: `no_metadata`, `metadata_invalid`, `no_pkce`, `no_registration`, `registration_refused` or `unreachable`.
  - For `consent_failed`: the consent's `reason`.
- **`AuditAction` `token.consent_lapsed`.** `token.credential_set`'s detail gains `issuer` for `oauth`, and `token.revoked`'s `serverCredential` may be `oauth`.
- **The stream topic `consents`.**
- **`problem-codes.json`:** `oauth_unavailable` (502), `consent_failed` (409) and `consent_not_found` (404).

### 12. The CLI: `koopla pair --mcp`

- **When the server needs authorization** and the problem has `authorizationServer`, an interactive run asks how the hub should sign in: in a browser (the default), or with a bearer token (ADR-0030 §8's prompt). Without `authorizationServer`, only the bearer prompt appears, as now.
- **`--oauth`** picks the browser without asking, for runs that aren't interactive. Together with `--bearer-stdin` it is `E-BAD-ARGUMENT`. A server that turns out not to need OAuth pairs as usual.
- **The browser step:**
  1. The CLI sends `oauth: {}`.
  2. It always prints the authorization URL to stderr, so a person on another machine can open it, and opens it with the system's opener when the run is interactive.
  3. It warns `W-CALLBACK-ADDRESS` when the consent's `redirectUri` isn't at the hub address the CLI uses. `127.0.0.1`, `localhost` and `[::1]` on the same port count as the same address. The browser may be sent somewhere the hub isn't, and the warning's try names `--public-url`.
  4. It polls every 2 seconds until it gets `201`, a failure, or `expiresAt` passes. Ctrl-C stops the wait, and the consent expires on its own.
- **`E-MCP-SIGN-IN`** (exit 1) is for `consent_failed`. Its why depends on the `reason` and ends "The code isn't spent." Its try is to run the command again.
- **`E-MCP-AUTHORIZATION`** (ADR-0030 §8) also covers `oauth_unavailable`, with its why taken from the `reason`. Its tries name `--oauth` when the problem had `authorizationServer`.
- **Output:**
  - The paired block's `credential` row says OAuth and the issuer's host, and `PairResult.mcp.credential` may be `"oauth"`.
  - `--json` keeps the authorization URL out of the result and on stderr.
  - No token or code is ever printed.
- **The kit gains a browser opener,** `cli/src/kit/browser.ts`. It runs `open` on macOS, `xdg-open` on Linux and `rundll32 url.dll,FileProtocolHandler` on Windows (`cmd /c start` would break on the URL's `&`), always with an argument array and no shell. If it fails to open, that isn't an error, because the URL is already printed.
- **No other command.** From the CLI, consenting again means pairing again (ADR-0030 §8).
- **The Designer** writes the copy as additions to `design/specs/cli-pair.md` §9 before the build: the choice, the waiting state, `E-MCP-SIGN-IN`'s rows, `W-CALLBACK-ADDRESS`, the `credential` row, the help and the snapshot list. The spec renamed the ADR's first names, `E-MCP-CONSENT` and `W-CONSENT-ADDRESS`, to the ones used here, and calls the flow a sign-in in all copy.

### 13. The dashboard

- **The credential line** (`dashboard-settings-server-credential.md` §1) shows an OAuth grant, its issuer's host and when consent was given. Its states:
  - ok
  - couldn't refresh, retrying, since `refreshFailure.at`
  - needs consent again, with the reason
  - unreadable
  - given for another address
- **Its actions** start a consent: a "sign in with OAuth" action beside "Set bearer token" when there is no credential or a bearer token, and "consent again" when there is a grant. The Designer decides the copy and which actions show in which state.
- **The consent panel** opens under the line, as the bearer panel does.
  - It sends `POST /api/v1/tokens/{id}/consents`, then shows a link to the authorization server that opens a new tab with `target="_blank" rel="noopener noreferrer"`. It uses a link, not `window.open` after the request, because browsers block windows opened after an `await`. `noopener` keeps the authorization server's page from reaching the dashboard.
  - It then waits. It refetches the consent on the `consents` topic and when the window gets focus back, and announces the outcome.
  - Cancel closes the panel, and the consent expires on its own.
- **`/oauth/result`** is a dashboard page outside the sign-in gate, because the browser that gave consent may have no session.
  - It reads only its query: `outcome` and `reason` from closed sets, and `app` matching the app id pattern. Anything else gets a generic message.
  - It calls no API. It says what happened, and to close the tab or go back to the terminal.
  - Anyone can make a link to it, so it never says more than its query.
- **Revoke's confirmation row** says the hub's OAuth access is deleted too, and that the authorization server is asked to revoke it.
- **No artboard covers any of this.** Before the build, the Designer extends `design/specs/dashboard-settings-server-credential.md` and writes `design/specs/dashboard-oauth-result.md`. Both cover states, keyboard and focus, WCAG 2.1 AA and copy, and the canvas gets a line under "Known issues in the canvas".

### 14. Out of logs, URLs and the audit log

ADR-0030 §10 holds, and:

- **The callback's query** carries the authorization code and the state. httpapi logs paths, never queries. The callback's `303` and `Referrer-Policy: no-referrer` keep them out of the result page and out of any `Referer`.
- **The authorization URL** carries the state and the PKCE challenge, not the verifier. Only the person who started the consent sees it, on the CLI's stderr or in the panel's link, and the hub never logs it. It lasts 10 minutes and works once.
- **`domain.Secret`** holds the code, the state, the verifier, both tokens and the client secret. Only `transport/oauth` and the seal call `Reveal()` on them.
- **The authorization server's bodies** are never logged. Only the `error` code is kept.
- **The audit log** records the kind, the origin and the issuer, never a value.

### 15. Tests and the "done when"

**`examples/mailer` gains `MAILER_OAUTH`.** When it is set and the mailer runs over HTTP, the mailer is also its own authorization server. It uses the TS SDK's server-side auth (`mcpAuthRouter` and `requireBearerAuth`) with an in-memory provider:

- protected resource metadata, and authorization server metadata with `S256` and a registration endpoint
- registration
- an authorize endpoint that consents at once and redirects, with no page
- a token endpoint that checks PKCE and `resource` and rotates refresh tokens
- RFC 7009 revocation

`MAILER_OAUTH_TTL` sets the access token's lifetime in seconds (default 3600). The mailer logs the kind of each token and revocation request, never a value, to the file the test reads. It forgets every grant when it restarts. Its docs say it is a test double.

**`e2e/test/mcp-oauth.test.ts`**, on processes, as ADR-0018 runs them:

1. Start the hub and the mailer with `--http`, `MAILER_OAUTH=1` and `MAILER_OAUTH_TTL=20`.
2. Run `koopla pair --mcp <url> --app mailer --code … --oauth --yes --json`.
   - Read the authorization URL from its stderr and `fetch` it without following redirects. The mailer answers `302` to the hub's callback.
   - `fetch` that: `303` to `/oauth/result?outcome=connected…`.
   - The CLI exits 0, and `mcp.credential` is `oauth`.
3. Publish `examples/shop/koopla.json`, apply `receipt-on-order` and post `shop.order.paid`. The outbox gets one receipt, and the call is `ok`. **The first "done when".**
4. Wait until the mailer's log shows a `refresh_token` grant, about 10 seconds in, then post an event. The call is `ok`, with the new token. **The second "done when", first half.**
5. Restart the mailer. The next refresh gets `invalid_grant`.
   - `GET /api/v1/tokens` shows the token with `serverCredential.state` `needs_consent`, and `refreshFailure` with `refused` and `invalid_grant`.
   - The audit log has `token.consent_lapsed`.
   - **The second half.** The dashboard tests cover how the row looks.
6. `POST /api/v1/tokens/{id}/consents` and follow its URL as in step 2. The consent is `done`, and the state is `ok`.
7. `DELETE /api/v1/tokens/{id}` and post an event.
   - The call is refused `not_serving`.
   - The mailer's log has a revocation request, and no MCP request after the revoke.
   - `token.revoked` has `serverCredential: "oauth"`.
   - **The third "done when",** with the core test that the row is gone.
8. No access token, refresh token, code or state appears in the hub's stderr, the CLI's stdout, `GET /api/v1/tokens`, the events feed or the audit export.

**Tests first, by package:**

| Package             | Tests                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `domain`            | PKCE: RFC 7636's Appendix B example; the state's and verifier's lengths. `RefreshAt` either side of 10 minutes, without `expires_in` and without a refresh token. `OAuthGrant` seals and opens; a changed `tokenEndpoint` doesn't open. `RedirectURI`: each rule of §3. `Token.serverCredential`'s `state` order                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `store/sqlite`      | The rebuild keeps every bearer row, on a database made by `0017`. The new `CHECK`s. The due rows, and the earliest `refresh_at`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `core`              | Run on SQLite with a fake clock, fixed random bytes and fakes for `AuthorizationServers` and `MCPServers`. **Pairing:** start, pending, done and repeated, each failure, a wrong code, a restart (a new `Consents`), the code expiring first, a server that needs no OAuth, the limit of 5. **Settings:** replaces a bearer, reuses a registration, registers again after the redirect URI changes. **Callback:** each `error`, the `iss` rules, an unknown state and a used one, and `tools_unlisted` revoking. **Refresher:** due, a rotated and a kept refresh token, a revoke during a refresh drops the result, one refresh at a time, each row of §9's table, the backoff, the trigger's limit, a `401` that triggers a refresh and then releases held calls. **Revoke, Replace and superseding** call `Revoke` after the commit, and a failing `Revoke` changes nothing |
| `transport/oauth`   | Against `httptest` servers on loopback. **Discovery:** from the header and from each well-known URL; a `resource` that doesn't match; no `authorization_servers`; no `S256`; no registration endpoint; an `http://` endpoint on another host. **Registration bodies** for loopback and HTTPS redirect URIs, and a returned secret. **Exchange and refresh bodies** with `resource`, for each auth method. **Revocation.** No redirects are followed, and the 10-second limit holds                                                                                                                                                                                                                                                                                                                                                                                             |
| `transport/mcp`     | The challenge on the `401` error, with and without `resource_metadata` and `scope`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `transport/httpapi` | Golden bodies for `202`, `Consent` and the problems, checked against the schema. **The callback:** every outcome's `303` location, the headers, no session needed, `GET` only. A sentinel token, code and state through every route, then searched for in the captured log, the problems and the stream                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `cmd/koopla-hub`    | `--public-url`: the default from `--listen`, and each refusal with exit 2. The refresher starts and stops with the hub                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `cli`               | `pretty`, `no-color` and `json` snapshots of §12's states, from the Designer's list: the choice, waiting, each `E-MCP-SIGN-IN`, `W-CALLBACK-ADDRESS` and the `credential` row. The browser opener's arguments on each platform                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `dashboard`         | The credential line's OAuth states. The panel: starting, waiting, done and each failure, the link's `rel`, focus and Esc. `/oauth/result` for each outcome and for an unknown query, with no API call                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `e2e`               | The steps above                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |

### 16. Delivery

**One PR, which this ADR opens.** Its commits, in order:

1. this ADR
2. the Designer's specs: the `design/specs/cli-pair.md` §9 additions, the `design/specs/dashboard-settings-server-credential.md` additions and `design/specs/dashboard-oauth-result.md`
3. the spec: the schema, README §7 and §8, the problem codes and the generated types
4. `domain`, then `store/sqlite`, then `core`
5. `transport/oauth` and `transport/mcp`, then `httpapi`, then `cmd`
6. the CLI
7. the dashboard
8. `examples/mailer`, then e2e
9. the docs

**The docs:**

- `hub/AGENTS.md`: `transport/oauth`, the refresher, `--public-url`, and the callback as the second public route
- `cli/AGENTS.md`, `dashboard/AGENTS.md`, `examples/AGENTS.md` (`MAILER_OAUTH`) and `e2e/AGENTS.md`
- the site's self-hosting page: `--public-url` in the reverse-proxy recipe, and the SSH tunnel to a loopback hub
- the site's MCP servers page: pairing with OAuth. The hub acts as the person who gave consent.

**Pointers in older ADRs,** added with this ADR: ADR-0007 §2 and §6, ADR-0025 §7, and ADR-0030 §1 and §4.

The Designer reviews the CLI and the dashboard on the PR before QA.

## Options considered

**The redirect and the hub's address**

- **The CLI catches the redirect on a loopback port of its own and passes the code to the hub,** as desktop MCP clients do. It would work with a remote hub. But only the hub can redeem the code, since it holds the registration and the verifier, so the CLI would need a new route to pass the code on. The dashboard would still need the hub's callback, and each registration would carry two redirect URIs. Rejected for one callback on the hub. A tunnel or `--public-url` covers a remote hub.
- **Taking the address from the request that starts the consent,** such as the dashboard's `Origin` or the CLI's hub URL. It needs no flag. But a registration names its redirect URIs, so each new address would mean registering again, and a reverse proxy may change what the hub sees. Rejected for one value the operator sets.
- **Refusing OAuth on a hub that doesn't listen on loopback until `--public-url` is set.** The Docker image listens on `0.0.0.0`, and the default is right for it. Rejected for a warning in the CLI and the dashboard.
- **The callback outside `/api/v1`,** at `/oauth/callback`. `/` belongs to the dashboard, and httpapi keeps its public routes in one list. Rejected.
- **A result page rendered by the hub.** It would need its own copy of the styles and tokens. Rejected for a dashboard page (§13).

**Registration**

- **Client ID Metadata Documents,** MCP's preferred method. A loopback hub has nowhere to serve one, and an HTTPS hub can't tell whether the authorization server can fetch it. Deferred: it would be a new registration kind in the grant. If hosted servers turn out to accept only CIMD, it is the next issue.
- **One shared metadata document on koopla.dev** for every loopback hub. Every hub's OAuth would depend on the project's site. Every hub would share one client identity that any program on localhost could claim. And it relies on authorization servers matching loopback ports loosely. Rejected for now.
- **Pre-registered clients,** an id and secret the operator pastes. This is for authorization servers without registration, and many of those also take a personal token, which ADR-0030 covers. Deferred.
- **One registration per authorization server, shared by grants.** There would be fewer registrations, but shared state would outlive its tokens, and a revoke couldn't delete it. Rejected for one per grant, deleted with it.

**The flow's state**

- **Pending consents in the store.** They would survive a restart. But a verifier, and maybe a client secret, would sit on disk for 10 minutes, and they would need sealing and cleanup. Rejected for memory.
- **The Go SDK's `AuthorizationCodeHandler`.** It runs the flow when a request gets `401`, blocks until a code comes back, and keeps tokens in memory. That fits a client with a person at it, not a hub that calls with nobody present and must keep tokens across restarts. Rejected for its building blocks.
- **The CLI waits on one long request.** Proxies cut requests after about a minute, and a consent can take several. Rejected for polling.
- **A new public route to poll a consent,** with the consent's id as its credential. That would be a new kind of credential. Rejected for polling the pairing route with the code.

**Refreshing**

- **Refreshing only when a call gets `401`.** Every expiry would cost a held call and its backoff. Rejected for refreshing ahead of time, with `401` as the backstop.
- **An audit entry for every refresh.** Rejected as noise (§9).
- **"Needs consent again" on any refresh failure.** An outage at the authorization server would make the operator consent again for nothing. Rejected: only a refusal does.

## Consequences

- **MCP servers that accept only OAuth can be paired** with `koopla pair --mcp`, from a browser on the hub's machine or one that reaches its `--public-url`. A server whose authorization server has no registration endpoint still can't be paired this way, unless it also takes a bearer token.
- **A loopback hub needs no setup.** A hub behind a reverse proxy needs `--public-url`.
- **The hub acts as the person who gave consent** at that server, for every rule that calls it. The docs say so, as they do for a bearer token.
- **The hub has a second public route,** the callback, guarded by a 256-bit state that works once.
- **The hub sends requests of its own** to authorization servers, through egress, to refresh tokens.
- **A refused refresh shows on the token's row** and in the audit log. Calls are held until consent is given again.
- **A revoke deletes every OAuth secret** in one `Update`, then asks the authorization server to revoke the tokens.
- **A restart loses pending consents,** never grants.
- **`server_credentials` is rebuilt** by its migration. Bearer rows are kept.
- **Spec 0.1 changes in place** (ADR-0003 §2): the pairing request and answer, `Consent`, `Token`, `Problem`, the audit actions, three problem codes and a stream topic.

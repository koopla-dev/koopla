# examples/mailer: guide for coding agents

`@koopla-examples/mailer`: a small MCP server, on the official TypeScript SDK (`@modelcontextprotocol/sdk`), whose tools `send_receipt` and `send_email` a Koopla rule can call. It sends nothing: each call is appended to an outbox file. It is the reference MCP server of the end-to-end test in [`e2e/`](../../e2e/AGENTS.md) ([ADR-0025 §9](../../docs/adr/0025-mcp-servers-as-apps-lifecycles-tools-versions-and-pairing.md#9-the-reference-servers-and-tests)). MIT, so it can be copied out of the repo.

## Commands

Run from this folder.

```sh
pnpm build                                                  # tsc to dist/; make build and make e2e also build it
pnpm test                                                   # Vitest: the config, the tools on the SDK's client, HTTP
MAILER_OUTBOX=outbox.jsonl node dist/main.js --stdio        # MCP on stdin and stdout, as the hub's --mcp-config runs it
MAILER_OUTBOX=outbox.jsonl node dist/main.js --http 7410    # streamable HTTP at http://127.0.0.1:7410/mcp
MAILER_OUTBOX=outbox.jsonl MAILER_OAUTH=1 node dist/main.js --http 7410  # the same, behind its own OAuth server
```

| Variable           | Meaning                                                                                               |
| ------------------ | ----------------------------------------------------------------------------------------------------- |
| `MAILER_OUTBOX`    | Required. The file each call is appended to, one JSON line each                                       |
| `MAILER_TOOLS`     | Comma-separated tools to serve. Default: both. A test ships a version without one this way            |
| `MAILER_BEARER`    | Over HTTP, the bearer token every request must carry; others get `401`. stdio ignores it              |
| `MAILER_REQUESTS`  | Over HTTP, the file each answered request is appended to, one JSON line each                          |
| `MAILER_OAUTH`     | `1` or `true`: over HTTP, it is also its own OAuth 2.1 authorization server (below). stdio ignores it |
| `MAILER_OAUTH_TTL` | With `MAILER_OAUTH`, how long an access token lasts, in whole seconds. Default: 3600                  |

A missing `MAILER_OUTBOX`, an unknown tool, a `MAILER_BEARER` with spaces, a `MAILER_OAUTH` other than `1`, `true`, `0`, `false` or empty, a `MAILER_OAUTH_TTL` that isn't a whole number from 1, `MAILER_BEARER` and `MAILER_OAUTH` together (a server takes one kind of credential), or a wrong command line stops it at start with exit 2 and a line on stderr saying why.

### `MAILER_OAUTH`: a test double, not an authorization server to copy

With `MAILER_OAUTH`, the mailer stands in for a hosted MCP server that takes only OAuth, so the end-to-end test can drive the hub's sign-in ([ADR-0034 §15](../../docs/adr/0034-mcp-oauth-discovery-registration-callback-and-refresh.md#15-tests-and-the-done-when)). It uses the SDK's `mcpAuthRouter` and `requireBearerAuth` with an in-memory provider (`src/oauth.ts`). It consents for anyone who asks, at once, with no page.

- **Issuer** `http://127.0.0.1:<port>/`. The SDK refuses `http://` issuers except on `localhost` and `127.0.0.1`, so no `MCP_DANGEROUSLY_ALLOW_INSECURE_ISSUER_URL` is needed.
- **Metadata:** protected resource metadata (RFC 9728) at `/.well-known/oauth-protected-resource/mcp`, whose `resource` is exactly the `/mcp` URL it prints. Authorization server metadata (RFC 8414) at `/.well-known/oauth-authorization-server`: `S256`, `/register`, `/revoke`, scopes `mail` and `offline_access`, public clients only (`none`), and `authorization_response_iss_parameter_supported`.
- **`/mcp`** without a live access token answers `401` with `WWW-Authenticate: Bearer error="invalid_token", …, resource_metadata="<that metadata URL>"`.
- **`/register`** (RFC 7591) takes `https://` or loopback `http://` redirect URIs, and registers every client as public, with no secret. The registration is encoded in the `client_id`, so it outlives a restart.
- **`/authorize`** answers `302` to the redirect URI with `code`, `state` and `iss`. It wants `resource` to be the `/mcp` URL (else `error=invalid_target`) and only known scopes (else `invalid_scope`).
- **`/token`** checks PKCE (S256 only), the code's client and redirect URI, and that `resource` is the `/mcp` URL (else `invalid_target`). It issues a `Bearer` access token for `MAILER_OAUTH_TTL` seconds and a refresh token. A refresh rotates the refresh token: the old one gets `invalid_grant`. A code works once.
- **`/revoke`** (RFC 7009) answers `200`. A refresh token takes its grant's access tokens with it; an access token goes alone.
- **In memory only.** A restart forgets every code, grant and token: the next refresh gets `invalid_grant`, and a new consent works with the same `client_id`.

## Layout

| File              | Job                                                                                        |
| ----------------- | ------------------------------------------------------------------------------------------ |
| `src/main.ts`     | Reads the config, serves over stdio or HTTP, and stops on SIGTERM, SIGINT or stdin closing |
| `src/config.ts`   | The command line and the environment, checked: `ConfigError` says what is wrong            |
| `src/tools.ts`    | `createMailer`: an `McpServer` with the chosen tools, their Zod input schemas and hints    |
| `src/outbox.ts`   | Appends one JSON line per call                                                             |
| `src/http.ts`     | Streamable HTTP at `/mcp` on 127.0.0.1, stateless: a fresh server per POST                 |
| `src/oauth.ts`    | `MAILER_OAUTH`: the in-memory authorization server and its routes, on the SDK's handlers   |
| `src/requests.ts` | Appends one JSON line per answered HTTP request, never a token                             |

## Contracts the end-to-end test relies on

Change one of these and update `e2e/test/mcp.test.ts` in the same PR (ADR-0025 §9):

- `send_receipt` takes `to` (an email), `order`, `amount` (a number) and `currency`, and `send_email` takes `to` (an email), `subject` and `body`. Every field is required. Neither tool is read-only or idempotent.
- Each call that passes validation appends `{ "tool", "arguments", "meta", "at" }` as one line to `MAILER_OUTBOX`, before it answers. `meta` is the request's `_meta["dev.koopla/call"]`, or `null`. Invalid arguments write nothing.
- `MAILER_TOOLS=send_email` serves `send_email` alone.
- With `MAILER_BEARER`, every HTTP request without `Authorization: Bearer <that token>` gets `401` with `WWW-Authenticate: Bearer` ([ADR-0030 §11](../../docs/adr/0030-mcp-server-credentials-bearer-tokens-sealed-storage-and-revocation.md#11-tests-and-the-done-when)). `e2e/test/mcp-auth.test.ts` relies on it.
- With `MAILER_REQUESTS`, each HTTP request it answers appends `{ "method", "path", "status", "bearer", "at" }`, where `bearer` is `none`, `ok` or `wrong`, never the token.
- With `MAILER_OAUTH` (see above; `e2e/test/mcp-oauth.test.ts` relies on it), `bearer` is `ok` for a live access token, and `POST /token` and `POST /revoke` lines also carry `oauth`, never a token, code or state: `authorization_code`, `refresh_token` or `unsupported` for a token request, and `revoke refresh_token`, `revoke access_token` or `revoke unknown` for a revocation, by what the token was when it came. For example `{"method":"POST","path":"/token","status":200,"bearer":"none","oauth":"refresh_token","at":"…"}`; after a restart the same refresh logs status `400`. Revoking a refresh token takes its access tokens with it, so the hub's next revocation of the access token logs `revoke unknown`.
- `--stdio` writes only MCP to stdout, and logs to stderr. `--http <port>` serves `http://127.0.0.1:<port>/mcp` and prints one line to stderr with that URL once it listens. GET and DELETE on `/mcp` answer `405`.

## Boundaries

- It is an MCP server, not a Koopla app: it doesn't use `@koopla/sdk` or have a `koopla.json`. The hub reads its tools as actions, and `koopla pair --mcp` pairs it (ADR-0025 §7). It never imports anything from this repo.
- It has no AI and asks the client for none: no sampling, no elicitation.
- stdout is the stdio transport's. Log only to stderr.

## Designs

None: it has no UI. `koopla dev` and the dashboard show it as the sample `mailer`.

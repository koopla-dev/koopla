# examples/mailer: guide for coding agents

`@koopla-examples/mailer`: a small MCP server, on the official TypeScript SDK (`@modelcontextprotocol/sdk`), whose tools `send_receipt` and `send_email` a Koopla rule can call. It sends nothing: each call is appended to an outbox file. It is the reference MCP server of the end-to-end test in [`e2e/`](../../e2e/AGENTS.md) ([ADR-0025 §9](../../docs/adr/0025-mcp-servers-as-apps-lifecycles-tools-versions-and-pairing.md#9-the-reference-servers-and-tests)). MIT, so it can be copied out of the repo.

## Commands

Run from this folder.

```sh
pnpm build                                                  # tsc to dist/; make build and make e2e also build it
pnpm test                                                   # Vitest: the config, the tools on the SDK's client, HTTP
MAILER_OUTBOX=outbox.jsonl node dist/main.js --stdio        # MCP on stdin and stdout, as the hub's --mcp-config runs it
MAILER_OUTBOX=outbox.jsonl node dist/main.js --http 7410    # streamable HTTP at http://127.0.0.1:7410/mcp
```

| Variable          | Meaning                                                                                    |
| ----------------- | ------------------------------------------------------------------------------------------ |
| `MAILER_OUTBOX`   | Required. The file each call is appended to, one JSON line each                            |
| `MAILER_TOOLS`    | Comma-separated tools to serve. Default: both. A test ships a version without one this way |
| `MAILER_BEARER`   | Over HTTP, the bearer token every request must carry; others get `401`. stdio ignores it   |
| `MAILER_REQUESTS` | Over HTTP, the file each answered request is appended to, one JSON line each               |

A missing `MAILER_OUTBOX`, an unknown tool, a `MAILER_BEARER` with spaces or a wrong command line stops it at start with exit 2 and a line on stderr saying why.

## Layout

| File              | Job                                                                                        |
| ----------------- | ------------------------------------------------------------------------------------------ |
| `src/main.ts`     | Reads the config, serves over stdio or HTTP, and stops on SIGTERM, SIGINT or stdin closing |
| `src/config.ts`   | The command line and the environment, checked: `ConfigError` says what is wrong            |
| `src/tools.ts`    | `createMailer`: an `McpServer` with the chosen tools, their Zod input schemas and hints    |
| `src/outbox.ts`   | Appends one JSON line per call                                                             |
| `src/http.ts`     | Streamable HTTP at `/mcp` on 127.0.0.1, stateless: a fresh server per POST                 |
| `src/requests.ts` | Appends one JSON line per answered HTTP request, never the token                           |

## Contracts the end-to-end test relies on

Change one of these and update `e2e/test/mcp.test.ts` in the same PR (ADR-0025 §9):

- `send_receipt` takes `to` (an email), `order`, `amount` (a number) and `currency`, and `send_email` takes `to` (an email), `subject` and `body`. Every field is required. Neither tool is read-only or idempotent.
- Each call that passes validation appends `{ "tool", "arguments", "meta", "at" }` as one line to `MAILER_OUTBOX`, before it answers. `meta` is the request's `_meta["dev.koopla/call"]`, or `null`. Invalid arguments write nothing.
- `MAILER_TOOLS=send_email` serves `send_email` alone.
- With `MAILER_BEARER`, every HTTP request without `Authorization: Bearer <that token>` gets `401` with `WWW-Authenticate: Bearer` ([ADR-0030 §11](../../docs/adr/0030-mcp-server-credentials-bearer-tokens-sealed-storage-and-revocation.md#11-tests-and-the-done-when)). `e2e/test/mcp-auth.test.ts` relies on it.
- With `MAILER_REQUESTS`, each HTTP request it answers appends `{ "method", "path", "status", "bearer", "at" }`, where `bearer` is `none`, `ok` or `wrong`, never the token.
- `--stdio` writes only MCP to stdout, and logs to stderr. `--http <port>` serves `http://127.0.0.1:<port>/mcp` and prints one line to stderr with that URL once it listens. GET and DELETE on `/mcp` answer `405`.

## Boundaries

- It is an MCP server, not a Koopla app: it doesn't use `@koopla/sdk` or have a `koopla.json`. The hub reads its tools as actions, and `koopla pair --mcp` pairs it (ADR-0025 §7). It never imports anything from this repo.
- It has no AI and asks the client for none: no sampling, no elicitation.
- stdout is the stdio transport's. Log only to stderr.

## Designs

None: it has no UI. `koopla dev` and the dashboard show it as the sample `mailer`.

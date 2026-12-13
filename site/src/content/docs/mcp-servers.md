---
title: MCP servers
description: An MCP server joins a hub as an app whose tools are its actions. Rules call them like any other action, and no AI decides what runs.
---

The hub lists the server's tools, turns each into an action with its schemas, and publishes them as the app's manifest. A rule then names an action, such as `mailer.send_receipt`, and the hub calls the tool with MCP's `tools/call`. The server needs no SDK and writes no manifest.

An MCP app publishes no events, so rules can call its tools but never start from it. A server that needs a static bearer token joins with one; servers that accept only OAuth can't join yet.

## Two ways in

|                      | Streamable HTTP                                       | stdio                                                      |
| -------------------- | ----------------------------------------------------- | ---------------------------------------------------------- |
| Added by             | anyone with a pairing code: `koopla pair --mcp <url>` | the operator, in the hub's MCP config                      |
| Runs                 | wherever you run it. The hub connects to its URL      | as a program the hub starts and keeps running, on its host |
| Receives calls while | its app token is active                               | the hub's config declares it                               |
| Stop it              | revoke its token in **Settings › Pairing and tokens** | remove it from the config and restart the hub              |

## HTTP servers

Create a pairing code in the dashboard, then pair the server by its address. Run this in any folder: it reads and writes no files.

```console
$ npx koopla pair --mcp https://mailer.acme.internal/mcp
  Pair an MCP server with a hub

› Hub address (found one running on localhost:7400) http://localhost:7400
› App id (from mailer.acme.internal) mailer
› Pairing code (Settings › Pairing in the dashboard) KPL-7Q4-M2X
✓ Code accepted · single use, now spent
✓ Published mailer@1.0.0  2 actions from 2 tools
✓ No rules use mailer yet

  ✓ mailer is paired with hub.local
    server      https://mailer.acme.internal/mcp
    scopes      actions:serve
    dashboard   http://localhost:7400/apps/mailer

The hub checks mailer's tools every 30 seconds and publishes each change.
```

- **The app id** is asked for, and `--app` answers. Its default is the first part of the server's host name, when that is a valid app id other than `localhost`, `mcp`, `api` or `www`.
- **The hub connects, not your machine.** It lists the tools from where it runs, in the pairing itself. If it can't, the pairing fails with [`E-MCP-UNREACHABLE`](/docs/errors/mcp-unreachable/) and the code isn't spent.
- **`http://` addresses** work only on the hub's own machine, unless the hub runs with `--allow-http-apps`.
- **The token** holds only `actions:serve`, and its secret is never shown: the server never calls the hub. It is how the hub grants calls, and it is listed in Settings, where revoking it stops the calls and the syncs.

Pairing again with a new code moves the app to a new address. It also revokes the app's older tokens, so the app has one.

### Servers that need a bearer token

When the server answers the hub with `401` or `403`, `koopla pair` asks for its token in a terminal, without showing what you type. The code isn't spent while it asks:

```console
› Pairing code (Settings › Pairing in the dashboard) KPL-7Q4-M2X
  mailer.acme.internal needs a bearer token. The code isn't spent.
› Bearer token (nothing shows as you type) entered
✓ Code accepted · single use, now spent
```

In scripts and CI, pipe it in with `--bearer-stdin`:

```console
$ printf %s "$MCP_TOKEN" | npx koopla pair --mcp https://mailer.acme.internal/mcp --app mailer --code KPL-7Q4-M2X --bearer-stdin
```

- **The hub checks it first.** It lists the tools with the token, and stores it only when that works. A refused token is asked for again; a run that can't ask fails with [`E-MCP-AUTHORIZATION`](/docs/errors/mcp-authorization/).
- **It is sealed** under the hub's [sealing key](/docs/self-hosting/#the-sealing-key), never shown again, and sent only to the address it was given for, as `Authorization: Bearer`.
- **To change it,** use **Set bearer token** or **Replace bearer token** under the app's token in **Settings › Pairing and tokens**, or pair again. Calls held while the server refused the old token go out once the new one works.
- **Revoking the token** deletes the bearer token with it, and the hub sends the server nothing more.
- **Over plain `http://`** to a hub on another machine, `koopla pair` warns that the token crosses the network unencrypted.

### Servers that need a sign-in

Some hosted servers take no bearer token, only an OAuth sign-in. When the server's `401` names an authorization server the hub can use, `koopla pair` asks how the hub should sign in. Yes, the default, signs in with a browser; no asks for a bearer token as above:

```console
› Pairing code (Settings › Pairing in the dashboard) KPL-7Q4-M2X
  mailer.acme.internal needs a sign-in at auth.acme.internal, or a bearer
  token. The code isn't spent.
› Sign in with a browser? (Y/n) yes
  Opening the sign-in page in your browser. If nothing opens, go to:
  https://auth.acme.internal/authorize?response_type=code&client_id=c_19f2…
✓ Signed in at auth.acme.internal
✓ Code accepted · single use, now spent
```

In scripts and CI, `--oauth` picks the browser without asking. The address is printed on its own line, so it can be opened on any machine:

```console
$ npx koopla pair --mcp https://mailer.acme.internal/mcp --app mailer --code KPL-7Q4-M2X --oauth
```

- **The hub is the one signed in.** It registers itself at the authorization server as `Koopla hub (<name>)`, and after the sign-in the browser goes back to the hub, not to your machine. The hub then lists the tools with its new access, and pairs the server. Every rule that calls the server acts as the person who signed in.
- **The browser must reach the hub.** By default the hub sends it to `http://127.0.0.1:7400`, which works from a browser on the hub's machine. From another machine, tunnel to it, or give a hub behind a proxy its address with `--public-url` ([Self-hosting](/docs/self-hosting/#signing-in-to-mcp-servers)). `koopla pair` warns with [`W-CALLBACK-ADDRESS`](/docs/errors/callback-address/) when the two differ.
- **The sign-in lasts 10 minutes,** and Ctrl-C only stops `koopla pair` waiting: a sign-in finished later still pairs the server. A sign-in that is denied or doesn't finish fails with [`E-MCP-SIGN-IN`](/docs/errors/mcp-sign-in/), and the code isn't spent.
- **The grant is sealed** under the [sealing key](/docs/self-hosting/#the-sealing-key), as a bearer token is, and the hub refreshes its access token before it expires, with nobody present.
- **When a refresh is refused,** Settings says "Sign in again" under the app's token, and the calls the server refuses are held. Its **Sign in again** button starts a new sign-in, which releases them. **Sign in with OAuth** there also switches a server from a bearer token.
- **Revoking the token** deletes the grant, and the hub asks the authorization server to revoke it too.
- **The hub needs** an authorization server that offers PKCE with `S256` and lets clients register themselves. Without them the pairing fails with [`E-MCP-AUTHORIZATION`](/docs/errors/mcp-authorization/); use a bearer token if the server takes one.

## Stdio servers

A stdio server is a program the hub runs on its own host, as its own user. That is a bigger grant than registering an address, so only the operator adds one, in a file the hub reads when it starts. No token or pairing code can add one.

The file uses the `mcpServers` format that MCP hosts share, so a block copied from another host works:

```json title="mcp.json"
{
  "mcpServers": {
    "mailer": {
      "command": "node",
      "args": ["/opt/mailer/dist/main.js", "--stdio"],
      "env": { "MAILER_OUTBOX": "/var/lib/mailer/outbox.jsonl" },
      "cwd": "/opt/mailer"
    }
  }
}
```

```console
$ koopla-hub --mcp-config mcp.json
```

- **Each key is the app id.** `command` is required. `args`, `env` and `cwd`, which defaults to the file's folder, are optional. Any other field, a `url`, or a key that isn't an app id stops the hub at start with exit code 2, naming the entry.
- **The command runs directly,** with no shell. It gets only the hub's `PATH`, `HOME`, `USER`, `LOGNAME`, `SHELL`, `TERM`, `TMPDIR`, `LANG` and `LC_ALL`, plus the entry's `env`. Nothing else from the hub's environment reaches it.
- **One process per server,** started with the hub and kept running. Every call shares it. When it exits, the hub restarts it after 1 second, then 2, 4 and so on up to 60. On shutdown the hub closes its input, then sends SIGTERM, then SIGKILL.
- **Its standard error is its log.** The hub logs each line at debug level, and the last lines when the server exits on its own.
- **The file is read once.** Restart the hub to change it. Removing an entry stops the hub from running or calling that server, and keeps the app's history.

The hub's Docker image has no Node or Python. To run stdio servers, run the hub binary where their programs run, or build an image on top of the hub's.

## How tools become actions

[Spec §7](/spec/0.1/#mcp-servers) has the full rules, and these are the parts you see:

- **Names become `snake_case`:** `sendReceipt` becomes `send_receipt`, `search-docs` becomes `search_docs`, `files.read` becomes `files_read`.
- **Schemas move into the manifest.** A tool's `inputSchema` becomes the action's `input`. Its `outputSchema` becomes the `output`, and a tool without one answers its content, as `{ "content": [ … ] }`.
- **`idempotent`** is `true` when the tool's `readOnlyHint` or `idempotentHint` annotation is. The hub then retries a call that may have run.
- **A tool that can't become an action is skipped,** and the others go ahead. Pairing warns with [`W-MCP-TOOL-SKIPPED`](/docs/errors/mcp-tool-skipped/) and the reason, such as a name that starts with a digit or two tools whose names become the same.
- **A `pattern` the spec can't match portably is dropped,** with [`W-MCP-PATTERN-DROPPED`](/docs/errors/mcp-pattern-dropped/). The server still checks it, so a value it refuses fails at the server.

## Versions and syncs

A tool list has no version that says what broke, so the hub picks each version:

| The change from the current version                  | Next version |
| ---------------------------------------------------- | ------------ |
| None: the first list                                 | `1.0.0`      |
| At least one breaking change, such as a removed tool | next major   |
| Only safe changes, such as a new tool                | next minor   |
| Only what isn't compared, such as a description      | next patch   |

The hub lists the tools again every 30 seconds, when the server sends `notifications/tools/list_changed`, when it starts or answers again after a failure, and when a call names a tool the hub doesn't know. A list that gives a different manifest is published as the next version. A list that fails publishes nothing: a server that can't be reached hasn't lost its tools.

A new version goes through the same contract check as any app's. **A removed tool is a major version, and pauses every rule that calls it** ([Contracts](/docs/contracts/)).

To sync now, from a deploy script for example, the operator calls the hub's API:

```console
$ curl -X POST -H "Authorization: Bearer $KOOPLA_OPERATOR_TOKEN" http://localhost:7400/api/v1/apps/mailer/sync
```

It answers whether a new version was `published` or the tools were `unchanged`, the tools skipped, and the rules a new version paused.

## Wiring a tool with a rule

A rule calls a tool like any action. The map builds the tool's arguments from the event's payload:

```yaml title="rules/receipt-on-order.yaml" check="rule"
rule: receipt-on-order
on: shop.order.paid
call: mailer.send_receipt
map:
  to: $.customer.email
  order: $.order.id
  amount: $.total
  currency: $.currency
```

## Calls and answers

The hub sends `tools/call` with the action's tool name and the call's input as `arguments`. It adds `_meta["dev.koopla/call"]`, which holds the call's `id`, `attempt`, `rule` and `event`, so a server can de-duplicate on the id.

| The server                            | The call                                                                 |
| ------------------------------------- | ------------------------------------------------------------------------ |
| returns a result                      | succeeds, and its result is checked against the action's `output`        |
| returns a result with `isError: true` | fails with code -32603 and the first text as its message, and is retried |
| answers a JSON-RPC error              | fails with that error. -32700, -32600, -32601 and -32602 aren't retried  |
| can't be reached                      | waits until the server answers again, as for any app                     |

Arguments the server's schema refuses come back as `isError: true`, as MCP defines it. Retries, the offline hold, pauses and replay work as for any app. Calls to MCP servers aren't signed: a server has no way to check a signature.

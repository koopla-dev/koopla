# ADR-0025: MCP servers as apps: two lifecycles, tools as actions, versions from the tool list, and pairing

- **Status:** Accepted
- **Date:** 2026-12-07
- **Issue:** BORG-414

## Context

BORG-414 lets a rule call an MCP server's tools, with no AI deciding what runs. Its scope:

- connect an MCP server, over stdio or streamable HTTP, as an app whose tools are its actions
- translate each tool's input schema into the manifest, and keep the manifest in sync when the server's tool list changes
- contract checks, retries, replay and audit work as they do for any other app
- `koopla pair` accepts an MCP server's address

It is done when a rule calls a tool on a reference MCP server end to end, and when a removed tool shows up as a breaking change and pauses the rule.

**What is already fixed elsewhere:**

- **Spec §2 and §7.** A manifest's `transport` may be `{ "kind": "mcp", "url" }`. "The hub reads the server's tools as actions." An `mcp` app publishes no events. "MCP apps are called through MCP's own `tools/call`, not through these messages." The fixtures `manifests/valid/mcp-server.json` and `manifests/invalid/mcp-with-events.json` pin both.
- **[ADR-0003](0003-spec-layout-versioning-and-consumption.md), Consequences:** "the MCP adapter (P2)" moves `$defs` into `schemas`, rewrites the `$ref`s and drops `$schema`. It "decides whether to drop or rewrite" patterns that aren't portable.
- **[ADR-0007 §7](0007-hub-authentication-pairing-tokens-and-scopes.md#7-revocation):** the hub calls only an app with an active `actions:serve` token, and "P2's MCP apps (BORG-414) settle how they are allowed calls".
- **[ADR-0009 §4](0009-hub-calls-to-apps.md#4-the-caller-port-and-the-json-rpc-adapter):** callers are kept by transport kind, "BORG-414 adds `mcp`". The adapter checks the protocol and `core` checks the contract.
- **[ADR-0013](0013-delivery-retries-idempotency-and-the-offline-queue.md):** retries, the offline hold and "hearing from the app again". **[ADR-0024](0024-replay-runs-selection-rule-versions-and-audit.md):** replay keeps the call id.
- **[ADR-0016](0016-koopla-pair-finding-the-hub-contract-check-and-the-token.md):** how `pair` finds the hub, exchanges the code and prints the result.
- **[ADR-0020](0020-compatibility-checker-findings-and-rule-use.md) and [ADR-0022 §3](0022-auto-pause-paused-queue-and-pinning.md#3-which-rules-a-change-pauses):** the shared publish step compares the new version with the previous one and pauses exactly the rules a breaking change affects. Removing an action is breaking.
- **[ADR-0019](0019-audit-log-hash-chain-verify-export-and-webhook.md):** `contract.published` and `app.paired`.

**The MCP protocol has two generations live.** The current revision, 2026-07-28, is stateless: no `initialize` handshake and no `Mcp-Session-Id`. Change notifications come over a `subscriptions/listen` stream. Revisions 2025-11-25 and earlier have `initialize`, sessions over HTTP and a GET stream. A client has to handle both, because servers built on older SDKs stay in use. Under every revision, tool names are 1 to 128 characters from `A-Za-z0-9_-.`. A tool's `inputSchema` is a JSON Schema object, 2020-12 unless `$schema` says otherwise. `outputSchema` and `structuredContent` are optional. A tool that fails answers with `isError: true`, and a protocol problem answers with a JSON-RPC error. `annotations` hold hints such as `readOnlyHint` and `idempotentHint`, and `tools/list` pages by `cursor`. A server with `tools.listChanged` sends `notifications/tools/list_changed`. Over stdio, messages are newline-delimited JSON and `stderr` is the server's log. The client shuts the server down by closing its stdin, then sending SIGTERM, then SIGKILL, and restarts it when it exits unexpectedly.

**The artboards:**

- **Settings** lists "Mailer (MCP)" with an app token `kpl_live_c1a8…` that holds only `actions:serve`.
- **Overview** and **Apps** show an `mcp` app as "mcp server", "MCP tools, read-only wiring". `features/apps/format.ts` already does this.
- **`koopla dev`** shows `mailer · mcp · 1.0.0 · MCP tools · online` with `send_receipt` and `send_email`.
- **Changelog:** "Point the hub at an MCP server and its tools become actions you can wire with rules."
- **Dashboard** gives the sample `mailer` an event, `reply.received`. That contradicts spec §2, and the spec wins (sample data).

This ADR decides:

- the two lifecycles, and who may add each kind of server
- how tools become actions
- how tool-list changes are noticed and turned into manifest versions
- how calls map to `tools/call`
- how `koopla pair` pairs a server
- which reference servers the tests use

**Not decided here:** MCP servers that need authorization (BORG-486, decided in [ADR-0030](0030-mcp-server-credentials-bearer-tokens-sealed-storage-and-revocation.md)), resources and prompts, and MCP servers as event sources. In 0.1 an `mcp` app has no events.

## Decision

### 1. What changes, by package

```text
spec/
├── README.md               §2: mcp's url is optional (§2); §7 gains "MCP servers" (§3, §6)
├── manifest.schema.json    mcpTransport: url optional
├── hub-api.schema.json     PairingRequest's mcp form, Pairing.mcp, McpSync, the new problems (§7, §8)
├── mcptools/               new, Go only, pure: a tool list → actions and schemas (§3)
└── fixtures/mcp/           new: tool lists and what they become (§3)

hub/internal/
├── domain/                 MCPTool (alias), MCPServer (a config entry), NextVersion (§5), CanReceiveCalls for mcp (§6)
├── core/                   MCP: Pair, Sync; the MCPServers port; MCPWatch, the loop that syncs (§4, §7)
└── transport/mcp/          new: core.Caller and core.MCPServers for mcp apps, on the official Go SDK, and ReadConfig (§2, §6)
hub/cmd/koopla-hub/         --mcp-config <file>; runs MCPWatch beside the dispatcher (§2, §4)

cli/                        koopla pair --mcp <url> (§7)
examples/mailer/            new: the reference MCP server, on the official TypeScript SDK (§9)
e2e/                        test/mcp.test.ts: the "done when" (§9)
```

- **One new Go dependency:** `github.com/modelcontextprotocol/go-sdk`, the official SDK (MIT and Apache-2.0, both fine under the hub's AGPL). Only `transport/mcp` imports it, which depguard enforces, as with gnata in `spec/mapping`. The SDK speaks every revision above and negotiates which one, so the hub never parses MCP itself. The build pins v1.9.0, the latest 1.x release when this was written. Checked against it:
  - **Negotiation.** `Client.Connect` tries 2026-07-28's stateless `server/discover` first and falls back to a 2025-11-25 `initialize` session when the server refuses it. A server built on the Go SDK speaks 2026-07-28 with `StreamableHTTPOptions.Stateless` and makes clients fall back without it, which is how the tests choose a revision (§9).
  - **Notifications.** With `ClientOptions.ToolListChangedHandler` set, a 2026-07-28 connection opens one `subscriptions/listen` stream when the server advertises `tools.listChanged`, and a 2025-11-25 session gets `list_changed` on its GET stream. The SDK doesn't open a listen stream again once it ends, and a 2025-11-25 server's restart ends the session, so the 30-second list (§4) is the net under both.
  - **HTTP.** `StreamableClientTransport.HTTPClient` takes egress's client. Unless that client sets `CheckRedirect`, the SDK follows same-origin redirects, so the adapter sets it. The SDK's errors give an HTTP status only in their text, so the adapter reads the status of each POST in its own `http.RoundTripper`. Under 2026-07-28 a server answers `-32601` with HTTP `404` and `-32602` with `400`, with the JSON-RPC error as the body (SEP-2575). That is still the server's answer, not an unreachable one (§6).
  - **stdio.** `CommandTransport` closes stdin, then sends SIGTERM and SIGKILL `TerminateDuration` apart, as §2 says, but it calls `Wait` only from `Close`, so an exit the hub didn't ask for has no status to log, and its `StdoutPipe` would let `Wait` close stdout before the last answer is read. The adapter starts the process itself, with `os.Pipe` files, connects through `IOTransport`, and stops it in §2's order.
  - **Lists.** `ClientSession.ListTools` keeps a 2026-07-28 page the server marks with `ttlMs` until that time passes or `list_changed` arrives, and there is no option to skip it.
- **`core` can't import `spec/mcptools`** (depguard), so `domain` aliases its `Tool` as `domain.MCPTool`, as it does for `compat`'s report.
- **No new table.** An MCP app is an app with manifests, as any other. Its grant is a token (§2), and the stdio servers live in the hub's config, not the database.

### 2. Two transports, two lifecycles

|                                 | Streamable HTTP                                                                                                                                                  | stdio                                                                                                           |
| ------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| Added by                        | anyone with a pairing code: `koopla pair --mcp <url>` (§7)                                                                                                       | the operator, in the hub's MCP config: `koopla-hub --mcp-config <file>`                                         |
| Manifest `transport`            | `{ "kind": "mcp", "url": "https://…" }`                                                                                                                          | `{ "kind": "mcp" }`: the hub runs the server from its config, under the app's id                                |
| May receive calls while         | it has an active app token with `actions:serve`, as any app. The pairing makes one (§7)                                                                          | the config the hub started with declares it                                                                     |
| Connection                      | one SDK client per app, made on first need and kept. No process                                                                                                  | one child process per app, started when the hub starts and kept running. Every call to the app shares it        |
| When it fails                   | the next sync or call connects again                                                                                                                             | an exit restarts it after 1 s, 2 s, 4 s and so on, up to 60 s. The delay resets once a process has run for 60 s |
| Hub shutdown                    | the client closes. The SDK ends a legacy session                                                                                                                 | close stdin, wait 5 s, SIGTERM, wait 5 s, SIGKILL                                                               |
| Calls while it can't be reached | `unreachable`, so ADR-0013's offline hold takes them                                                                                                             | the same                                                                                                        |
| Presence and changes            | the 30-second list (§4)                                                                                                                                          | the same, and every (re)start                                                                                   |
| Outbound rules                  | `transport/egress`'s client, as for `http` apps: `https://` anywhere, `http://` on loopback unless `--allow-http-apps`, never link-local, no redirects, no proxy | none: nothing leaves the host                                                                                   |

**Why the operator alone adds stdio servers.** A stdio server is a program the hub runs, as the hub's user, on the hub's host. Running a program is a bigger grant than registering an app, so it is declared where only the person who runs the hub can write: a file the hub reads at start. No route, token or pairing code can add or change one. A code holder can point the hub at a URL, which egress already limits, and can't make it run anything.

**The MCP config** follows the `mcpServers` format that MCP hosts share, so a block copied from one works:

```json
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

- **Each key is the app id,** so it must match the app id pattern. `command` is required. `args`, `env` (string values) and `cwd` (default: the file's folder) are optional. Any other field, an entry with `url`, or a key that isn't an app id stops the hub at start, with exit 2 and the entry named. HTTP servers are paired, never configured, so each kind has one way in.
- **The file is read by `transport/mcp`'s `ReadConfig`,** since the format is MCP hosts', and `cmd` turns its `*domain.MCPConfigError` into exit 2. `domain.MCPServer` holds an entry and `Check` holds its rules.
- **The file is read once, at start.** A change needs a restart. Reloading on SIGHUP can come when someone needs it.
- **The command runs directly,** with no shell. Its environment is the hub's `PATH`, `HOME`, `USER`, `LOGNAME`, `SHELL`, `TERM`, `TMPDIR`, `LANG` and `LC_ALL` (on Windows: `APPDATA`, `HOMEDRIVE`, `HOMEPATH`, `LOCALAPPDATA`, `PATH`, `PROCESSOR_ARCHITECTURE`, `SYSTEMDRIVE`, `SYSTEMROOT`, `TEMP`, `USERNAME` and `USERPROFILE`), close to the set the official TypeScript SDK passes by default, plus the entry's `env`. Nothing else from the hub's environment reaches the server.
- **Removing an entry** means the hub doesn't run that server from its next start. The app and its versions stay, as every app's do (ADR-0005). Its calls are refused with `not_serving`, as a revoked token's are, and nothing syncs it.
- **`stderr`** is the server's log. Each line goes to `slog` at `Debug` with the app id, cut to 1 KiB. The last 50 lines are kept, and an exit the hub didn't ask for logs them at `Warn` with the exit status, so a crash explains itself.
- **On Windows,** which has no SIGTERM, the hub ends the process 5 s after it closes stdin. CI runs on Linux only until P4 (ADR-0001 §5).
- **The published Docker image** has no Node or Python. A stdio server needs the hub to run where the program can, such as the binary on the host or an image built on ours. The self-hosting docs say so.

**Why one long-lived process, not one per call.** Starting `npx` or `uvx` takes seconds, a large share of a call's 10-second timeout. Servers also keep state between calls. MCP lets requests share one connection by id, and the dispatcher already bounds how many run at once to its 8 workers.

### 3. Tools become actions (`spec/mcptools`, spec §7)

How a tool becomes an action is contract. People write rules against the action names, and the fixtures need one reference. So it lives in `spec`, Go only and pure, like `compat` (ADR-0020). Its fixtures are in `spec/fixtures/mcp/`. The TypeScript runner checks only their form until a TypeScript reader needs them.

```go
package mcptools

// Tool is one entry of a tools/list result, as the server sent it.
type Tool struct {
	Name         string
	Title        string // the tool's title, or annotations.title
	Description  string
	InputSchema  json.RawMessage
	OutputSchema json.RawMessage // nil when absent
	ReadOnly     bool            // annotations.readOnlyHint
	Idempotent   bool            // annotations.idempotentHint
}

// ParseTools reads a tools/list result's tools, as MCP writes them. An error wraps ErrNotToolList.
func ParseTools(data []byte) ([]Tool, error)

type Translation struct {
	Actions map[string]json.RawMessage // action name → the manifest's action object
	Schemas map[string]json.RawMessage // into the manifest's schemas
	Tools   map[string]string          // action name → tool name
	Skipped []Skip                     // tools that are not actions, and why, by tool, then code
	Relaxed []Relaxed                  // patterns dropped from a kept tool (§3.3), by tool, then at
}

type Skip struct{ Tool string; Code Code; Message string }    // Code: one of Codes()
type Relaxed struct{ Tool, At, Message string }               // At: where the pattern was in the manifest

// Translate is pure and deterministic: the same list, in any order, gives the same Translation.
func Translate(tools []Tool) Translation

// ActionName writes a tool name as an action name (§3.1), or false.
func ActionName(tool string) (string, bool)

// Manifest is §3.5's manifest, compact with sorted members; url "" leaves it out (stdio).
func (t Translation) Manifest(app, version, url string) ([]byte, error)
```

`Code` holds `mcptools`' own codes (`name_invalid`, `name_collision`, `keyword_unsupported`, `schema_name_invalid`) and the checker's that a tool's schemas can break (`schema`, `unresolved_ref`, `input_not_object`, `pattern_not_portable`). `Codes()` lists them, as `McpSync`'s enum does. To walk schemas, `mcptools` uses `validate.WalkSchema`, which the checker's own §5 checks use, so the two read subschemas alike.

**3.1 Names.** `ActionName(tool)` writes a tool name in `snake_case`:

1. Put `_` between a lower-case letter or digit and the upper-case letter after it, and before the last capital of a run of capitals followed by a lower-case letter.
2. Lower-case it.
3. Replace each run of characters outside `a-z0-9` with one `_`, and trim `_` from both ends.

| Tool           | Action         |
| -------------- | -------------- |
| `send_receipt` | `send_receipt` |
| `sendReceipt`  | `send_receipt` |
| `search-docs`  | `search_docs`  |
| `files.read`   | `files_read`   |
| `HTTPGet`      | `http_get`     |
| `get__item`    | `get_item`     |

A tool is skipped with `name_invalid` when the result is empty, starts with a digit, or is longer than 64 characters. Two tools that give the same action are both skipped with `name_collision`, whatever their order. So every kept action names exactly one tool, and the list alone gives the way back.

**3.2 Schemas.** Each tool's schemas are normalised, then the action is checked:

- **`$schema` is dropped** at the root. A draft-07 schema is read as 2020-12 after the `definitions` move below. A keyword whose meaning differs between the two (`items` as an array, `additionalItems`, `dependencies`) skips the tool with `keyword_unsupported`, whatever the schema's `$schema` says.
- **Shared definitions move into `schemas`.** Each root `$defs` or `definitions` entry becomes `<action>_<name>`, with every character outside `[A-Za-z0-9_]` written as `_`. A `$ref` to the root (`#`) moves the input to `<action>_input`, or the output to `<action>_output`. A `$ref` to any other place in the same schema, such as `#/properties/address`, which zod-to-json-schema writes for a reused schema, copies that subschema to `<action>_<its pointer's segments joined by _>`. Every `$ref` is rewritten to its `#/schemas/…` name, and one that names nothing in the tool's schema skips the tool with `unresolved_ref`. A name that is longer than 64 characters, or taken, skips the tool with `schema_name_invalid`. A name is taken when two schemas of the tool that differ would have it, or another tool makes it too, which skips both, whatever their order. An input and an output that define the same name alike, as Pydantic writes them, share it.
- **Anything the spec refuses skips the tool,** with the checker's own code and location: a remote or relative-file `$ref`, `$id`, `$anchor`, `$dynamicRef`, `$dynamicAnchor`, or an input that doesn't only accept objects.
- **The result is checked with `validate.Manifest`,** as part of the whole document. An action that still fails skips its tool, with the checker's problems. The hub never publishes a manifest its own checker refuses.

**3.3 Patterns that aren't portable** (README §5, such as the lookaheads zod writes for `z.email()`):

- A `pattern` the checker refuses is **dropped**, and listed in `Relaxed` with its tool, location and the checker's message. The location is where the pattern was in the manifest the hub publishes, such as `/schemas/sign_up_Handle/pattern`.
- A `patternProperties` key the checker refuses **skips the tool** (`pattern_not_portable`). Dropping that entry would hand its properties to `additionalProperties` and change what the schema accepts in either direction.
- **Why drop and not skip.** The server still checks its own pattern, so a value the hub lets through fails there. MCP says a tool's input validation errors are tool execution errors, and the official SDKs answer them so: a result with `isError: true` (the TypeScript SDK's text is `MCP error -32602: …`, the Go SDK's `validating "arguments": …`). So the call is `app_error` and retried as any `isError` is (§6), and fails each attempt the same way, which shows on Events. The hub doesn't parse the text for a code: a server that answers a JSON-RPC `-32602` instead gets it never retried, as §6's table says. Skipping would hide common tools, written by the official SDK's own schema library, over a check the server makes anyway. The manifest then accepts more than the server does at that field. A later change to a dropped pattern isn't seen, and the sync result says so.

**3.4 The action:**

| Manifest field | From the tool                                                                                                   |
| -------------- | --------------------------------------------------------------------------------------------------------------- |
| `description`  | `description`, or `title` when it has none. Left out when both are empty                                        |
| `input`        | `inputSchema`, normalised                                                                                       |
| `output`       | `outputSchema`, normalised, when the tool has one. Otherwise `#/schemas/ToolContent`, which §6 says it is       |
| `idempotent`   | `true` when `readOnlyHint` or `idempotentHint` is `true`. A read-only tool changes nothing, so it can run twice |
| `timeoutMs`    | left out: the hub's default, 10 seconds. MCP has no per-tool timeout                                            |

`ToolContent` is in `schemas` only when some action uses it: `{ "type": "object", "required": ["content"], "properties": { "content": { "type": "array", "items": { "type": "object" } } } }`.

**MCP says annotations are untrusted unless the server is.** Here a person paired the server or configured it, which is the trust an `http` app's own `idempotent` gets. An annotation that lies makes a retry run twice, as a lying manifest would.

**3.5 The manifest** the hub builds:

```json
{
  "koopla": "0.1",
  "app": "mailer",
  "version": "1.0.0",
  "transport": { "kind": "mcp", "url": "http://127.0.0.1:4101/mcp" },
  "actions": { "send_email": { … }, "send_receipt": { … } },
  "schemas": { "ToolContent": { … } }
}
```

There is no `events` and no `group`. A group can be added to the pairing request later, when the dashboard needs it. The server's own `serverInfo` name and version are not used (§5).

**3.6 Fixtures.** Each case in `spec/fixtures/mcp/` is `{ "description", "tools": [ … ], "actions", "schemas", "skipped", "relaxed" }`, with `tools` as a `tools/list` result would hold them. `mcp/` holds its cases itself, with no `valid` or `invalid` inside, since a skipped tool is an outcome, not an invalid document. `skipped` is `[{ tool, code }]` and `relaxed` is `[{ tool, at }]`: the fixtures leave messages out, as `compat/` leaves out reasons. The cases cover each row of §3.1's table, both collisions (names and schema names), `$defs`, `definitions`, a pointer `$ref`, `$ref: "#"`, draft-07, a remote `$ref`, a dropped pattern, a refused `patternProperties`, `outputSchema` with and without, each annotation, and an empty list. `mcp/docs-search.json` translates to the actions and schemas of `manifests/valid/mcp-server.json`, and `mcp/mailer.json`'s `send_email` to those of `manifests/valid/mcp-stdio.json`, so the two fixture sets agree.

The Go runner's subject for them is `Subject.MCP func(tools []byte) (MCPResult, error)`, where `MCPResult` holds the manifest's `actions` and `schemas` as JSON and the `[]mcptools.Skip` and `[]mcptools.Relaxed`. The checker's subject is `mcptools.Translate`, and the hub's is its sync path (§9).

### 4. Noticing that the tool list changed

**A sync** lists the server's tools, translates them, and publishes a new version when the result differs:

1. List every page of `tools/list`, following `nextCursor`. A list that takes more than 10 seconds, 20 pages or 1,000 tools fails.
2. `mcptools.Translate`, then build the manifest (§3.5).
3. Compare it with the app's current manifest, without `version`, as canonical JSON (ADR-0005 §2). The same means nothing to publish.
4. If it differs, publish it as the hub through the shared publish step, with the version §5 picks inside the step's `Update`. That step compares the versions, stores the app's check, and pauses the rules a breaking change affects (ADR-0022 §3). So a removed tool is a removed action, which is breaking, and every rule that calls it pauses. That is the second "done when".
5. Either way, the app is seen: a successful list is the hub hearing from the app (ADR-0005 §2, ADR-0013 §5). An unchanged sync writes `LastSeen` as a heartbeat does, and releases an offline hold.

**What starts a sync:**

| Trigger                                                                                    | Why                                                                                     |
| ------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------- |
| A stdio process has started and connected, or an HTTP server answers again after a failure | A restart or a redeploy is when tools change                                            |
| `notifications/tools/list_changed`, through the SDK's handler, 1 second after the last one | The server says so. A burst becomes one sync                                            |
| Every 30 seconds                                                                           | Presence, as an SDK's heartbeat gives it, and a net under notifications that never come |
| A call names an action the adapter's latest list doesn't have (§6)                         | The list moved before a notification arrived                                            |
| `POST /api/v1/apps/{app}/sync`, by the operator (§8)                                       | A script, a deploy hook or a test needs it now                                          |

- **`core.MCPWatch`** runs them, beside the dispatcher, from `cmd`. Every 30 seconds it reads the apps it watches: every app whose current manifest is `mcp` and that may receive calls (§2), plus every app the config declares that the hub doesn't have yet. It runs their syncs, at most 4 at a time. `transport/mcp` reports notifications and connections through an `OnChange(app)` callback that `cmd` wires to `MCPWatch.Trigger`.
- **One sync per app at a time.** A trigger during a sync runs one more after it, not one each.
- **A failed list never publishes.** A server that can't be reached hasn't lost its tools. Only a list that succeeds makes a version, and a list that succeeds empty removes every action. The failure is logged once per app until a list succeeds again, and presence ages out on its own after 90 seconds.
- **A first sync makes the app.** For a configured stdio server the hub hasn't seen, it publishes version 1.0.0 as the hub. For a paired one, the pairing is the first sync (§7).
- **The 30-second list is cheap:** one request per app, which is what the SDK's heartbeat costs an `http` app. The hub asks for no cache, but the SDK keeps a 2026-07-28 list for the `ttlMs` its server gives (§1), so a server that sets one is listed again only after it. `cacheScope` is ignored in v0.1.

### 5. Versions

The hub picks each version, because a server's tool list carries none that follows README §6. `serverInfo.version` is the server's release and says nothing about breaking changes.

```go
// NextVersion is the version for a changed document: after highest, the
// highest version the app has stored, by what report, its comparison with
// the current version, finds. With no highest it is 1.0.0. It is pure.
func NextVersion(highest *Version, report CompatReport) Version
```

| The change from the current version                                      | Next version, from the highest stored |
| ------------------------------------------------------------------------ | ------------------------------------- |
| none: the app's first manifest                                           | `1.0.0`                               |
| at least one breaking finding, used by a rule or not                     | major + 1: `2.0.0`                    |
| at least one safe finding, and no breaking one                           | minor + 1: `1.1.0`                    |
| no finding, but the document differs: a description, `idempotent`, a URL | patch + 1: `1.0.1`                    |

- **From the highest stored version, not the current one,** so the hub never meets `version_conflict`, even when someone made an older version current by hand. Prerelease and build parts of the highest are dropped before the bump.
- **`report` is `domain.CompareContracts(current, next)`,** the comparison the publish step makes. So the version and the pauses can't disagree, and a removed tool is always a new major version.
- **It is chosen inside the publish step's `Update`,** from what that transaction reads, so two syncs can't pick the same number.
- **The operator may still publish an `mcp` manifest by hand,** as conformance does with `mcp-server.json`. The next sync then compares against it and goes on from the highest version.

**Audit.** A sync that stores a version writes `contract.published` with the actor `hub`, as ADR-0022 §9 extends it (`breaking`, `findings`), and the `rule.paused` its pauses make. A sync that changes nothing writes no entry.

### 6. Calls

> A paired server with a server credential gets `Authorization: Bearer` on every request, and a `401` or `403` is `unreachable` with that status ([ADR-0030 §6](0030-mcp-server-credentials-bearer-tokens-sealed-storage-and-revocation.md#6-presenting-it-endpoint-the-adapter-and-egress)).

`transport/mcp` is `core.Caller` for `mcp`. `core.Calls` doesn't change, except where its step 3 checks who may receive calls:

- **A paired app** (`mcp` with a `url`) needs an active `actions:serve` token, as an `http` app does (`domain.CanReceiveCalls`).
- **A stdio app** (`mcp` with no `url`) skips the token check. Its grant is the config, which only the adapter knows. The adapter refuses an app it doesn't run with an error wrapping `domain.ErrNotServing`, which `core` records as `refused` with `not_serving`, as it maps `ErrURLNotAllowed` (ADR-0009 §4).

**The request** is `tools/call` with:

- `name`: the tool, from `Translation.Tools` of the adapter's latest list
- `arguments`: the call's `params`
- `_meta["dev.koopla/call"]`: `{ "id", "attempt", "rule", "event" }`, with `rule` and `event` left out when empty. A server can de-duplicate on `id`, as spec §7 says apps should

An action that isn't in the adapter's latest list gets `Answer.Error` `-32601` without sending anything, and triggers a sync. The hub's deadline is the action's timeout, as for any call. When it passes, the SDK cancels the request the way the server's revision says: `notifications/cancelled` for a 2025-11-25 session, and abandoning the HTTP request under 2026-07-28. The Go SDK's own stateless server (v1.9.0) doesn't cancel the tool then, so a tool may run on after the hub has recorded `timeout`, as an `http` app's may.

**The answer:**

| The server                                         | `Answer` or error                                                                                                                                   | Outcome                                                          |
| -------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------- |
| returns a result without `isError`                 | `Result`: `structuredContent` when the tool has an `outputSchema`, otherwise `{ "content": [ … ] }`. `core` checks it against the output, as always | `ok` or `output_invalid`                                         |
| returns a result with `isError: true`              | `Error`: code `-32603`, `message` the first text content (at most 1 KiB) or "the tool failed", `data` the `content`                                 | `app_error`, retried                                             |
| answers a JSON-RPC error, with any HTTP status     | `Error` as it came                                                                                                                                  | `app_error`; -32700, -32600, -32601 and -32602 are never retried |
| can't be reached, or answers HTTP other than `2xx` | `*domain.UnreachableError`, with the status when there was one                                                                                      | `unreachable`                                                    |
| (stdio) isn't running when the call starts         | `*domain.UnreachableError`: nothing was sent                                                                                                        | `unreachable`                                                    |
| (stdio) exits after the request was written        | `*domain.BadResponseError`, reason "the server exited before it answered"                                                                           | `bad_response`: retried only when `idempotent`                   |
| answers something the SDK can't read               | `*domain.BadResponseError`                                                                                                                          | `bad_response`                                                   |

- **`isError` is an app error,** as an `http` app's `-32603`, "the action failed inside the app". Spec §7's table already retries it, and the outcome list stays closed. Arguments the server's schema refuses come this way too, since MCP makes input validation a tool error (§3.3).
- **A JSON-RPC error is the server's answer whatever its HTTP status,** since 2026-07-28 sends `-32601` with `404` and `-32602` with `400`. Only a status without one is `unreachable`.
- **A `2xx` whose result the SDK can't read is `bad_response`,** as is an SSE stream that breaks after the server took the call: the request reached the server, as when a stdio server exits mid-call.
- **A process that exits mid-call is `bad_response`, not `unreachable`.** The request reached the server, and the tool may have run, or may be why it exited. So it is retried only when the action is idempotent, which is spec §7's rule for "a body that isn't a JSON-RPC response". Retrying it always could run a non-idempotent tool twice, or crash the server again on every attempt.
- **`Answer.Body`,** which the call log keeps as the response, is the `tools/call` result as JSON, or the error. `HTTPStatus` is 0.
- **No signatures.** Spec §7's Standard Webhooks signatures are for `http` apps, which verify them. An MCP server has no way to, and stdio never leaves the host.
- **Retries, the offline hold, pauses, pins and replay** work unchanged: they act on deliveries and call records, which don't know the transport. A replay sends the same `id` in `_meta`.

### 7. Pairing an MCP server

> The `mcp` form takes an optional `bearer`. Re-pairing supersedes the app's older tokens, and `mcp_unreachable` carries a `reason` (`authorization`, `authorization_refused`, …) ([ADR-0030 §5](0030-mcp-server-credentials-bearer-tokens-sealed-storage-and-revocation.md#5-revocation-re-pairing-and-rotation), [ADR-0030 §6](0030-mcp-server-credentials-bearer-tokens-sealed-storage-and-revocation.md#6-presenting-it-endpoint-the-adapter-and-egress)).
>
> The `mcp` form also takes `oauth`: it starts a consent and answers `202` until the OAuth callback pairs the server ([ADR-0034 §6](0034-mcp-oauth-discovery-registration-callback-and-refresh.md#6-pairing-a-server-that-needs-oauth)).

**The request.** `PairingRequest` becomes one of:

```json
{ "code": "KPL-7Q4-M2X", "manifest": { … } }
{ "code": "KPL-7Q4-M2X", "mcp": { "app": "mailer", "url": "https://mailer.acme.internal/mcp" } }
```

`mcp.app` is an app id, and `mcp.url` follows the manifest's `url`. A request that breaks the schema answers `422` `pairing_request_invalid` with its `problems`.

**In the hub,** `MCP.Pair` runs. It shares `Access`'s count of failed attempts, so the two forms count wrong codes together (ADR-0007 §4):

1. **Check the code first,** in one `View`: it exists, hasn't expired or been used, and grants `actions:serve`. Its problems are the usual ones, counted as failed attempts as now (ADR-0007 §4). Checking first means a client without a valid code can't make the hub connect anywhere. An app the MCP config declares answers `409` `app_managed`: it is the operator's, and its transport is the config's.
2. **List the tools,** outside any transaction, through `core.MCPServers` with a 10-second limit. A failure answers `502` `mcp_unreachable`. Its `detail` says why: no connection, TLS, a timeout, not an MCP server, an egress refusal, or that the server needs authorization (`401` or `403`, BORG-486). The code isn't spent, and it doesn't count as a failed attempt, because the code was good.
3. **One `Update`:** check the code again, then run the publish step with §5's version (§4 steps 2 to 4, with the new token's app as the actor). Create the app's token with exactly `["actions:serve"]`, spend the code, and write `contract.published` and `app.paired`, as `Pair` does.
4. **Answer `201`** with a `Pairing` that has no `secret` and has `mcp`, a `McpSync` (§8).

**The token holds no secret anyone has.** The hub draws one, stores its hash as for every token, and never returns it. Nothing presents it: the server never calls the hub. It exists because a token is how the hub grants calls (ADR-0007 §7), and it is what Settings lists, as on the board ("Mailer (MCP)", `actions:serve`). Revoking it there stops the calls and the syncs, from the next one. Since nothing presents it, the hub counts each sync and each call it sends under it as a use, written at most once a minute as for any token, so Settings shows "Last used" as for an app that connects, and an operator isn't invited to revoke a token that looks unused. Pairing again makes a new token and syncs, which moves the app to a new URL when the URL changed. That change alone is a patch version (§5).

**`koopla pair --mcp <url>`** pairs a server with the hub `pair` finds (ADR-0016 §2), and the same `--hub` and `--code`:

- **It reads no `koopla.json` and writes no file:** no `.env.local`, since no secret comes back, and no `.gitignore`. So it runs in any folder.
- **It asks "App id",** answered by `--app`. The default is the URL host's first label when that is an app id and isn't `localhost`, `mcp`, `api` or `www`. For `https://mailer.acme.internal/mcp` that is `mailer`. Otherwise there is no default.
- **The address** must be an `http:` or `https:` URL. Anything else is `E-BAD-ARGUMENT`, and its try says that stdio servers go in the hub's MCP config. `W-PLAIN-HTTP` doesn't apply: no token comes back.
- **It prints** the code line, `Published mailer@1.0.0  2 actions from 2 tools`, a warning line for each skipped tool and each relaxed pattern with its reason, the rules line as today, and the paired block with `scopes actions:serve`. There is no token line. The closing line says the hub keeps the tools in sync. The engineer drafts the copy in `design/specs/cli-pair.md`'s voice as its new "MCP servers" section, and the Designer reviews it on the PR.
- **`PairResult`** gains `mcp` (`tools`, `skipped`, `relaxed`). `env_file` and `gitignore` are `null`.
- **New errors:** `E-MCP-UNREACHABLE` (exit 1, `why` from the problem's `detail`, with tries to check the address from where the hub runs and, for `http://` on another host, `--allow-http-apps`) and `E-APP-MANAGED` (exit 1). Each gets its catalogue row, its class and its snapshots (ADR-0006 §5). A paused rule is `E-RULES-INCOMPATIBLE`, as for any app.

### 8. The API

> `PUT /api/v1/tokens/{id}/server-credential` sets or replaces an MCP server's bearer token, and `Token.serverCredential` shows it without its value ([ADR-0030 §7](0030-mcp-server-credentials-bearer-tokens-sealed-storage-and-revocation.md#7-the-api)).

| Route                          | Who      | Body → answer              | Fails with                                                                                                                                            |
| ------------------------------ | -------- | -------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| `POST /api/v1/pairings`        | public   | the `mcp` form → `Pairing` | §7's, and the existing ones                                                                                                                           |
| `POST /api/v1/apps/{app}/sync` | operator | → `McpSync`                | `404` `app_not_found`; `409` `not_mcp` when its transport isn't `mcp`; `409` `not_serving` when the hub may not call it (§2); `502` `mcp_unreachable` |

`hub-api.schema.json`:

- **`McpSync`:** `{ app, outcome: "published" | "unchanged", version, previous, tools, skipped: [{ tool, code, message }], relaxed: [{ tool, at, message }], rules }`. `previous` is `null` for a first version, and `version` itself when unchanged. `tools` counts the server's tools, `skipped`'s `code` is one of `mcptools.Codes()`, and `rules` is an `AppRules`, which lists what the publish paused.
- **`PairingRequest`** is the `oneOf` of §7: `ManifestPairingRequest` or `McpPairingRequest`. **`Pairing`'s** `secret` is present only for the `manifest` form, and `mcp` only for the `mcp` form.
- **Problems:** `pairing_request_invalid` (`422`), `app_managed` (`409`), `not_mcp` (`409`), `not_serving` (`409`) and `mcp_unreachable` (`502`), in README §8's tables. `not_serving` is the call refusal's reason (ADR-0009 §4) as a problem: a sync of an app whose token was revoked, or a stdio app the config no longer declares, lists nothing.
- **`App`** doesn't change. `transport.url` is already optional, so a stdio app has none, and presence reads the syncs' `LastSeen`.
- **The stream:** a sync that publishes sends what a publish sends (`apps`, `audit`, `rules` when it paused). An unchanged one sends `apps` only when presence flips, as a heartbeat does.

### 9. The reference servers, and tests

**In the hub's Go tests, the reference is the official Go SDK's own server** (`mcp.NewServer`):

- over streamable HTTP with `httptest` and the SDK's handler, stateless (`StreamableHTTPOptions.Stateless`) for 2026-07-28 and stateful for a 2025-11-25 session (§1), so both are covered
- over stdio, with the test binary started again as the server (`TestMain` and an environment variable, the standard library's pattern)

`Server.RemoveTools` sends `list_changed`, so the tests drive every trigger in §4 without a hand-written fake.

**In `e2e`, the reference is `examples/mailer`,** a small MCP server on the official TypeScript SDK. The tests then cross languages, a Go client against a TypeScript server, which is how the hub meets servers in use.

- **Tools:** `send_receipt` (`to`, `order`, `amount`, `currency`) and `send_email` (`to`, `subject`, `body`), as the artboards' Mailer has. It sends nothing: each call appends a JSON line to `MAILER_OUTBOX`, which the test reads.
- **`MAILER_TOOLS`** (default: both) says which tools it registers, so the test can ship a version without one.
- **It runs** as `node dist/main.js --stdio`, or with `--http <port>` serving `/mcp`.
- MIT like the other examples, with its own `AGENTS.md`.

**Why not `@modelcontextprotocol/server-everything`.** Its tool list is fixed and changes between releases, so a contract test can't remove one tool on demand. Some of its tools ask the client for an LLM sampling call, which is a poor example for a product with no AI at runtime.

**`e2e/test/mcp.test.ts`**, on processes, as ADR-0018 runs them:

1. Start the hub with `--mcp-config`, declaring `mailer-local`, the mailer over stdio. Wait until `GET /api/v1/apps/mailer-local` has two actions and is online.
2. Start the mailer with `--http`. Run `koopla pair --mcp http://127.0.0.1:<port>/mcp --app mailer --code … --yes --json`: it publishes `mailer@1.0.0` with 2 actions.
3. Publish `examples/shop/koopla.json` as the operator, and apply two rules: `receipt-on-order` (`shop.order.paid` → `mailer.send_receipt`) and `receipt-on-order-local`, the same to `mailer-local`.
4. Post a `shop.order.paid` event as the operator. Each outbox gets one receipt, and each call record is `ok`. **The first "done when".**
5. Restart the HTTP mailer with `MAILER_TOOLS=send_email`, then `POST /api/v1/apps/mailer/sync`. `mailer` is at `2.0.0`, published by this sync or by the 30-second list just before it, and `GET /api/v1/rules/state` shows `receipt-on-order` paused by it. Post another event: its delivery to `mailer` is `paused` and that outbox doesn't grow, while `mailer-local` gets it. **The second "done when".**
6. `koopla audit verify` passes, and the log has `contract.published` by the hub for `mailer@2.0.0` and `rule.paused`.

**Tests first, by package:**

| Package             | Tests                                                                                                                                                                                                                                                                                                                                                                                                                            |
| ------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `spec/mcptools`     | Every `fixtures/mcp/` case through the runner. `ActionName` on §3.1's table and its refusals. `Translate` is the same for any order of the list                                                                                                                                                                                                                                                                                  |
| `domain`            | `NextVersion` on each row of §5, from a highest version that isn't current, and with a prerelease. `CanReceiveCalls` for both kinds of `mcp` app                                                                                                                                                                                                                                                                                 |
| `transport/mcp`     | Against the Go SDK server, both transports: each row of §6's answer table, `_meta`, the deadline cancelling, an unknown action. stdio: restart backoff and its reset, shutdown in order, the env allowlist, `stderr` kept and logged on exit, a crash mid-call. HTTP: egress refusals, no redirects, `401`                                                                                                                       |
| `core`              | On SQLite with a fake clock and fake `MCPServers`: a sync publishes, doesn't publish an unchanged list, never publishes on a failed list, and marks the app seen. A removed tool pauses the rule that calls it. One sync per app at a time. `MCP.Pair`: the code is checked before listing, `mcp_unreachable` leaves the code active, the token holds `actions:serve` only, `app_managed`. A revoked token stops syncs and calls |
| `transport/httpapi` | Both pairing forms, the sync route and every new problem, with golden bodies checked against the schema                                                                                                                                                                                                                                                                                                                          |
| `cmd/koopla-hub`    | The config: a valid file, each refusal with exit 2, and the flag reaching the adapter                                                                                                                                                                                                                                                                                                                                            |
| `conformance`       | The `mcp` kind's subject is the hub's sync path: each case's tools are served by a Go SDK server, which answers `tools/list` from a middleware because `AddTool` refuses some of the cases' tools, such as an input that isn't an object. The server is paired through the API and synced, and the manifest is read back from `GET /api/v1/apps/{app}/manifests/{version}`. depguard lets these tests and `cmd`'s import the SDK |
| `cli`               | `pretty`, `no-color` and `json` snapshots of `pair --mcp`: a first pairing, a skipped tool, a relaxed pattern, a paused rule, each new error                                                                                                                                                                                                                                                                                     |
| `e2e`               | §9's steps                                                                                                                                                                                                                                                                                                                                                                                                                       |

### 10. Delivery

One PR, which this ADR opens. Its commits, in order: this ADR; the spec (schema, README §2, §7 and §8, `mcptools`, the fixtures, the generated types); `domain`; `transport/mcp`; `core`; `httpapi`; `cmd`; conformance; the CLI with the `cli-pair.md` section; `examples/mailer`; e2e; the docs.

- **The docs:** `AGENTS.md` (the packages table, `examples/mailer`), `hub/AGENTS.md`, `spec/AGENTS.md`, `cli/AGENTS.md`, `examples/AGENTS.md`, `e2e/AGENTS.md`, and `CONTRIBUTING.md` if `make e2e` builds the mailer.
- **Pointers in older ADRs:** ADR-0001 §2 (`transport/mcp` and its depguard rule), ADR-0003's Consequences (patterns: dropped, §3.3), ADR-0007 §7 (how MCP apps are allowed calls: §2), ADR-0009 §1 and §4, and ADR-0016 §4 (the `mcp` form).
- **No dashboard change.** Overview, Apps and ⌘K already show `mcp` apps, and Settings lists the MCP app's token as any app token. The Designer checks those screens with a paired server, and reviews the `pair --mcp` output on the PR before QA.

## Options considered

**Running stdio servers**

- **A CLI bridge,** `koopla mcp bridge -- <command>`, that serves a stdio server as streamable HTTP on loopback. The hub would only ever be a network client, but every server would need a second long-running process that someone keeps alive, and only a hub on the same machine could reach it. That is the P4 local daemon's job, which can take it over then. Rejected for now.
- **The command in the pairing request or an API route.** Anyone with a code or a token could run programs on the hub's host. Rejected.
- **The command in the manifest.** A manifest is contract, any publisher could make the hub run programs, and `args` and `env` often hold keys, which spec §2 keeps out of manifests. Rejected.
- **A process per call.** Too slow for `npx` and `uvx`, and loses the server's state. Rejected (§2).
- **stdio only from P4.** The issue's scope names it. Rejected.

**The MCP client**

- **Our own client.** It would have to speak two generations of the protocol (stateless with `subscriptions/listen`, and `initialize` with sessions and a GET stream), SSE and cancellation, and keep up with each new revision. Rejected for the official SDK, kept to one package.
- **A community Go SDK.** It follows the spec's revisions less closely. Rejected.

**Where the translation lives**

- **In `transport/mcp`.** Action names are what people write rules against, and the fixtures need a reference that isn't an adapter. Rejected.
- **In `domain`.** Pure contract logic for Go alone already lives in `spec` (`compat`). Rejected.
- **Storing the action-to-tool map per version.** The translation is a pure function of the list, and collisions are skipped, so the list gives the way back. Rejected as storage nobody needs.

**Versions**

- **The server's `serverInfo.version`.** It doesn't follow §6, so a breaking change could arrive as a patch. Rejected.
- **Asking a person for each version.** Nobody is there when `list_changed` arrives at 3 a.m. Rejected.
- **A content hash as the version.** It isn't semver, and the boards show `1.0.0`. Rejected.

**Patterns that aren't portable**

- **Skipping the tool.** Honest about the contract, but it hides common tools over a check the server makes anyway. Rejected (§3.3).
- **Rewriting them into the portable syntax.** Lookarounds and backreferences have no general rewrite. Rejected.

**Noticing changes**

- **Notifications only.** Over HTTP, delivery is best effort and older servers differ, so a change could go unseen. Rejected.
- **Polling only.** A change would take up to 30 seconds to pause a rule. Rejected. Both together cost one request per app every 30 seconds, which is also the heartbeat.
- **No sync route.** The e2e would wait on a timer, and a deploy script couldn't say "now". Rejected for one operator route.

**Allowing calls**

- **An "MCP connection" record with its own on and off switch.** A new concept, route and screen, when a token is already how the hub grants calls and Settings already shows MCP tokens. Rejected for HTTP. For stdio, the config is the switch.
- **Re-creating a stdio app's token at each start.** A revoke would last until the next restart. Rejected: the config is its grant.

**Pairing**

- **The CLI connects to the server and builds the manifest.** There would be a second translator in TypeScript, and the CLI's view of the network isn't the hub's (a hub in Docker). Rejected: the hub lists the tools.
- **A positional address,** `koopla pair <url>`. It reads like `--hub`, so a hub's address could be paired as a server. Rejected for `--mcp <url>`. The Designer may rename the flag in the spec, before the build.
- **Returning the token's secret.** Nothing would use it, and an unused secret is only something to leak. Rejected.

**Answers**

- **A new outcome for `isError`.** The outcome list is closed, and `app_error` with `-32603` already means "the action failed inside the app". Rejected.
- **`unreachable` for a stdio exit mid-call.** It is always retried, so it could run a non-idempotent tool twice. Rejected (§6).

## Consequences

- **An MCP server is an app.** Rules call its tools, and contract checks, pauses, pins, retries, the offline hold, replay and the audit log work unchanged, because they act on manifests, deliveries and call records.
- **The hub picks MCP apps' versions,** so a removed tool is always a major version and always pauses the rules that call it.
- **The hub runs programs,** but only those its operator lists in a file on its host. A server that needs a runtime the image lacks needs the hub to run elsewhere.
- **The hub sends one `tools/list` per MCP app every 30 seconds.**
- **Spec 0.1 changes in place** (ADR-0003 §2): `mcp`'s `url` becomes optional, so `manifests/invalid/transport-mcp-url-missing.json` becomes `manifests/valid/mcp-stdio.json`. §7 gains "MCP servers", and `fixtures/mcp/` is new.
- **An MCP app's manifest may accept more than the server does** at a dropped pattern, and the sync result says where.
- **New dependency:** the official MCP Go SDK and what it brings, reachable only from `transport/mcp`.
- **Servers that need authorization can't join yet.** BORG-486 adds them.
- **ADR-0007 §7's open question is settled:** a paired MCP app is allowed calls by its token, and a stdio app by the hub's config.

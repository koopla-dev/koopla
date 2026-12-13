# ADR-0016: koopla pair: finding the hub, the contract check and saving the token

- **Status:** Accepted
- **Date:** 2026-12-06
- **Issue:** BORG-401

## Context

BORG-401 builds `koopla pair`, which connects an app to a hub with a one-time code. It looks for a hub on localhost and in `KOOPLA_HUB` before asking, trades the code for a token, publishes the manifest, checks it against the rules that use the app, saves the token to `.env.local`, makes sure `.gitignore` covers it, and prints the granted scopes and the app's dashboard link. It is done when it matches the "koopla pair" session (`design/source/CliPair.dc.html`) and the unreachable-hub error on "koopla --help and errors" (`design/source/CliHelp.dc.html`).

**What is already fixed elsewhere:**

- **[ADR-0006](0006-cli-structure-output-kit-and-errors.md)**: the command is one `defineCommand` that prints through the kit's blocks and asks through prompts answerable by flags. `E-HUB-UNREACHABLE` exits 3. A `hub/` folder beside `commands/` holds the hub client, the only code that turns a network failure into `HubUnreachableError` and a hub problem into a `CliError` (§1, §5).
- **[ADR-0007](0007-hub-authentication-pairing-tokens-and-scopes.md)**: `POST /api/v1/pairings` takes `{ code, manifest }` and, in one transaction, spends the code, publishes the manifest and creates the token. An invalid manifest or a version conflict doesn't spend the code. Re-pairing adds a token, and older tokens stay valid until revoked (§4). `POST /api/v1/pairings` is the only public route, and an unauthenticated client learns nothing but that a Koopla hub is there (§6, §9). This issue moves the pairing bodies into `spec/` (§12).
- **[ADR-0010 §5](0010-events-and-rules.md#5-the-apply-time-check)**: `domain.CheckRule` checks a rule against the contracts of its two apps.
- **[ADR-0011 §3](0011-js-sdk-public-api.md#3-configuration)**: the SDK reads `KOOPLA_HUB` (default `http://localhost:7400`), `KOOPLA_TOKEN` and `KOOPLA_APP_URL` from the environment and never reads `.env` files. `pair` must apply `KOOPLA_APP_URL` to `transport.url` as the SDK does, or the next `connect()` gets `version_conflict`.
- **[ADR-0014](0014-koopla-init-finders-schemas-and-re-runs.md)**: `manifest/file.ts` reads and checks `koopla.json`, and `Host` runs programs through `exec`.

This ADR decides what those leave open:

- the order in which `pair` looks for a hub, what it asks, and its timeouts
- how the contract check against the rules that use the app runs, and what a failed check does
- how the token is written to `.env.local` and `.gitignore`: creating or appending, re-pairing, a token already there

## Decision

### 1. Layout

```text
cli/src/
├── hub/                the hub client. No Ui, no prompts, no files
│   ├── index.ts        its public API: the only file other folders import
│   ├── address.ts      parses and normalises a hub address. Pure
│   ├── discover.ts     the candidate addresses and the probe (§2)
│   ├── client.ts       HubClient: one fetch per call, timeouts (§3), network failures → HubUnreachableError
│   └── errors.ts       the hub's problems → CliErrors (§8)
└── commands/pair/
    ├── index.ts        the defineCommand: the session, in the order of §7
    ├── copy.ts         what pair says, built from facts (the Designer's spec)
    ├── errors.ts       pair's own CliErrors (§8)
    ├── env-file.ts     reads .env.local and plans the change (§5). Pure
    ├── gitignore.ts    asks git whether .env.local is ignored, and plans the .gitignore change (§6)
    └── files.ts        checks that a file can be written, and writes it atomically (§5, §7)
```

- **Imports point inward:** `commands/pair` → `hub`, `manifest` and the kit. `hub` → the kit, `@koopla/spec/types` and `@koopla/spec/validate`. `hub` never imports `commands` or `manifest`. BORG-402 (`rules apply`) reuses `HubClient` with an operator token.
- **`ManifestInvalidError` and `ManifestYamlError` move** from `commands/init/errors.ts` to `manifest/errors.ts`, so `init` and `pair` throw the same errors. Each command passes its own copy: why the file matters to it and what to try.
- **The hub's `manifest_invalid`** comes out of `HubClient` as `ManifestRefusedError`, a plain `Error` with the problems, because `hub` doesn't import `manifest`. `pair` turns it into `ManifestInvalidError` with its copy and the code to retry with.
- **`Host` and `Context` gain `fetch`,** the WHATWG `fetch` signature, as ADR-0014 added `exec`. `main.ts` passes `globalThis.fetch`. The fake host answers by URL, and can fail with each network error or hang until the request is aborted. ADR-0006 §4 is updated in this PR.
- **ESLint:** the `fetch` global is restricted in `cli/src/` except `main.ts`, and calling a `.fetch(…)` method is restricted outside `hub/`. Commands hand `ctx.fetch` to `HubClient` and never call it.

### 2. Finding the hub

`pair` probes at most one address before it asks, the first of these that is set:

| Source, in order                | Then                                                            |
| ------------------------------- | --------------------------------------------------------------- |
| `--hub <url>`                   | Probed. It is the answer: nothing is asked                      |
| `KOOPLA_HUB` in the environment | Probed. If a hub answers, it is the default of "Hub address"    |
| `KOOPLA_HUB` in `.env.local`    | The same, when the environment has none                         |
| `http://localhost:7400`         | The same, when neither has one. It is the SDK's default hub too |

- **A hub that answers is offered, not taken.** "Hub address" is `ui.input` with the hub as its default, a hint saying where it was found, and the flag `hub`. That is the pair board: "(found one running on localhost:7400)", then Enter. ADR-0006 §3.3 covers `--yes` and runs without a TTY.
- **Nothing answering stops the command before anything is asked,** with `E-HUB-UNREACHABLE` for the address probed. That is the help board's `koopla pair` state, whose tries are "start one" and `--hub`. The error's `details.source` says where the address came from, so the copy can say "KOOPLA_HUB points here".
- **A configured `KOOPLA_HUB` that doesn't answer is not replaced by localhost.** A token from another hub than the one the app is configured for would get `401` on the app's first connect.
- **An answer that differs from the default is probed** before the code is asked, with the same outcomes.
- **The pair board's design note** says pair "only asks for an address when it finds nothing". Both sessions do the opposite: the pair board asks to confirm a hub it found, and the help board fails when it finds none. We build the sessions, which the issue's "done when" names. The Designer's spec adds the note to "Known issues in the canvas".

> [ADR-0032 §7](0032-local-daemon-single-user-hub-autostart-and-discovery.md#7-finding-the-daemon): the sources don't change, but when the hub found is the local daemon, the hint says so, and `pair` doesn't ask for a code. It creates one with the daemon's operator token and exchanges it under the same step. `--code` still wins.

**Addresses** (`hub/address.ts`):

- `http:` and `https:` only. A bare `host[:port][/path]` gets `http://` when the host is loopback (`localhost`, `127.0.0.0/8`, `[::1]`) and `https://` otherwise.
- No user info, query or fragment. A bad address is `E-BAD-ARGUMENT` from `--hub`, or the prompt's `validate` reason.
- A path is kept, for a hub behind a proxy at a prefix, and a trailing `/` is dropped. Output, `.env.local` and the result use this normalised form.

**The probe** is `GET <hub>/api/v1/hub` with no credential and redirects not followed:

| Answer                                                      | Means                                                                                   |
| ----------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| `401` with a `Problem` body whose code is `unauthenticated` | a Koopla hub. This is exactly what ADR-0007 §9 lets an unauthenticated client learn     |
| no answer: refused, DNS, TLS or a timeout                   | `E-HUB-UNREACHABLE` (exit 3), with the reason ADR-0006's error already takes            |
| anything else, a redirect included                          | `E-NOT-A-HUB` (exit 1): something answered that isn't a hub, such as the app on `:3000` |

No public route is added. A redirect is not followed because the code and the token would then travel to wherever it points.

**Plain HTTP.** When the hub is `http:` and its host isn't loopback, `pair` warns with `W-PLAIN-HTTP` before it asks for the code: the token will come back unencrypted. It doesn't stop, because LAN and Docker hubs are plain HTTP until the P3 release decides on TLS (ADR-0007, Consequences).

### 3. Timeouts and retries

| Request                                            | Timeout | When it runs out                                                                           |
| -------------------------------------------------- | ------- | ------------------------------------------------------------------------------------------ |
| The probe of `http://localhost:7400`               | 1 s     | `E-HUB-UNREACHABLE`, reason `timeout`                                                      |
| The probe of an address from a flag, env or answer | 5 s     | the same                                                                                   |
| The exchange, `POST /api/v1/pairings`              | 30 s    | the same, and the copy adds that the code may be spent, so the next try may need a new one |

- **A timeout covers the whole request:** connect, TLS, headers and body.
- **Ctrl-C** aborts the request too, and exits 130 through `CancelledError`, never 3.
- **Nothing is retried.**
  - On the probe, a person is waiting, and the board's answer is the error.
  - The exchange isn't safely repeatable: after a lost response, a retry gets `pairing_code_used`, and the token is gone.
- `HubClient` takes its timeouts as options, so tests pass small ones. The command uses the values above.

### 4. The exchange and the contract check

**In the CLI:**

1. It reads `koopla.json` through `manifest/file.ts`'s read path. No file is `E-MANIFEST-MISSING`. A YAML-only or invalid file fails as in `init`. It replaces `transport.url` with `KOOPLA_APP_URL`, from the environment and then `.env.local`, and changes nothing else (ADR-0011 §3).
2. It normalises the code: upper case, spaces and hyphens dropped, `KPL` optional. It then checks the result with `checkHubAPI("PairingCodeText", …)`, so the alphabet is never copied. A bad code is asked again through the prompt's `validate`, or is `E-BAD-ARGUMENT` from `--code`. A typo never spends one of the hub's attempts.
3. It sends one `POST /api/v1/pairings`, under one step, "Checking the code". The board's three lines (code accepted, published, rules) all come from the one `201` and print when it returns. The final screen is the board's end state.

**In the hub,** the only hub change in this issue: `Pair` reports the rules that use the app.

- **A rule uses an app** when its `on` or its `call` names it.
- **`Access.Pair` runs the check after parsing the manifest and before its `Update`,** in one `View`:
  - it reads the active rule set and the current manifest of each rule's other app
  - it runs `domain.CheckRule` on each rule that uses the app, with the new manifest as that app's contract
  - `Access` gets its own contract cache, as `Rules` has (`newContracts`)
- **Why before the `Update`:**
  - Inside it, JSONata evaluation would hold SQLite's only writer.
  - After the commit, a check that failed would lose a token already created. Before, a check error is a `500` and the code isn't spent.
  - The check runs before the code is looked up, but the attempt limit bounds what anyone without a code can make the hub do: 10 failed exchanges a minute (ADR-0007 §4).
- **The report is advice.** A rule applied between the `View` and the `Update` isn't in it. BORG-408 gives the check consequences, pausing or refusing rules, and moves it into the shared publish step then, where it has to be atomic. `POST /api/v1/manifests` doesn't report rules until it has a reader.
- **Superseded by [ADR-0022 §3](0022-auto-pause-paused-queue-and-pinning.md#3-which-rules-a-change-pauses):** the check now runs in the publish step, inside the exchange's `Update`, and pauses the rules it breaks. `AppRules` is `{ using, paused }`, and `BrokenRule` is gone.
- **The `201` gains two members.** That is additive:

```json
{
  "secret": "kpl_live_3f9a2c…",
  "token": {
    "id": "tok_5d1c0b7e9a2f4c11",
    "app": "shop",
    "prefix": "kpl_live_3f9a",
    "…": "…"
  },
  "manifest": {
    "app": "shop",
    "version": "2.4.1",
    "actions": 3,
    "events": 2,
    "…": "…"
  },
  "hub": { "name": "hub.local" },
  "rules": {
    "using": 2,
    "broken": [
      {
        "rule": "invoice-on-order",
        "on": "shop.order.paid",
        "call": "invoicer.create_invoice",
        "problems": [
          { "code": "source_not_found", "at": "/map/billTo", "message": "…" }
        ]
      }
    ]
  }
}
```

- `hub.name` is `GET /api/v1/hub`'s name, the board's "paired with hub.local", which an app token can't read otherwise.
- `problems` are `CheckRule`'s, unchanged, pointing into the rule, with ADR-0010 §5's codes.
- Only a `201` carries the report, so a failed exchange tells nothing about rules.

**When a rule breaks,** pairing has still happened: the code is spent, the manifest is published and the token exists. So `pair`:

- saves the token and prints the paired block as usual
- prints the rules line as `✕`, with each broken rule and its problems under it (the Designer's spec sets the layout)
- ends with `failed(result, …)` and `E-RULES-INCOMPATIBLE`, exit 1

It doesn't revoke or unpublish anything. The fix is a new version in `koopla.json` or a change to the rules (`koopla rules apply`, BORG-402). Nothing pauses the rule until BORG-408, so the exit code is what lets a script notice now. When no rule uses the app, the line says so and the run succeeds.

**`spec/`** (ADR-0007 §12). `hub-api.schema.json` gains:

- `PairingRequest`. Its `code` is any string, because the hub reads codes leniently.
- `Pairing`, the `201` above, with `AppRules` and `BrokenRule`.
- `PairingCodeText`, the canonical code pattern. `PairingCode.code` references it.
- `scope` on `Problem`, for `forbidden`.

README §8 gains the exchange, the TypeScript types are regenerated, and the `httpapi` tests check the pairing bodies and the authentication problems against the schema.

> [ADR-0025 §7](0025-mcp-servers-as-apps-lifecycles-tools-versions-and-pairing.md#7-pairing-an-mcp-server) makes `PairingRequest` one of two forms: this one, with a `manifest`, or the `mcp` form, `{ "code", "mcp": { "app", "url" } }`, for which the hub lists an MCP server's tools and builds the manifest. `koopla pair --mcp <url>` sends it.

### 5. `.env.local`

`.env.local` sits in the app root, beside `koopla.json`. `pair` writes:

| Variable       | When                                                                                    |
| -------------- | --------------------------------------------------------------------------------------- |
| `KOOPLA_TOKEN` | always                                                                                  |
| `KOOPLA_HUB`   | when the file already has a `KOOPLA_HUB` line, or the hub isn't `http://localhost:7400` |

A token without its hub would make the app connect to the default hub and get `401`. So ADR-0011's "nothing else goes in that file" becomes "and `KOOPLA_HUB` when it isn't the default". ADR-0011 is updated in this PR.

| `.env.local`                                                                   | `pair`                                                                                                 |
| ------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------ |
| doesn't exist                                                                  | creates it with the lines, mode `0600`                                                                 |
| has the variable, as `KEY=…` or `export KEY=…`, with any spacing, once or more | rewrites every such line to `KEY=value`, keeping `export `, in place. Every other byte stays as it was |
| doesn't have it                                                                | appends the line, after a newline when the file doesn't end with one                                   |

- **Line endings follow the file.** Values are written unquoted: a token and a normalised address need no quoting.
- **Writes are atomic**, as for `koopla.json`: a temp file in the same folder, then a rename, keeping the existing file's mode. A symlink is written through to its target.
- **Reading** uses Node's `util.parseEnv`, for `KOOPLA_HUB`, `KOOPLA_APP_URL` and the old `KOOPLA_TOKEN`. No dotenv dependency.

**A token already there (re-pairing):**

- **Nothing is asked.** Running `pair` with a new code says what the user wants. The old token keeps working on the hub until it is revoked, so replacing the line breaks nothing deployed elsewhere. A question would also have to come before the exchange, since afterwards a "no" would throw away a token that can't be shown again.
- **The token line says what it replaced,** naming the old token's prefix, such as `kpl_live_9c1e`, the form Settings › Pairing and tokens lists. The operator can find it there and revoke it. The old value is read only to take that prefix: only an app token (`kpl_live_` and 64 hex characters) has one shown, and no secret is ever printed (ADR-0006 §6).
- **Shadowing.** Next.js and `node --env-file` both let the environment win over the file. So when the environment already sets `KOOPLA_TOKEN`, or sets `KOOPLA_HUB` to another hub, the app won't use what `pair` wrote. `pair` warns with `W-ENV-SHADOWED`, naming the variable.

> [ADR-0036 §4](0036-koopla-dev-dev-hub-live-model-terminal-renderer-and-rules-on-save.md#4-pairing-and-what-happens-to-envlocal): `koopla dev` writes these lines for its throwaway hub with the same rule, adds one comment line holding what it replaced, and puts the old values back when it quits.

### 6. `.gitignore`

Before the exchange, `pair` asks git in the app root, through `ctx.exec`:

| Command                                        | Exit status                                       | Then                                                                                                     |
| ---------------------------------------------- | ------------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| `git ls-files --error-unmatch -- .env.local`   | 0: the file is tracked                            | `E-ENV-FILE-TRACKED`, before the code is spent. The try is `git rm --cached .env.local`                  |
| `git check-ignore -q --no-index -- .env.local` | 0: covered                                        | "already in .gitignore". Nothing is written                                                              |
|                                                | 1: not covered                                    | append                                                                                                   |
| either                                         | 128, or git isn't installed: no repository to ask | covered only when the app root's `.gitignore` has a line `.env.local` or `/.env.local`; otherwise append |

- **Git is the authority.** It knows parent `.gitignore` files, global excludes and negations. `--no-index` makes it answer from the patterns alone.
- **Append** means the app root's `.gitignore`: create it, or add `.env.local` on its own line at the end, after a newline when needed, keeping its line endings. At the end it wins over an earlier `!.env.local`. The write is atomic.
- Outside a repository, a pattern such as `.env*.local` isn't recognised, so `.env.local` may be added next to it. That is harmless.

### 7. The session

1. Read `koopla.json` and apply `KOOPLA_APP_URL` (§4).
2. Check the files: git's answers (§6), and that `.env.local` and `.gitignore` can be written. An existing one must be a regular, writable file, and otherwise the folder must be writable. If not, `E-FILE-UNWRITABLE`.
3. Find the hub (§2). Nothing answering ends the run here, before the header, as on the help board.
4. Print the header, "Pair shop with a hub", and ask "Hub address" (§2).
5. Ask "Pairing code", answered by `--code`.
6. Exchange the code (§4).
7. Write `.gitignore`, then `.env.local`, so the token never lands in a file git would pick up.
8. Print the result lines, the token line, the paired block and the closing line.
   - The paired block holds the app, the hub's name, the scopes from the response's token (not the board's sample two), and the dashboard link `<hub>/apps/<app>`, the dashboard's `/apps/$id` route.
9. Return `done(result)`, or `failed(result, …)` when a rule broke (§4).

**Nothing changes before step 6.** Every question and check comes first, so a failure or Ctrl-C there leaves no file changed and the code unspent. After step 6 the token is only in memory. A write that still fails is `E-FILE-UNWRITABLE`, whose copy says the code is spent and names the new token's prefix to revoke. The secret is never printed.

- **The flags** are `--hub <url>` and `--code <code>`. The Designer may rename them in the spec, before the build.
- **The closing line.** The board's "Run npx koopla dev" names a P4 command, and help lists only commands that exist (OUTPUT.md §9). The Designer's spec picks the P1 line, and adds the change to "Known issues in the canvas".

### 8. Result, errors and warnings

`PairResult`, the `--json` result. It extends the style guide's sample (OUTPUT.md §4):

```json
{
  "ok": true,
  "app": "shop",
  "version": "2.4.1",
  "hub": { "url": "http://localhost:7400", "name": "hub.local" },
  "published": { "actions": 3, "events": 2 },
  "rules": { "using": 2, "compatible": 2, "broken": [] },
  "token": {
    "id": "tok_5d1c0b7e9a2f4c11",
    "prefix": "kpl_live_3f9a",
    "scopes": ["actions:serve", "contracts:publish", "events:publish"]
  },
  "env_file": {
    "path": ".env.local",
    "change": "created",
    "variables": ["KOOPLA_TOKEN"],
    "replaced": null
  },
  "gitignore": { "path": ".gitignore", "change": "unchanged" },
  "dashboard": "http://localhost:7400/apps/shop",
  "warnings": [],
  "next": []
}
```

- `env_file.change` is `created` or `updated`, and `replaced` is the old token's prefix or `null`.
- `gitignore.change` is `unchanged`, `created` or `updated`.
- `broken` holds the hub's `BrokenRule`s, with snake_case keys.

| Code                     | Exit | When                                                                            |
| ------------------------ | ---- | ------------------------------------------------------------------------------- |
| `E-MANIFEST-MISSING`     | 1    | No `koopla.json` in the current folder. The try is `koopla init`                |
| `E-NOT-A-HUB`            | 1    | The address answered, but not as a hub (§2). `why` names the status             |
| `E-PAIRING-CODE-INVALID` | 1    | The hub's `pairing_code_invalid`: no such code                                  |
| `E-PAIRING-CODE-EXPIRED` | 1    | `pairing_code_expired`. The try is a new code from Settings › Pairing           |
| `E-PAIRING-CODE-USED`    | 1    | `pairing_code_used`, with the same try                                          |
| `E-TOO-MANY-ATTEMPTS`    | 1    | `too_many_attempts`. `why` gives `Retry-After` in seconds                       |
| `E-SCOPE-MISSING`        | 1    | `forbidden` with a `scope`: the code doesn't grant what `koopla.json` declares  |
| `E-VERSION-CONFLICT`     | 1    | `version_conflict`. The try is bumping `version` in `koopla.json`               |
| `E-HUB-ERROR`            | 1    | Any other problem, or a `5xx`. It carries the problem's `code` and `detail`     |
| `E-ENV-FILE-TRACKED`     | 1    | Git tracks `.env.local` (§6)                                                    |
| `E-FILE-UNWRITABLE`      | 1    | `.env.local` or `.gitignore` can't be written (§7). `details.file` names it     |
| `E-RULES-INCOMPATIBLE`   | 1    | Through `failed()`: a rule that uses the app breaks (§4)                        |
| `W-PLAIN-HTTP`           | n/a  | The token will travel over plain HTTP to a host that isn't loopback (§2)        |
| `W-ENV-SHADOWED`         | n/a  | The environment sets a variable that overrides what `.env.local` now holds (§5) |

- **Reused codes:** `E-HUB-UNREACHABLE`, which gains `details.source`. `E-MANIFEST-INVALID` covers the hub's `manifest_invalid` too, with its problems unchanged. Also `E-MANIFEST-YAML`, `E-BAD-ARGUMENT` and `E-NEEDS-ANSWER`.
- **`hub/errors.ts` maps every problem** the client can meet, so BORG-402 adds its own there.
- Each new code gets its catalogue row, its class and its snapshots in the build PR (ADR-0006 §5).
- **[ADR-0025 §7](0025-mcp-servers-as-apps-lifecycles-tools-versions-and-pairing.md#7-pairing-an-mcp-server) adds `mcp`** (`tools`, `skipped`, `relaxed`) to `PairResult` for `pair --mcp`, where `env_file` and `gitignore` are `null`, and the errors `E-MCP-UNREACHABLE` and `E-APP-MANAGED`.

### 9. Tests

Tests come first.

| Test                         | Covers                                                                                                                                                                                                                                                                                                                                                                 |
| ---------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| hub `core`                   | `Pair` with no rules, a compatible rule, a rule broken at each end, and a rule with the app at both ends. An unknown code still gets no report. A check error leaves the code active                                                                                                                                                                                   |
| hub `httpapi`                | The golden `201` with `hub` and `rules`. The pairing bodies and the authentication problems checked against the schema                                                                                                                                                                                                                                                 |
| `spec`                       | The new definitions, `PairingCodeText` against valid and invalid codes, and the regenerated types                                                                                                                                                                                                                                                                      |
| `hub/address`                | A table of inputs: schemes, bare hosts, loopback, paths, trailing `/`, and refused user info, query and fragment                                                                                                                                                                                                                                                       |
| `hub/discover`, `hub/client` | Each row of §2's source table and probe table. Each network error and its reason. Each timeout, with small values. Ctrl-C gives `CancelledError`. A redirect is not followed. Each problem gives its error. Scripted responses are checked with `checkHubAPI`, so they can't drift from the schema                                                                     |
| `env-file`                   | Each row of §5: created with `0600`, replaced in place with `export ` kept, duplicates, appended with and without a final newline, CRLF, a symlink, the replaced prefix, and `KOOPLA_HUB` written only when §5 says                                                                                                                                                    |
| `gitignore`                  | Each row of §6, with `exec` scripted                                                                                                                                                                                                                                                                                                                                   |
| command                      | `pretty`, `no-color` and `json` snapshots of the pair board: a hub found on localhost, Enter, the code, two compatible rules, no `.env.local` and already ignored. The help board's unreachable error. Also `--hub`, `KOOPLA_HUB`, re-pairing over a token, a broken rule (exit 1), `.gitignore` added, `--yes --code` without a TTY, and each error and warning of §8 |

## Options considered

**Finding the hub**

- **A public endpoint for the probe,** such as `GET /api/v1/ping` with the name and version. The `401` already proves a hub is there, and ADR-0007 §9 keeps the public surface to one route. Rejected.
- **Asking for an address when nothing answers,** as the design note says. The help board fails instead, with the two ways out, and the issue's "done when" names that board. Rejected.
- **Probing every source and offering them in a `choose`.** More code for a rare case, two hubs at once. Rejected.
- **Falling back to localhost when `KOOPLA_HUB` doesn't answer.** Rejected (§2).
- **Retries with `Step.retrying`.** Rejected (§3).

**The contract check**

- **The CLI checks the rules itself.** An app token can't read rules, and ADR-0010 rejected a second checker in TypeScript. Rejected.
- **Refusing the pairing when a rule breaks.** That would change publishing for the SDK too, and pausing or refusing is BORG-408's decision, with its own UI. Rejected for P1. The report is additive, so BORG-408 can add consequences.
- **Running the check inside the `Update`, or after the commit.** Rejected (§4).
- **A warning and exit 0 for a broken rule.** A script wouldn't notice, and the board's point is to show the problem now, "not at 3 a.m.". Rejected.

**The token**

- **Asking before replacing a token.** Rejected (§5).
- **Revoking the old token in the same exchange,** with the old secret sent as `replaces`. Useful and additive. Deferred until stale tokens are a real problem.
- **Parsing `.gitignore` ourselves,** for example with the `ignore` package. It misses parent files, global excludes and negations across files. Rejected, except as the fallback outside a repository.
- **Writing to `.env` or a Koopla-specific file.** `.env` is often committed, and Next.js and the SDK's docs use `.env.local`. Rejected.
- **Printing the token when a write fails,** so it isn't lost. Rejected: secrets are never printed (ADR-0006 §6).

## Consequences

- **`Host` and `Context` gain `fetch`,** and ADR-0006 §4 says so.
- **The hub changes in a CLI issue:** the pairing `201` gains `hub` and `rules`, and `Access` runs `CheckRule` with its own contract cache. ADR-0007 §4 points here.
- **ADR-0007 §12 is done for pairing:** its bodies and the authentication problems are in `hub-api.schema.json`.
- **`.env.local` may hold `KOOPLA_HUB`,** and ADR-0011 says so.
- **The CLI runs git when it is there,** and works without it.
- **Accepted risks:**
  - The rules report is advice, and can miss a rule applied during the pairing.
  - A timed-out exchange may have spent the code.
  - A folder outside git may get a redundant `.gitignore` line.
- **The Designer's spec covers:**
  - the prompts' hints and the broken-rules layout
  - the replaced-token line, and the copy of `W-PLAIN-HTTP` and `W-ENV-SHADOWED`
  - the closing line, and the design note that contradicts the sessions, both added to "Known issues in the canvas"

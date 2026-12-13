# ADR-0039: OS bridges: macOS Shortcuts first, an allow-list in git, and consent on the Mac for each rule

- **Status:** Accepted
- **Date:** 2026-12-13
- **Issue:** BORG-425

## Context

BORG-425 is an exploration: let native desktop apps that have no SDK join a hub through what the operating system already offers. Its scope names macOS (App Intents, Shortcuts, AppleScript), Windows (COM, PowerShell) and Linux (D-Bus). Each bridge turns what an app exposes into a manifest the user reviews before pairing, with strict scopes and a clear prompt the first time a rule acts on a native app.

It is done when **a design note covers safety and permissions, with a working prototype on one platform.** This ADR is that note. It picks the platform and the surface, and decides the prototype in enough detail to build.

What makes a bridge different from an adapter is **where the risk lands.** An OpenAPI adapter calls a server with credentials someone issued for that purpose. A bridge runs things **as the person logged in to the machine**, with their files, their Mail, their Messages and whatever macOS has already let Shortcuts touch. A rule is written by whoever can push to the rules repository, and that may not be the person whose Mac it is. So the bridge needs a check that only the person at the machine can pass.

**What is already fixed elsewhere:**

- **[ADR-0037 §2](0037-adapters-openapi-first-an-sdk-app-per-upstream.md#2-an-adapter-is-an-sdk-app-one-per-upstream), [`adapters/AGENTS.md`](../../adapters/AGENTS.md):** an adapter is an SDK app with `websocket` transport and a committed, generated `koopla.json`. It changes nothing in the hub, the spec, the CLI or the dashboard; it exposes only what its config lists; secrets come from the environment; it never imports `hub/`, `dashboard/` or `cli/`; its output is plain lines on stderr with the CLI's glyphs.
- **[ADR-0037 §6](0037-adapters-openapi-first-an-sdk-app-per-upstream.md#6-serving-a-call):** an outcome the adapter can't know ("maybe ran") is not answered for a non-idempotent action, so the hub records its own `timeout` and never retries it.
- **[ADR-0013 §3](0013-delivery-retries-idempotency-and-the-offline-queue.md#3-what-is-retried):** an answered error is retried with backoff (5 attempts by default) unless it is -32700, -32600, -32601 or -32602.
- **[ADR-0007 §5](0007-hub-authentication-pairing-tokens-and-scopes.md#5-scopes):** the operator chooses a token's scopes when creating the pairing code. A token acts only for its own app.
- **[ADR-0011](0011-js-sdk-public-api.md), `sdk-js/src/call.ts`:** every handler gets `call.rule` and `call.event`: the rule that made the call and the event behind it. Spec 0.1 has no direct calls, so every call has a rule.
- **[ADR-0032 §3](0032-local-daemon-single-user-hub-autostart-and-discovery.md#3-the-home-folder):** the Koopla home on macOS is `~/Library/Application Support/Koopla`, or `KOOPLA_HOME`.

**Not decided here:** Windows and Linux bridges, AppleScript, events from native apps, a bridge kind on the Apps page, and starting bridges at login. §10 says what each needs. Nothing in the hub, the spec, the CLI or the dashboard changes.

## Decision

### 1. macOS, through Shortcuts, first

| Surface            | What it gives                                                                                                     | Verdict                                                                                                                                                                                                                                                                                 |
| ------------------ | ----------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Shortcuts**      | Named units of work the person built or installed, run with `/usr/bin/shortcuts run`. Every App Intent shows here | **First.** The unit is one the person already reviewed and named. App Intents reach us for free: an app's intents appear as Shortcuts actions, and there is no public way to run a third-party App Intent outside Shortcuts. The CLI ships with macOS 12 and later, with no entitlement |
| App Intents        | Typed parameters and results                                                                                      | Through Shortcuts only (above)                                                                                                                                                                                                                                                          |
| AppleScript        | An app's scripting dictionary (`sdef`): typed commands, but on objects, and old                                   | **Later** (§10). Arbitrary script is arbitrary code as the user. Safe use needs named script files and argv-only input, which is a second design                                                                                                                                        |
| Windows COM, D-Bus | Typed interfaces                                                                                                  | **Later** (§10). D-Bus introspection is the closest to OpenAPI and would translate like ADR-0037 §5                                                                                                                                                                                     |

**Why macOS:** the squad runs on Macs, so the prototype runs on real apps every day (the project's "use it daily" rule), and the Shortcuts CLI is the smallest surface with a person-reviewed unit of work.

### 2. A bridge is an adapter

The bridge is **`@koopla/adapter-shortcuts`**, bin `koopla-shortcuts`, in `adapters/shortcuts/`, MIT. It follows every rule in `adapters/AGENTS.md` and is shaped like `@koopla/adapter-openapi` (ADR-0037 §2, §3 and §8): an SDK app with `"transport": { "kind": "websocket" }`, one process per bridge app, a person-written config, a generated `koopla.json` in git, and `generate` and `run` commands.

```mermaid
flowchart LR
  shop["shop (SDK)"] -- "order.paid" --> hub["Hub (daemon or team)"]
  hub -- "call mac.add_todo (WebSocket)" --> br["koopla-shortcuts run<br/>app: mac"]
  br -- "first call for this rule?" --> ask["Dialog on the Mac<br/>Allow / Don't Allow"]
  br -- "shortcuts run 'Add to Things'" --> sc["Shortcuts → Things"]
```

"OS bridge" is the product word for an adapter that reaches native apps through an operating-system automation surface. In the repository they are adapters: same folder, same rules, plus §4 to §6.

### 3. The folder and the config

```text
mac-bridge/
├── koopla-shortcuts.json  the config, written by a person, in git
├── koopla.json            the manifest, generated, in git
├── .env.local             KOOPLA_HUB and KOOPLA_TOKEN from koopla pair; not in git
└── rules/                 optional
```

```json
{
  "app": "mac",
  "group": "Desktop",
  "actions": {
    "add_todo": {
      "shortcut": "Add to Things",
      "description": "Adds a to-do to the Things inbox",
      "input": {
        "type": "object",
        "required": ["title"],
        "properties": {
          "title": { "type": "string", "maxLength": 200 },
          "notes": { "type": "string" }
        },
        "additionalProperties": false
      },
      "output": { "type": "string" }
    }
  }
}
```

| Field          | Required | Meaning                                                                                                                                                                |
| -------------- | -------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `app`, `group` | `app`    | The manifest's `app` and `group`                                                                                                                                       |
| `actions`      | yes      | Action name → `{ shortcut, description?, input?, output?, idempotent?, timeoutMs? }`. The allow-list (§4.2)                                                            |
| `shortcut`     | yes      | The shortcut's name exactly as `shortcuts list` prints it                                                                                                              |
| `input`        | no       | The action's input schema, JSON Schema 2020-12. Left out: the action takes no input (`{ "type": "object", "additionalProperties": false }`) and the shortcut gets none |
| `output`       | no       | The action's output schema. Left out: `{ "type": "null" }`, and the shortcut's output is ignored                                                                       |
| `idempotent`   | no       | Default `false`. Most shortcuts change something                                                                                                                       |
| `timeoutMs`    | no       | As spec §3. Default 30000 here, not the hub's 10000: Shortcuts takes a second or two just to start                                                                     |

- **Shortcuts have no schemas,** so the person writes them. The manifest is the contract and `koopla test` and the compatibility check work on it as on any app. A schema that the shortcut doesn't honour shows up as `output_invalid`, as with any app.
- **The config is checked** against `adapters/shortcuts/config.schema.json` with Ajv. Unknown fields are errors. `generate` with an empty `actions` fails with `actions_missing` and lists the Mac's shortcuts, each with a suggested action name (ADR-0025 §3.1's rule), as ADR-0037 §4 does.

**Commands** (exit codes 0, 1 for a bridge or SDK error, 2 for usage, as ADR-0037 §8):

| Command                                                              | Does                                                                                                                                                                    |
| -------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `koopla-shortcuts generate [--check]`                                | Reads the config, checks each `shortcut` exists (`shortcut_missing`), builds and checks the manifest, writes `koopla.json`. Prints one line per action: name → shortcut |
| `koopla-shortcuts run`                                               | Checks `koopla.json` against the config (`koopla_json_stale`) and that each shortcut exists, joins the hub, serves calls until SIGINT or SIGTERM                        |
| `koopla-shortcuts consent [list]`                                    | Lists this Mac's decisions for this app (§5.4)                                                                                                                          |
| `koopla-shortcuts consent allow <rule> <action>` / `deny` / `revoke` | Records or removes a decision from the terminal (§5.4)                                                                                                                  |

`generate` owns every field of `koopla.json` except `version`, exactly as ADR-0037 §5.6. On any platform other than `darwin`, `generate` and `run` fail with `platform_unsupported`; `consent list` and `consent revoke` work anywhere, because they only read and write the decision file; `consent allow` and `deny` need a Mac, to find the shortcut's identifier. Tests and CI run every command through fakes.

### 4. Strict scopes: four gates before anything runs

Each gate is held by someone different, so no single person or file opens all four.

| Gate                          | Held by                                         | What it stops                                                                             |
| ----------------------------- | ----------------------------------------------- | ----------------------------------------------------------------------------------------- |
| 1. The token's scopes         | the hub's operator                              | A bridge that publishes events or calls other apps                                        |
| 2. The allow-list and schemas | the person who owns the config, reviewed in git | A rule reaching any shortcut that isn't listed, or passing input the schema doesn't allow |
| 3. The shortcut's identity    | the Mac                                         | A different shortcut put in place under a listed name                                     |
| 4. Consent for each rule      | **the person at the Mac**                       | A rule the Mac's owner never agreed to, even when it is valid, applied and in git         |

**4.1 The token.** A bridge serves actions only. Its pairing code should be created with `["actions:serve", "contracts:publish"]` (ADR-0007 §4), not the default set, and the README says so. The hub enforces whatever the code grants; the bridge's manifest declares no events, so `events:publish` would go unused either way.

**4.2 The allow-list.** Nothing is exposed by default. The shortcut name comes **only** from the config, never from a call's input. The input reaches the shortcut as data (§6), never as part of a command line, a script or a shortcut name. Reviewing the bridge before pairing means reviewing `koopla-shortcuts.json` and `koopla.json` in git: `generate` prints each action and its shortcut, and `koopla pair` prints what the hub published (ADR-0016).

**4.3 The shortcut's identity.** `run` reads `shortcuts list --show-identifiers` when it starts and before each call, and resolves the name to its identifier. A listed name that is missing answers the call with `ActionError(404)` (retried: the person may put it back) and logs `✕`. Consent is recorded against the identifier (§5.1), so deleting a shortcut and making another with the same name asks again. Editing a shortcut in place keeps its identifier and does not ask again: the person editing it is the person at the Mac.

### 5. Consent on the Mac, the first time each rule acts

**5.1 The key** is `(hub, app, rule, action, shortcut identifier)`. `hub` is the hub's URL as `KOOPLA_HUB` gives it, or the SDK's default `http://localhost:7400` when it is unset: a rule id on one hub is not the same rule on another. The key does not include the rule's revision. A person who agreed to "rule `todo-on-order` may run Add to Things" has agreed to that rule, and its edits go through git review like any other change. A new rule with a new id always asks.

**5.2 The flow,** for each call, before the shortcut runs:

```mermaid
stateDiagram-v2
  [*] --> Lookup
  Lookup --> Run: allowed
  Lookup --> Denied: denied
  Lookup --> Pending: no decision
  Pending --> Ask: no dialog open for this key
  Pending --> Wait: dialog already open
  Ask --> Wait
  Wait --> [*]: answer 503 consent_pending (nothing ran, hub retries)
  Denied --> [*]: answer -32601 consent_denied (never retried)
  Run --> [*]: run the shortcut (§6)
```

| Decision       | The call is answered with                                                                                                | Why                                                                                                                                                                                                                                       |
| -------------- | ------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| allowed        | the shortcut's result (§6)                                                                                               |                                                                                                                                                                                                                                           |
| none yet       | `ActionError(503)`, `data: { reason: "consent_pending", rule, action }`, and a dialog opens if none is open for that key | **Nothing ran**, so a retry is safe even for a non-idempotent action. The hub retries with backoff (ADR-0013 §4), and the first retry after the person allows it runs. Answering at once keeps the dialog from racing the call's deadline |
| denied         | `ActionError(-32601)`, `data: { reason: "consent_denied", rule, action }`                                                | -32601 is one of the four codes the hub never retries. For this rule, on this Mac, the action does not exist. A dedicated code would be a spec change (§10)                                                                               |
| no `call.rule` | `ActionError(-32601)`, `reason: "consent_denied"`                                                                        | Spec 0.1 has no direct calls. There is no rule to ask about, so there is nothing a person could have agreed to                                                                                                                            |

- **One dialog per key at a time.** Calls for a key whose dialog is open get `consent_pending` without a second dialog. A dialog closes itself after 10 minutes with no answer and records nothing, so the next call asks again.
- **The events behind `consent_pending` calls are not lost.** If the person answers after the rule's attempts run out, the call fails as `app_error` on the Events page and replay (ADR-0024) sends it again.
- **No decision is ever made by the bridge.** A dialog that can't open (no GUI session: SSH, a launch agent before login) logs `! Can't ask about rule todo-on-order on this Mac. Run koopla-shortcuts consent allow todo-on-order add_todo to allow it.` and answers `consent_pending`.

**5.3 The dialog** is a native macOS dialog, run as `osascript` with a fixed script that reads every value from `argv` (`on run argv`). Rule ids, action names, shortcut names and hub URLs are never put into the script's text, so a rule id can't inject AppleScript. It has two buttons, **Don't Allow** (default and Escape) and **Allow**, and states:

- which rule (its id) on which hub (its URL's host)
- which shortcut it wants to run, by name
- that the decision is remembered for this rule on this Mac, and where to change it: the bare `koopla-shortcuts consent`, short enough that the dialog never wraps it. With no arguments it lists the decisions and the exact `allow`, `deny` and `revoke` commands

The final copy, button labels and the terminal lines are the Designer's, reviewed on this PR. The dialog is deliberately plain: macOS draws it, so it is keyboard-operable and read by VoiceOver without work on our side.

**5.4 Where decisions live.** `<Koopla home>/bridges/consent.json` (ADR-0032 §3's home: `KOOPLA_HOME`, else `~/Library/Application Support/Koopla`), mode `0600`, written to a temporary file and renamed. **Not in the bridge's folder and never in git:** a decision is an act of the person at the Mac, and a file in the rules repository could be committed by anyone who can push to it.

```json
{
  "version": 1,
  "decisions": [
    {
      "hub": "http://127.0.0.1:7777",
      "app": "mac",
      "rule": "todo-on-order",
      "action": "add_todo",
      "shortcut": "6C3E1F2A-…",
      "name": "Add to Things",
      "decision": "allow",
      "decidedAt": "2026-12-13T16:40:02.000Z",
      "via": "dialog"
    }
  ]
}
```

`name` is the shortcut's name when it was decided, for `consent list`; it is not part of the key. `koopla-shortcuts consent allow|deny` records `via: "terminal"`, resolving the shortcut's identifier from the config. `revoke` removes every decision for the rule and action, whichever shortcut it was about, so the next call asks again. `run` reads the file on each call, so a change from the terminal applies at once without a restart. An unreadable or invalid file fails `run` with `consent_invalid` at start, and answers calls with `consent_pending` if it breaks later: a broken file never means "allowed".

### 6. Running a shortcut

- **`execFile("/usr/bin/shortcuts", ["run", <identifier>, ...])`,** with an absolute path and no shell. The identifier comes from §4.3, never from the input.
- **Deadline.** It counts from the call's arrival, as the hub's does. A call still queued when its deadline passes is answered `ActionError(503)` with `reason: "bridge_busy"`: nothing ran, so the hub retries.
- **Input:** when the action has an `input`, the call's input (already checked by the SDK against `koopla.json`) is written as JSON to `input.json` in a fresh `mkdtemp` folder (mode `0700`) and passed with `--input-path`. The shortcut reads it with "Get Dictionary from Input". The folder is removed after the call, whatever happens.
- **Output:** when the action has an `output`, `--output-path` points at a file in the same folder, and `--output-type` asks for `public.plain-text`, text or JSON alike. (Checked on macOS 27.2.1: `shortcuts run` writes no file for `public.utf8-plain-text`, nor for `public.json` when the shortcut outputs text; `public.plain-text` writes text as it is and a dictionary as JSON.) An output schema of exactly `{ "type": "string" }` returns the file's text with one trailing newline removed; any other schema parses it as JSON, and text that isn't JSON is `ActionError(502)`. The SDK then checks it against `output`.
- **One shortcut at a time.** Calls queue in the bridge, each within its own deadline. Shortcuts often drive a GUI app, and two at once can fight over it.
- **Exit and deadline.** Exit 0 is success. A non-zero exit, or reaching the action's deadline (the process is sent SIGTERM, then SIGKILL after a second), is "maybe ran": a shortcut can fail halfway. As ADR-0037 §6: an idempotent action answers `ActionError(500)` (retried); a non-idempotent one is **not answered**, so the hub records `timeout` and never retries it, and a person can replay it.
- **Logs** are stderr lines with the call id, the rule, the action and the outcome, never the input or output: `✓ add_todo  todo-on-order  Add to Things  call_1`, `! add_todo  todo-on-order  waiting for consent  call_2`, `✕ add_todo  todo-on-order  denied on this Mac  call_3`.
- **macOS's own prompts still apply.** The first time a shortcut touches Contacts, Files or another app, macOS asks the user itself (TCC). That prompt is on top of §5, not instead of it.

### 7. The package

```text
adapters/shortcuts/           @koopla/adapter-shortcuts, MIT, bin koopla-shortcuts
├── AGENTS.md, CLAUDE.md, LICENSE, README.md, package.json, tsconfig*.json
├── config.schema.json
├── src/
│   ├── bin.ts          the only file that touches process: argv, env, exit codes, signals
│   ├── config.ts       reads and checks koopla-shortcuts.json
│   ├── manifest.ts     config → manifest; the koopla.json comparison. Pure
│   ├── shortcuts.ts    the Shortcuts port: list() and run(); the real one wraps /usr/bin/shortcuts
│   ├── consent.ts      the decision store and the key (§5.1, §5.4). Pure over a Files port
│   ├── prompt.ts       the Prompter port; the real one runs osascript with argv only
│   ├── gate.ts         call + store + prompter → run | pending | denied (§5.2). Pure
│   ├── handler.ts      one call: the gates, the queue, §6
│   ├── run.ts          the run command: the checks at the start, the SDK app
│   ├── exec.ts, scratch.ts, files.ts, serial.ts, source.ts   the other ports, the queue and what both commands read
│   ├── generate.ts, consent-command.ts
│   └── errors.ts       BridgeError with a closed union of codes
└── test/
```

- **Ports for everything that touches the Mac** (`Shortcuts`, `Prompter`, `Scratch`, `Files` and `Exec`), so every gate and every row of §5.2 and §6 is tested on Linux CI with fakes. Only `shortcuts.ts`, `prompt.ts`, `scratch.ts`, `files.ts` and `exec.ts` hold the real implementations, and they are thin. `exec.ts` is the only file that starts a program: an absolute path, no shell.
- **Errors:** `BridgeError` with `code` from `config_invalid`, `actions_missing`, `shortcut_missing`, `manifest_invalid`, `koopla_json_stale`, `consent_invalid`, `platform_unsupported`.
- **Dependencies:** `@koopla/sdk`, `@koopla/spec` (`workspace:*`) and `ajv` at the version `@koopla/spec` pins. Nothing else. Node 22 and later, ESM only.
- **Consent stays in this package.** When a second bridge needs it, it moves to a shared package then, not before.
- **Workspace changes in the same PR:** `pnpm-workspace.yaml`, the root `tsconfig.json`, `make build` and `make test`, the `adapters/AGENTS.md` table and the root `AGENTS.md` packages row, and the changelog item with area `sdk`.

### 8. Tests, and the "done when"

**Unit tests (Vitest), written first, on Linux:**

- **The gate:** every row of §5.2's table; one dialog per key with concurrent calls; a dialog that gives up records nothing; a dialog that can't open; a replaced shortcut (new identifier) asks again; a different hub URL asks again; no `call.rule` is denied; a broken consent file is never "allowed".
- **The dialog's arguments:** the real `Prompter` runs over a fake `Exec`, which asserts the script text is the same constant for every call and that the rule id, including one with quotes and `"; do shell script "`, arrives only in `argv`.
- **Running:** `execFile` gets the identifier and never a shell; input file written and the folder removed on success, failure and deadline; the string and JSON output rules; the exit and deadline rows for idempotent and non-idempotent actions.
- **generate and run:** `actions_missing` lists shortcuts; `shortcut_missing`; `--check`; `koopla_json_stale`; `platform_unsupported`.

**The prototype, on a Mac** (not in CI: GitHub's Linux runners have no Shortcuts): `examples/mac-bridge/` holds a config for a shortcut the README tells you to create in one step ("Koopla Echo": Get Dictionary from Input → Get Text from "title" → Stop and Output). `adapters/shortcuts/README.md` has the walk-through: `koopla daemon start`, `generate`, `koopla pair`, a rule from the shop example's `order.paid` to `mac.echo`, the first event showing `consent_pending` and the dialog, **Allow**, the retry running the shortcut and `✓` on the Events page, then `consent revoke` and `deny` answering `consent_denied`. The engineer runs it on a Mac and attaches the terminal output and a screenshot of the dialog to the PR.

### 9. Delivery

One PR on BORG-425's branch: this ADR first, then the package, the example and the README. The PR's screenshots show the dialog and the `generate` and `run` output for the Designer's review.

### 10. What later issues add

- **AppleScript:** named `.applescript` files listed in the config, run with `osascript <file> <args…>`, input only as `argv`, never `osascript -e` with text built from a call. Same gates.
- **Windows:** PowerShell scripts listed in the config, run with `-File` and `-NoProfile`, input as a JSON file; the prompt through a Windows dialog. **Linux:** D-Bus methods listed in the config, schemas translated from introspection XML; the prompt through the desktop portal. Each is its own ADR, and the second bridge moves `consent.ts`, `gate.ts` and the `Prompter` port into a shared package.
- **Events from native apps:** a Shortcuts automation that runs `koopla-shortcuts emit <event>` with a JSON file. It needs the `events:publish` scope and its own design.
- **A dedicated "not allowed" code,** so the Events page says "denied on the Mac" rather than -32601: a spec change.
- **A bridge kind on the Apps page** ("os bridge" appears in the canvas's sample data): needs a manifest field, so a spec change.
- **Starting the bridge at login,** beside the daemon (ADR-0032 §5).

## Options considered

- **Consent in the hub, as an approval on the dashboard.** One place to see every approval, and the audit log would record it. But the operator approving is not the person whose Mac runs the shortcut, which is the risk this design exists for; on a team hub they are usually different people. It also needs hub, spec and dashboard changes for an exploration. Rejected for now; the hub already shows every denied and pending call as an error with its `reason`.
- **Consent when pairing only, not for each rule.** Simpler, and gate 2 already lists the shortcuts. But a bridge paired once would then run for every future rule anyone applies, and the issue asks for a prompt "the first time a rule acts on a native app". Rejected.
- **Consent for each call.** The safest, and unusable: a rule that runs ten times a day would ask ten times. Rejected.
- **Consent decisions in the bridge's folder or in git.** Reviewable and portable, but anyone who can push could grant consent for someone else's Mac. Rejected (§5.4).
- **Waiting for the dialog inside the call.** One attempt instead of a retry, but the person's answer would race the action's deadline, and a non-idempotent action that times out is never retried. Answering `consent_pending` at once costs a retry and loses nothing. Rejected.
- **AppleScript or a generic "run this script" action first.** Reaches more apps, but its unit of work is code, and an input that reached the script's text would run as the user. Shortcuts gives a named unit the person already built. Deferred (§10).
- **A native helper app (Swift) instead of `/usr/bin/shortcuts` and `osascript`.** A nicer dialog and direct App Intents use where Apple allows it, but signing, notarisation and a second toolchain for a prototype. Rejected for now; the ports in §7 let it replace both later.
- **A new package folder `bridges/`.** Clearer naming, but a bridge follows every adapter rule. Rejected: one folder, one set of rules.

## Consequences

- Native apps reach a hub with no hub, spec, CLI or dashboard change, and pairing, rules, contract checks, replay and the audit log work as for any app.
- A rule can't act on someone's Mac until that person says yes, on that Mac, to that rule, and the four gates are held by different people.
- The first event of each new rule always waits one retry, and if nobody answers before the rule's attempts run out, it needs a replay. That is the price of asking.
- The Events page shows -32601 for a denial until a dedicated code exists (§10).
- The prototype runs on macOS only, and CI tests it through fakes. The real path is checked by hand on a Mac, as §8 describes.

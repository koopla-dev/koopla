# @koopla/adapter-shortcuts

Bring the shortcuts on a Mac into a [Koopla](https://koopla.dev) hub. A rule can then run one, and the hub checks the contract like any app's. **Nothing runs until the person at the Mac says yes, once for each rule.**

```text
shop ── order.paid ──▶ hub ──▶ koopla-shortcuts run ──▶ shortcuts run ──▶ your Mac's apps
                               (app: mac)     ▲
                                              └── "Let the rule echo-on-order run Koopla Echo?"  [Don't Allow] [Allow]
```

`koopla-shortcuts` is an ordinary Koopla app that dials out to the hub over a WebSocket, so it needs no open port. macOS 12 or later, Node 22 or later. Every App Intent an app offers shows up as an action in Shortcuts, so this reaches those too.

## Use it

In a folder of its own, write `koopla-shortcuts.json`: the shortcuts to expose, and nothing else is.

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
        "properties": { "title": { "type": "string", "maxLength": 200 } },
        "additionalProperties": false
      },
      "output": { "type": "string" }
    }
  }
}
```

```sh
npm install @koopla/adapter-shortcuts  # in that folder: the adapter and its bin
npx koopla-shortcuts generate          # writes koopla.json: commit it
npx koopla pair                        # as for any app: saves KOOPLA_TOKEN to .env.local
npx koopla rules apply rules           # rules in git, as for any app
npx koopla-shortcuts run               # joins the hub and serves calls
```

| Field        | Meaning                                                                                                                                                       |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `app`        | The app id in the hub                                                                                                                                         |
| `group`      | A label that groups apps in the dashboard                                                                                                                     |
| `actions`    | Action name → `{ shortcut, description?, input?, output?, idempotent?, timeoutMs? }`                                                                          |
| `shortcut`   | The shortcut's name exactly as `shortcuts list` prints it                                                                                                     |
| `input`      | The action's input schema. Left out: it takes no input, and the shortcut gets none. The shortcut reads it with "Get Dictionary from Input"                    |
| `output`     | The action's output schema. Left out: the shortcut's output is ignored. `{ "type": "string" }` returns the shortcut's text; any other schema reads it as JSON |
| `idempotent` | Default `false`. The hub retries only idempotent actions that fail or time out                                                                                |
| `timeoutMs`  | Default 30000: Shortcuts takes a second or two just to start                                                                                                  |

## Who agrees to what

Four gates, each held by someone different, so no single person or file opens them all:

1. **The token's scopes,** held by the hub's operator. Pair the bridge with `actions:serve` and `contracts:publish` only: it publishes no events.
2. **The allow-list and the schemas,** in `koopla-shortcuts.json` and reviewed in git. A rule can't reach a shortcut that isn't listed, or pass input the schema doesn't allow. The shortcut's name never comes from a call.
3. **The shortcut's identity.** The bridge runs a shortcut by its identifier. Delete one and make another with the same name, and every rule asks again.
4. **Consent from the person at the Mac, for each rule.** The first time a rule acts, the call is answered `503 consent_pending` (nothing ran, so the hub retries) and a dialog opens on the Mac. **Allow** lets that rule run that shortcut from then on; **Don't Allow** (the default, and what Escape does) refuses it. A refusal answers `-32601`, which the hub never retries.

Decisions are stored on this Mac, in `~/Library/Application Support/Koopla/bridges/consent.json` (or under `KOOPLA_HOME`), readable only by you. They are **never** in the bridge's folder or in git: whoever can push to the rules can't agree for you.

```sh
npx koopla-shortcuts consent                         # what this Mac has decided
npx koopla-shortcuts consent allow todo-on-order add_todo
npx koopla-shortcuts consent deny  todo-on-order add_todo
npx koopla-shortcuts consent revoke todo-on-order add_todo   # it asks again next time
```

With no one at the Mac to answer (over SSH, or before login), no dialog can open: `run` says so, and `consent allow` is how to decide from a terminal. A rule that has run out of attempts before anyone answered shows on the Events page as an error, and replay sends it again.

macOS asks for its own permissions too (Contacts, Files, other apps) the first time a shortcut reaches them. That is on top of this, not instead.

## Try it

[`examples/mac-bridge/`](../../examples/mac-bridge/AGENTS.md) holds a config, a rule and a shortcut small enough to check by hand:

1. In Shortcuts, make a shortcut named **Koopla Echo** with three actions: **Get Dictionary from Input**, **Get Dictionary Value** (key `title`) and **Stop and Output** (output: the Dictionary Value).
2. `koopla daemon start`, then in the example's folder `pnpm generate` (it prints `echo  Koopla Echo`) and `pnpm koopla pair`.
3. `pnpm koopla rules apply rules`, then `pnpm start`.
4. Make the shop example publish `order.paid`. The Events page shows `consent_pending`, and a dialog opens on the Mac.
5. Choose **Allow**. The hub's retry runs the shortcut, and the event shows `✓`.
6. `pnpm koopla-shortcuts consent revoke echo-on-order echo` and publish again: it asks again. `consent deny echo-on-order echo` and publish again: the event fails with `consent_denied` and is not retried.

## License

MIT

---
title: Manifest
description: "`koopla.json` describes what an app can do: its actions, its events and their schemas. It is the contract the hub checks every call and event against."
---

This page is a guide to writing a manifest. The full rules are [spec §2 to §5](/spec/0.1/#2-document-structure), and [`manifest.schema.json`](/spec/0.1/schemas/manifest/) checks them.

## Where it lives

`koopla.json` sits in the app's root, beside `package.json`, and is committed with the code. [`koopla init`](/docs/cli/init/) writes it from your code, and you can edit it by hand: later runs of init keep your edits to descriptions, formats, patterns and bounds. The SDK reads only `koopla.json`, never `koopla.yaml`.

Add `$schema` at the top for completion and checks in your editor. The hub ignores it.

```json title="koopla.json" check="manifest"
{
  "$schema": "https://koopla.dev/spec/0.1/manifest.schema.json",
  "koopla": "0.1",
  "app": "helpdesk",
  "version": "1.4.0",
  "group": "Support",
  "transport": {
    "kind": "http",
    "url": "https://helpdesk.example.com/api/koopla"
  },
  "actions": {
    "open_ticket": {
      "description": "Open a support ticket",
      "input": {
        "type": "object",
        "required": ["email", "subject"],
        "properties": {
          "email": { "type": "string", "format": "email" },
          "subject": { "type": "string", "maxLength": 200 },
          "priority": { "enum": ["low", "normal", "high"] }
        }
      },
      "output": { "$ref": "#/schemas/Ticket" },
      "idempotent": true,
      "timeoutMs": 5000
    }
  },
  "events": {
    "ticket.closed": {
      "description": "A ticket was closed",
      "payload": { "$ref": "#/schemas/Ticket" }
    }
  },
  "schemas": {
    "Ticket": {
      "type": "object",
      "required": ["id", "status"],
      "properties": {
        "id": { "type": "string" },
        "status": { "enum": ["open", "closed"] },
        "email": { "type": "string" }
      }
    }
  }
}
```

## Top-level fields

| Field       | Required | What it holds                                                                                    |
| ----------- | -------- | ------------------------------------------------------------------------------------------------ |
| `koopla`    | yes      | The spec version, `"0.1"`. A hub refuses a version it doesn't support                            |
| `app`       | yes      | The app id: lowercase letters, digits and hyphens, starting with a letter, at most 63 characters |
| `version`   | yes      | The [semantic version](https://semver.org) of this contract                                      |
| `group`     | no       | A label that groups apps in the dashboard, such as `"Finance"`                                   |
| `transport` | yes      | How the hub reaches the app ([Transport](#transport))                                            |
| `actions`   | no       | Action name to [action](/spec/0.1/schemas/manifest/#/$defs/action)                               |
| `events`    | no       | Event name to [event](/spec/0.1/schemas/manifest/#/$defs/event)                                  |
| `schemas`   | no       | Shared JSON Schemas, referenced as `#/schemas/<Name>`                                            |

The hub ignores top-level fields it doesn't know. Inside `transport`, actions and events, an unknown field is an error, so a typo such as `timeout` for `timeoutMs` is caught.

## Actions

An action's name is `snake_case`, unique in the app. Other apps' rules call it as `<app>.<action>`, such as `helpdesk.open_ticket`.

- `input` is the schema of what the action accepts. It must accept only JSON objects: `"type": "object"`, itself or in the shared schema its top-level `$ref` names.
- `output` is the schema of what it answers. The hub checks every result against it.
- `idempotent: true` says that a call run twice with the same id has the effect of running once. The hub retries a call that may have run, such as one that timed out, only when its action is idempotent. The default is `false`.
- `timeoutMs` is how long the hub waits for an answer, from 1 to 300000 milliseconds. The default is 10000.

## Events

An event's name is `noun.past_tense_verb`, both parts in `snake_case`: `order.paid`, `line_item.added`. Rules name it with the app id in front, `helpdesk.ticket.closed`. Its `payload` is the schema of the data the app publishes with it.

## Schemas

Schemas are [JSON Schema 2020-12](https://json-schema.org/draft/2020-12). A manifest is always complete on its own:

- Every `$ref` starts with `#/schemas/`. Remote references aren't allowed.
- Schemas don't use `$id`, `$schema`, `$anchor`, `$dynamicAnchor` or `$dynamicRef`.
- `format` is an annotation. The hub never rejects a value because of its `format`.
- A `pattern` uses only the portable syntax in [spec §5](/spec/0.1/#patterns), so every implementation matches it the same way. Lookarounds, backreferences, named groups and `\b` are refused.

## Transport

| `kind`      | Fields          | For                                                                                                               |
| ----------- | --------------- | ----------------------------------------------------------------------------------------------------------------- |
| `http`      | `url`           | Web apps. The hub `POST`s each call to `url`                                                                      |
| `mcp`       | `url`, optional | MCP servers. The hub writes this manifest itself from the server's tools ([MCP servers](/docs/mcp-servers/))      |
| `websocket` | none            | Desktop apps, which open a connection to the hub and take their calls on it ([Desktop apps](/docs/desktop-apps/)) |

An `http` app's `url` is `https://`. The hub calls `http://` addresses only on `localhost`, unless it runs with `--allow-http-apps`. Set `KOOPLA_APP_URL` to publish another `url` than the file's, such as your production address ([Web apps](/docs/web-apps/#configuration)).

Credentials never go in a manifest. The hub and the app agree on them when the app is paired.

## Versions

`version` is the version of the contract, not of your app's code. Change it whenever the contract changes:

- **A breaking change** needs a new major version, such as `2.0.0`: removing an action, a field or an event, making an input field required, or narrowing what an input accepts. [Contracts](/docs/contracts/) explains what the hub does with it.
- **A safe change** needs a new minor version.
- **Publishing the same version with another document** fails with [`version_conflict`](/docs/errors/version-conflict/). The hub keeps every version it has seen.

Init never changes `version`, and warns with [`W-VERSION-UNCHANGED`](/docs/errors/version-unchanged/) when it changes the contract.

## Checking it

- `koopla init` and `koopla pair` check `koopla.json` against the spec before they use it, and stop with [`E-MANIFEST-INVALID`](/docs/errors/manifest-invalid/) and each problem's place in the file. The SDK's `connect()` makes the same check and throws a `ManifestInvalidError`.
- `koopla test` asks the hub what publishing it would do: which changes are breaking and which rules they would break ([Contracts](/docs/contracts/)).

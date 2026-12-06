# Koopla Manifest

**Specification** · Draft · version 0.1 · Apache-2.0 · Last updated 6 December 2026

A Koopla manifest is a JSON document that describes what an app can do: the actions other apps may call, the events it publishes and the schemas of both. A hub reads manifests to route calls and events between apps by explicit rules, without inspecting how an app is built.

The key words **MUST**, **MUST NOT**, **SHOULD** and **MAY** in this document are to be read as described in [RFC 2119](https://www.rfc-editor.org/rfc/rfc2119).

## Contents

1. [Overview](#1-overview)
2. [Document structure](#2-document-structure)
3. [Actions](#3-actions)
4. [Events](#4-events)
5. [Schemas](#5-schemas)
6. [Versioning and compatibility](#6-versioning-and-compatibility)
7. [Transport](#7-transport)
8. [The hub's API](#8-the-hubs-api)

- A. [JSON Schema for manifests](#a-json-schema-for-manifests)

## 1. Overview

```mermaid
flowchart LR
  app["App<br/>serves koopla.json"] --> hub["Hub registry<br/>validates, versions"] --> rules["Rules<br/>wire events to actions"]
```

An app publishes its manifest when it connects. The hub records each version, checks it against every rule that uses the app, and refuses or pauses rules that the new version would break ([§6](#6-versioning-and-compatibility)).

## 2. Document structure

A manifest is a JSON object with these top-level fields. Unknown fields **MUST** be ignored by the hub.

| Field       | Type   | Required | Description                                                                                                          |
| ----------- | ------ | -------- | -------------------------------------------------------------------------------------------------------------------- |
| `koopla`    | string | yes      | Spec version this manifest follows, for example `"0.1"`.                                                             |
| `app`       | string | yes      | Unique app id. Lowercase letters, digits and hyphens, starting with a letter. At most 63 characters.                 |
| `version`   | string | yes      | [Semantic version](https://semver.org/spec/v2.0.0.html) of this manifest. See [§6](#6-versioning-and-compatibility). |
| `transport` | object | yes      | How the hub reaches the app: `http`, `websocket` or `mcp`. See [§7](#7-transport).                                   |
| `actions`   | object | no       | Map of action name to action. See [§3](#3-actions).                                                                  |
| `events`    | object | no       | Map of event name to event. See [§4](#4-events).                                                                     |
| `schemas`   | object | no       | Shared JSON Schemas, referenced with `$ref`. See [§5](#5-schemas).                                                   |

<!-- fixture: manifests/valid/invoicer.json -->

```json
{
  "koopla": "0.1",
  "app": "invoicer",
  "version": "1.2.0",
  "transport": {
    "kind": "http",
    "url": "https://invoicer.acme.internal/koopla"
  },
  "actions": {
    "create_invoice": {
      "description": "Create and send an invoice",
      "input": { "$ref": "#/schemas/InvoiceInput" },
      "output": { "$ref": "#/schemas/Invoice" },
      "idempotent": true
    },
    "void_invoice": {
      "description": "Void an invoice that has not been paid",
      "input": {
        "type": "object",
        "required": ["id"],
        "properties": { "id": { "type": "string" } }
      },
      "output": { "$ref": "#/schemas/Invoice" },
      "idempotent": true,
      "timeoutMs": 5000
    }
  },
  "events": {
    "invoice.paid": { "payload": { "$ref": "#/schemas/Invoice" } }
  },
  "schemas": {
    "InvoiceInput": {
      "type": "object",
      "required": ["billTo", "amount", "currency"],
      "properties": {
        "billTo": { "type": "string", "format": "email" },
        "amount": { "type": "number", "exclusiveMinimum": 0 },
        "currency": { "type": "string", "pattern": "^[A-Z]{3}$" }
      }
    },
    "Invoice": {
      "type": "object",
      "required": ["id", "status"],
      "properties": {
        "id": { "type": "string" },
        "status": { "enum": ["draft", "sent", "paid", "void"] },
        "amount": { "type": "number" },
        "currency": { "type": "string" }
      }
    }
  }
}
```

The file is called `koopla.json`. Authors **MAY** keep the same document as YAML in `koopla.yaml`; tools convert it to JSON before they publish it, and the hub only accepts JSON. The start of the manifest above, in YAML:

```yaml
koopla: "0.1"
app: invoicer
version: 1.2.0
transport:
  kind: http
  url: https://invoicer.acme.internal/koopla
actions:
  create_invoice:
    description: Create and send an invoice
    input: { $ref: "#/schemas/InvoiceInput" }
    output: { $ref: "#/schemas/Invoice" }
    idempotent: true
```

`koopla` is the version of this specification, and `version` is the version of the app's contract. A hub **MUST** refuse a manifest whose `koopla` version it does not support, and **SHOULD** say which versions it does.

Inside `transport`, actions and events, fields that this specification does not define are errors, so a typo such as `timeout` for `timeoutMs` is caught instead of ignored.

### Transport object

| `kind`      | Fields | For                                                                                                                                      |
| ----------- | ------ | ---------------------------------------------------------------------------------------------------------------------------------------- |
| `http`      | `url`  | Web apps. The hub sends calls to `url`, an absolute `https://` URL (`http://` only where the hub allows it, such as on a local network). |
| `websocket` | none   | Desktop apps. The app opens a WebSocket to the hub and receives calls on that connection.                                                |
| `mcp`       | `url`  | MCP servers. The hub reads the server's tools as actions. An `mcp` app publishes no events, so its `events` **MUST** be empty or absent. |

Credentials never go in a manifest. The hub and the app agree on them when the app is paired.

## 3. Actions

An action is something other apps may ask this app to do. Its name is unique within the app and written in `snake_case`.

- **MUST** declare an `input` and an `output` schema.
- **SHOULD** set `idempotent: true` when calling it twice with the same input has the same effect, so the hub can retry safely.
- **MAY** set `timeoutMs`. The hub's default is 10000.

| Field         | Type    | Required | Description                                                                                     |
| ------------- | ------- | -------- | ----------------------------------------------------------------------------------------------- |
| `description` | string  | no       | What the action does, for people reading the manifest.                                          |
| `input`       | schema  | yes      | The schema of the call's `params`. It **MUST** only accept JSON objects (see [§5](#5-schemas)). |
| `output`      | schema  | yes      | The schema of the call's `result`.                                                              |
| `idempotent`  | boolean | no       | Defaults to `false`.                                                                            |
| `timeoutMs`   | integer | no       | How long the hub waits for a response, from 1 to 300000 milliseconds. Defaults to 10000.        |

The hub addresses an action as `<app>.<action>`, for example `invoicer.create_invoice`.

## 4. Events

An event is something that happened in the app. Event names **MUST** take the form `noun.past_tense_verb`, such as `order.paid` or `ticket.opened`. The hub prefixes the app id when routing: `shop.order.paid`.

Both parts are written in `snake_case`, for example `line_item.added`.

| Field         | Type   | Required | Description                                              |
| ------------- | ------ | -------- | -------------------------------------------------------- |
| `description` | string | no       | What happened, for people reading the manifest.          |
| `payload`     | schema | yes      | The schema of the data the app publishes with the event. |

## 5. Schemas

Schemas are [JSON Schema 2020-12](https://json-schema.org/draft/2020-12). Shared schemas go under `schemas` and are referenced with `$ref`. Remote references **MUST NOT** be used, so a manifest is always complete on its own.

- A shared schema's name uses letters, digits and underscores, and starts with a letter, for example `InvoiceInput`.
- Every `$ref` **MUST** start with `#/schemas/`. It is resolved against the manifest, so `#/schemas/Invoice` is the `Invoice` entry of `schemas`. It **MAY** continue into that schema, as in `#/schemas/Invoice/$defs/Line`.
- Schemas **MUST NOT** use `$id`, `$schema`, `$anchor`, `$dynamicAnchor` or `$dynamicRef`. The dialect is always 2020-12, and a schema is identified by where it sits in the manifest.
- `format` is an annotation. Implementations **MUST NOT** reject a value because of its `format`, so a payload passes or fails the same way in every implementation.

These rules apply at every depth, and [`manifest.schema.json`](manifest.schema.json) checks them. A manifest that passes the JSON Schema is valid only if it also passes these two checks, which JSON Schema can't express:

1. Every `$ref` resolves to a schema in the manifest.
2. Every action's `input` declares `"type": "object"`, either itself or in the shared schema its top-level `$ref` points to.

## 6. Versioning and compatibility

Every manifest change is classified against the previous version. A breaking change **MUST** bump the major version. A hub **SHOULD** pause rules that a breaking change affects until they are updated or pinned.

A change is breaking when a call or an event that worked with the previous version can fail with the new one.

| Change                                   | Kind             |
| ---------------------------------------- | ---------------- |
| Remove an action or event                | breaking · major |
| Change the type of a field               | breaking · major |
| Remove a field from an output or payload | breaking · major |
| Make an input field required             | breaking · major |
| Add an optional input field              | safe · minor     |
| Add a field to an output or payload      | safe · minor     |
| Add a new action or event                | safe · minor     |

## 7. Transport

Calls are JSON-RPC 2.0 messages. Web apps receive them over HTTPS; desktop apps open a WebSocket to the hub and receive them on that connection. The method is the action name.

The hub sends a request:

<!-- fixture: calls/valid/request.json -->

```json
{
  "jsonrpc": "2.0",
  "id": "call_8f2k1",
  "method": "create_invoice",
  "params": { "billTo": "ana@example.com", "amount": 129.9, "currency": "EUR" },
  "meta": { "rule": "invoice-on-order", "event": "evt_01J8Z3", "attempt": 1 }
}
```

The app answers with a response:

<!-- fixture: calls/valid/result.json -->

```json
{
  "jsonrpc": "2.0",
  "id": "call_8f2k1",
  "result": { "id": "INV-2041", "status": "sent" }
}
```

Or with an error:

<!-- fixture: calls/valid/error.json -->

```json
{
  "jsonrpc": "2.0",
  "id": "call_8f2k1",
  "error": { "code": -32602, "message": "amount must be a number" }
}
```

- `id` is a string that identifies the call. It stays the same on every attempt, so an app can recognise a retry.
- `method` is the action name, without the app id.
- `params` is the input. It is a JSON object that matches the action's `input` schema.
- `meta` says why the hub made the call. `rule` names the rule and `event` is the id of the event that triggered it; the hub sets both whenever a rule made the call, which in 0.1 is every call. `attempt` is 1 on the first try and grows by one on each retry.
- `result` **MUST** match the action's `output` schema.
- An error has a `code`, a `message` and optional `data`. Apps **SHOULD** use the JSON-RPC codes below, and **MAY** use any code outside -32768 to -32000 for their own errors.

| Code   | Meaning                                                       |
| ------ | ------------------------------------------------------------- |
| -32700 | Parse error: the request is not valid JSON.                   |
| -32600 | Invalid request: the request is not a valid JSON-RPC request. |
| -32601 | Method not found: the app has no such action.                 |
| -32602 | Invalid params: `params` does not match the `input` schema.   |
| -32603 | Internal error: the action failed inside the app.             |

The same call would fail again after -32700, -32600, -32601 or -32602, so the hub **MUST NOT** retry them.

Over HTTPS, the hub sends each request as an HTTP `POST` to the app's `transport.url`, with `Content-Type: application/json`. The app answers with status `200` and the response as a JSON body of at most 1 MiB. Any other status means the app didn't take the call. The hub doesn't follow redirects.

MCP apps are called through MCP's own `tools/call`, not through these messages. A later draft adds how the messages travel over WebSocket.

### Authentication

Over HTTPS, the hub signs every request, so an app can tell that a call came from its hub and not from someone who found its URL. Signatures follow [Standard Webhooks 1.0.0](https://github.com/standard-webhooks/standard-webhooks/blob/main/spec/standard-webhooks.md) with its asymmetric `v2a` scheme (Ed25519), so any Standard Webhooks library can check them.

```http
POST /koopla HTTP/1.1
Content-Type: application/json
webhook-id: call_8f2k1
webhook-timestamp: 1796570415
webhook-signature: v2a,MTlFnxzTfXrCV6fYciyjD9HR9uq20Jv4qCoUz0iZQnVhBfqMl9Hl3ZAOx9DdZL8eKpGZGC5tWLXl+SwGYVAKDQ==

{"jsonrpc":"2.0","id":"call_8f2k1","method":"create_invoice",…}
```

- `webhook-id` is the call's `id`.
- `webhook-timestamp` is when the hub signed this attempt, in whole seconds since the Unix epoch, as decimal digits with no sign and no leading zero. The hub signs each attempt again, with a new timestamp.
- `webhook-signature` is `v2a,` and the base64 of a 64-byte Ed25519 signature. It may hold several signatures, separated by spaces.
- The hub signs the SHA-256 of `<app id>.<webhook-id>.<webhook-timestamp>.<body>`. The app id is the receiving app's `app`, which Standard Webhooks calls the endpoint id, so a call signed for one app fails at another. The body is the bytes sent.
- The hub's public keys are `whpk_` and the base64 of 32 bytes. An app reads them from `GET /api/v1/call-keys` with its own token ([§8](#8-the-hubs-api)).

An app that receives a call over HTTPS:

- **MUST** check the signature against the body exactly as received, before it parses it, and accept a signature that verifies with any of the hub's keys.
- **MUST** reject a timestamp more than 5 minutes from its own clock, in either direction.
- **MUST** answer `401` without running the action when the check fails.
- **SHOULD** fetch the keys again when none verifies, at most once a minute.
- **SHOULD** treat an `id` and `meta.attempt` it has already run as a replay, and not run it again.

The fixtures in [`fixtures/signatures/`](fixtures/README.md#signatures) name why a check fails:

| Code                    | The request                                                                                      |
| ----------------------- | ------------------------------------------------------------------------------------------------ |
| `missing_header`        | has no `webhook-id`, `webhook-timestamp` or `webhook-signature`, or one of them is empty         |
| `invalid_timestamp`     | has a `webhook-timestamp` that is not decimal digits with no sign and no leading zero            |
| `timestamp_too_old`     | was signed more than 5 minutes before the app's clock                                            |
| `timestamp_too_new`     | was signed more than 5 minutes after the app's clock                                             |
| `no_matching_signature` | has no `v2a` signature that verifies with any of the hub's keys, for this app, id, time and body |

## 8. The hub's API

A hub also serves its own HTTP API under `/api/v1`, for tools that manage it, such as its dashboard and the `koopla` CLI. It is JSON, and every error is an RFC 9457 problem with a stable `code`. [`hub-api.schema.json`](hub-api.schema.json) defines each body under `$defs`:

| Definition                                          | Body of                                                                         |
| --------------------------------------------------- | ------------------------------------------------------------------------------- |
| `ManifestSummary`                                   | `POST /api/v1/manifests`                                                        |
| `AppList`, `App`                                    | `GET /api/v1/apps`, `GET /api/v1/apps/{app}`                                    |
| `ManifestList`, `ManifestDetail`                    | `GET /api/v1/apps/{app}/manifests[/{version}]`                                  |
| `Hub`                                               | `GET /api/v1/hub`: the hub's name, version, health                              |
| `CallKeyList`                                       | `GET /api/v1/call-keys`: the keys calls are signed with ([§7](#authentication)) |
| `StreamMessage` (`HubMessage`, `InvalidateMessage`) | each `data:` line of `GET /api/v1/stream`                                       |
| `Problem`                                           | every error                                                                     |

`GET /api/v1/stream` is a Server-Sent Events stream that says what changed, never the data itself. It sends a `hub` message first on every connection and again whenever the hub's health changes. After a change that alters what a list endpoint returns, it sends `invalidate` with the changed collections, its `topics`. The stream keeps no backlog, so a client refetches what it shows on every `hub` message. Clients **MUST** ignore message types and topics they don't know: new ones are added without a new version.

## A. JSON Schema for manifests

Validate a manifest locally before you publish it:

```console
$ npx koopla validate koopla.json
✓ koopla.json is a valid manifest for spec 0.1
✓ 2 actions, 1 event, 2 schemas
```

The schemas are in this folder:

- [`manifest.schema.json`](manifest.schema.json), `$id` `https://koopla.dev/spec/0.1/manifest.schema.json`
- [`call.schema.json`](call.schema.json), `$id` `https://koopla.dev/spec/0.1/call.schema.json`, for the messages in [§7](#7-transport)
- [`hub-api.schema.json`](hub-api.schema.json), `$id` `https://koopla.dev/spec/0.1/hub-api.schema.json`, for the hub's API in [§8](#8-the-hubs-api)

Add `"$schema": "https://koopla.dev/spec/0.1/manifest.schema.json"` to the top of `koopla.json` for completion and checks in your editor; the hub ignores it like any other unknown top-level field. Any JSON Schema 2020-12 validator that supports `$dynamicRef` can use the schemas. They cover everything in this document except the two checks at the end of [§5](#5-schemas).

The examples in this document are the first [conformance fixtures](fixtures/), and a test fails if they stop matching.

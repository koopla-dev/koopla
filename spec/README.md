# Koopla Manifest

**Specification** · Draft · version 0.1 · Apache-2.0 · Last updated 7 December 2026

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
9. [Rules](#9-rules)

- A. [JSON Schema for manifests](#a-json-schema-for-manifests)

## 1. Overview

```mermaid
flowchart LR
  app["App<br/>serves koopla.json"] --> hub["Hub registry<br/>validates, versions"]:::accent --> rules["Rules<br/>wire events to actions"]
```

An app publishes its manifest when it connects. The hub records each version, checks it against every rule that uses the app, and refuses or pauses rules that the new version would break ([§6](#6-versioning-and-compatibility)).

## 2. Document structure

A manifest is a JSON object with these top-level fields. Unknown fields **MUST** be ignored by the hub.

| Field       | Type   | Required | Description                                                                                                                                                                                      |
| ----------- | ------ | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `koopla`    | string | yes      | Spec version this manifest follows, for example `"0.1"`.                                                                                                                                         |
| `app`       | string | yes      | Unique app id. Lowercase letters, digits and hyphens, starting with a letter. At most 63 characters.                                                                                             |
| `version`   | string | yes      | [Semantic version](https://semver.org/spec/v2.0.0.html) of this manifest. See [§6](#6-versioning-and-compatibility).                                                                             |
| `group`     | string | no       | A label that groups apps in a hub's dashboard, such as `"Finance"`. 1 to 40 characters, no control characters, and no white space at either end. Apps share a group when their groups are equal. |
| `transport` | object | yes      | How the hub reaches the app: `http`, `websocket` or `mcp`. See [§7](#7-transport).                                                                                                               |
| `actions`   | object | no       | Map of action name to action. See [§3](#3-actions).                                                                                                                                              |
| `events`    | object | no       | Map of event name to event. See [§4](#4-events).                                                                                                                                                 |
| `schemas`   | object | no       | Shared JSON Schemas, referenced with `$ref`. See [§5](#5-schemas).                                                                                                                               |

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

| `kind`      | Fields          | For                                                                                                                                                                                                                                                                                           |
| ----------- | --------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `http`      | `url`           | Web apps. The hub sends calls to `url`, an absolute `https://` URL (`http://` only where the hub allows it, such as on a local network).                                                                                                                                                      |
| `websocket` | none            | Desktop apps. The app opens a WebSocket to the hub and receives calls on that connection.                                                                                                                                                                                                     |
| `mcp`       | `url`, optional | MCP servers. The hub reads the server's tools as actions ([MCP servers](#mcp-servers)). A server reached over streamable HTTP has a `url`. A stdio server has none: the hub runs it from the hub's own config. An `mcp` app publishes no events, so its `events` **MUST** be empty or absent. |

Credentials never go in a manifest. The hub and the app agree on them when the app is paired.

## 3. Actions

An action is something other apps may ask this app to do. Its name is unique within the app and written in `snake_case`.

- **MUST** declare an `input` and an `output` schema.
- **SHOULD** set `idempotent: true` when calling it twice with the same `id` and input has the same effect as calling it once. An action is idempotent by nature, such as setting a value, or because the app de-duplicates on the call's `id` ([§7](#7-transport)). The hub retries a call that may have run only when its action is idempotent ([Retries](#retries)).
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

### Publishing an event

An app publishes an event with `POST /api/v1/apps/{app}/events`, where `{app}` is its own id, using a token with the `events:publish` scope. The body is the event's name, without the app id, and its `payload`. Other members are errors. [`event.schema.json`](event.schema.json) checks the message.

<!-- fixture: events/valid/order-paid.json -->

```json
{
  "event": "order.paid",
  "payload": {
    "order": {
      "id": "ord_7x2k",
      "lines": [
        {
          "sku": "MUG-01",
          "quantity": 2
        }
      ]
    },
    "customer": {
      "email": "ana@example.com"
    },
    "total": 129.9,
    "currency": "EUR"
  }
}
```

The hub then checks the event against the app's current manifest:

- The manifest **MUST** declare the event. Otherwise the problem is `event_not_found` at `/event`.
- The payload **MUST** match the event's `payload` schema. Otherwise the problems point into `/payload`.

The hub records every event, with an id that sorts by time: `evt_` and a 26-character [ULID](https://github.com/ulid/spec), such as `evt_01M95W1M3YKGZ538QGFD6HHSN1`. It answers `202` with that id and when it received the event, once the event and the calls its rules make are stored. It doesn't wait for the calls. An event that breaks the manifest is recorded too, so the hub can show why nothing ran, and refused with `422 event_invalid`, its problems and its id.

A publisher may send an `Idempotency-Key` header, 1 to 128 visible ASCII characters that name one event of its app for the event's retention. The hub then records the event only once: the same key again answers `202` with the first event's receipt, and the same key with another body is `409 idempotency_key_reused`. A key that isn't 1 to 128 visible ASCII characters is `400 idempotency_key_invalid`, and nothing is recorded.

## 5. Schemas

Schemas are [JSON Schema 2020-12](https://json-schema.org/draft/2020-12). Shared schemas go under `schemas` and are referenced with `$ref`. Remote references **MUST NOT** be used, so a manifest is always complete on its own.

- A shared schema's name uses letters, digits and underscores, and starts with a letter, for example `InvoiceInput`.
- Every `$ref` **MUST** start with `#/schemas/`. It is resolved against the manifest, so `#/schemas/Invoice` is the `Invoice` entry of `schemas`. It **MAY** continue into that schema, as in `#/schemas/Invoice/$defs/Line`.
- Schemas **MUST NOT** use `$id`, `$schema`, `$anchor`, `$dynamicAnchor` or `$dynamicRef`. The dialect is always 2020-12, and a schema is identified by where it sits in the manifest.
- `format` is an annotation. Implementations **MUST NOT** reject a value because of its `format`, so a payload passes or fails the same way in every implementation.

These rules apply at every depth, and [`manifest.schema.json`](manifest.schema.json) checks them. A manifest that passes the JSON Schema is valid only if it also passes these three checks, which JSON Schema can't express:

1. Every `$ref` resolves to a schema in the manifest.
2. Every action's `input` declares `"type": "object"`, either itself or in the shared schema its top-level `$ref` points to.
3. Every `pattern`, and every name under `patternProperties`, is a portable pattern.

### Patterns

Regular expression engines read different dialects, so a pattern **MUST** use only the portable syntax below. It is the subset of ECMA-262 that JSON Schema recommends, plus `.` and a few common escapes, and every implementation matches it the same way. A pattern means what it means in ECMA-262 with the `u` flag, and this section says exactly which characters each part matches. A pattern is not anchored: `es` matches `expression`.

Patterns are shown here as the engine reads them. In JSON each backslash is doubled, so `^\d+$` is written `"^\\d+$"`.

| Syntax                                                | Matches                                                                                                                                              |
| ----------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| a character other than `\ ^ $ . \| ? * + ( ) [ ] { }` | itself                                                                                                                                               |
| `\` and one of `\ ^ $ . \| ? * + ( ) [ ] { } /`       | that character                                                                                                                                       |
| `\t`, `\n`, `\v`, `\f`, `\r`                          | tab, line feed, vertical tab, form feed, carriage return                                                                                             |
| `.`                                                   | any character except line feed, carriage return, U+2028 and U+2029                                                                                   |
| `\d`                                                  | `0` to `9`                                                                                                                                           |
| `\w`                                                  | `A` to `Z`, `a` to `z`, `0` to `9` and `_`                                                                                                           |
| `\s`                                                  | tab, line feed, vertical tab, form feed, carriage return, space, U+00A0, U+1680, U+2000 to U+200A, U+2028, U+2029, U+202F, U+205F, U+3000 and U+FEFF |
| `\p{X}`                                               | a character whose Unicode General_Category is `X` (below)                                                                                            |
| `\D`, `\W`, `\S`, `\P{X}`                             | any character that `\d`, `\w`, `\s` or `\p{X}` doesn't match                                                                                         |
| `[`…`]`                                               | one character in the set                                                                                                                             |
| `[^`…`]`                                              | one character not in the set                                                                                                                         |
| `^`, `$`                                              | the start, or the very end, of the string                                                                                                            |
| `(`…`)`, `(?:`…`)`                                    | a group                                                                                                                                              |
| `\|`                                                  | what is on either side                                                                                                                               |
| `*`, `+`, `?`                                         | the item before it, any number of times, at least once, or at most once                                                                              |
| `{n}`, `{n,}`, `{n,m}`                                | the item before it, exactly `n` times, at least `n` times, or `n` to `m` times                                                                       |
| any repetition above, then `?`                        | the same, as few times as possible                                                                                                                   |

`X` is a General_Category short name: `L`, `LC`, `Lu`, `Ll`, `Lt`, `Lm`, `Lo`, `M`, `Mn`, `Mc`, `Me`, `N`, `Nd`, `Nl`, `No`, `P`, `Pc`, `Pd`, `Ps`, `Pe`, `Pi`, `Pf`, `Po`, `S`, `Sm`, `Sc`, `Sk`, `So`, `Z`, `Zs`, `Zl`, `Zp`, `C`, `Cc`, `Cf`, `Co` or `Cn`.

A set holds characters, ranges and the escapes in the table:

- Inside a set, write `\`, `[` and `]` as `\\`, `\[` and `\]`. Every other character stands for itself, and `^` negates the set only when it comes first.
- `a-z` is a range: two characters joined by `-`, the first no later in Unicode than the second. Either end can be an escape that stands for one character, such as `\t` or `\-`, but not `\d`, `\p{L}` or an unescaped `-`.
- Any other unescaped `-` must be the first character of the set (after `^`, if there is one) or the last. Anywhere else, write `\-`.
- A set holds at least one character.

Repetition:

- It applies to a character, an escape, `.`, a set or a group, never to `^`, `$` or another repetition.
- `n` and `m` are whole numbers from 0 to 1000, written without leading zeros, and `n` is no more than `m`.
- Where repetitions with counts nest, their counts multiply to at most 1000, taking `m` from `{n,m}` and `n` from `{n}` and `{n,}`. `(a{10}){100}` is allowed, `(a{100}){11}` is not.

A pattern has at most 1000 characters. These limits keep every portable pattern within what common engines compile.

Everything else is refused, for example lookahead and lookbehind (`(?=`, `(?!`, `(?<=`, `(?<!`), backreferences (`\1`, `\k<name>`), named groups (`(?<name>`), flags (`(?i)`, `(?i:`), word boundaries (`\b`, `\B`), the escapes `\0`, `\c`, `\x` and `\u`, POSIX classes (`[[:alpha:]]`), and `\A`, `\z` and `\Q`. To match a character such as `é`, write it as it is, or with JSON's own `\u00e9` escape, which the engine never sees.

A later minor version of this spec may allow more syntax.

## 6. Versioning and compatibility

Every manifest change is classified against the previous version. A breaking change **MUST** bump the major version. A hub **SHOULD** pause rules that a breaking change affects until they are updated or pinned.

A change is breaking when a call or an event that worked with the previous version can fail with the new one. An action's input is what the app accepts, so accepting less is breaking. An output or a payload is what the app gives, so giving more is breaking.

| Change                                       | Kind             |
| -------------------------------------------- | ---------------- |
| Remove an action or event                    | breaking · major |
| Remove a field                               | breaking · major |
| Change the type of a field                   | breaking · major |
| Make an input field required                 | breaking · major |
| Make an output or payload field optional     | breaking · major |
| Narrow what an input field accepts           | breaking · major |
| Widen what an output or payload field gives  | breaking · major |
| Change a schema in a way not listed here     | breaking · major |
| Add a new action or event                    | safe · minor     |
| Add an optional input field                  | safe · minor     |
| Add a field to an output or payload          | safe · minor     |
| Make an input field optional                 | safe · minor     |
| Make an output or payload field required     | safe · minor     |
| Widen what an input field accepts            | safe · minor     |
| Narrow what an output or payload field gives | safe · minor     |

- **Only actions, events and the schemas they use are compared.** A change in a shared schema is a change at every action and event that references it. Renaming a field removes it and adds another. Annotations are not compared: `title`, `description`, `examples`, `default`, `deprecated`, `readOnly`, `writeOnly`, `$comment`, `format` ([§5](#5-schemas)) and the `content` keywords.
- **Narrow and widen** compare the values a field allows: its `type` (an `integer` is a `number`), its `const` or `enum` values, and its bounds (`minimum` with `exclusiveMinimum`, `maximum` with `exclusiveMaximum`, `minLength`, `maxLength`, `minItems`, `maxItems`, `minProperties`, `maxProperties`, `uniqueItems` and `additionalProperties: false`). A change that is neither, such as `string` to `integer`, a mixed change of bounds, or a new `pattern` or `multipleOf`, is breaking.
- **Other keywords are compared whole,** such as `anyOf`, `oneOf`, `not`, `if` and `patternProperties`: any change to them is breaking. So is any change deeper than 8 levels, and a change too large to compare node by node.
- **A recursive schema's change is reported once,** at the shortest path that reaches it, not again through each loop.

### Which rules a change affects

A rule uses an app when its `on` or its `call` names it. Of that app, it uses:

- the event in its `on` and the action in its `call`
- every field of the event's payload that its map reads, as [§9](#checking-a-rule) step 4 finds them, the fields that contain it and the fields inside it. A map that may read input it doesn't name, such as `$keys($)` or `$string($)`, reads the whole payload. In a recursive schema, a field read through a loop, such as `children.children.name`, is also the field it loops back to, `name`.
- every input field its map sets, the fields inside it, and the input's root
- whether the input's top-level fields are required: a newly required input field is used by every rule that calls the action

No rule reads an action's output in this version. A rule is **affected** by a change when it uses a breaking part of it. A breaking change that no rule uses still needs a major version, but no rule needs pausing.

## 7. Transport

Calls are JSON-RPC 2.0 messages. Web apps receive them over HTTPS; desktop apps open a WebSocket to the hub and receive them on that connection. The method is the action name.

The hub sends a request, and the app answers with a response or an error:

<!-- fixture: calls/valid/request.json -->

```json title="Request"
{
  "jsonrpc": "2.0",
  "id": "call_8f2k1",
  "method": "create_invoice",
  "params": { "billTo": "ana@example.com", "amount": 129.9, "currency": "EUR" },
  "meta": {
    "rule": "invoice-on-order",
    "event": "evt_01M95W1M3YKGZ538QGFD6HHSN1",
    "attempt": 1
  }
}
```

<!-- fixture: calls/valid/result.json -->

```json title="Response"
{
  "jsonrpc": "2.0",
  "id": "call_8f2k1",
  "result": { "id": "INV-2041", "status": "sent" }
}
```

<!-- fixture: calls/valid/error.json -->

```json title="Error"
{
  "jsonrpc": "2.0",
  "id": "call_8f2k1",
  "error": { "code": -32602, "message": "amount must be a number" }
}
```

- `id` is a string of at most 128 characters that identifies the call, and is its idempotency key. It stays the same on every attempt, so an app can recognise a retry, and the hub never uses it for another call. It is opaque: apps **MUST NOT** read meaning into it.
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

MCP apps are called through MCP's own `tools/call`, not through these messages ([MCP servers](#mcp-servers)).

### Over WebSocket

An app whose `transport.kind` is `websocket` opens a WebSocket to its hub and receives its calls on that connection, as the same messages. It opens it to `GET /api/v1/apps/{app}/socket` on its hub's URL: `ws://` for an `http://` hub, `wss://` for an `https://` one.

- The app **MUST** send its own token as `Authorization: Bearer <token>`, and offer the subprotocol `koopla.v1`.
- Only the app's own token with `actions:serve` opens a connection, and only while the app's current manifest has the `websocket` transport. The hub refuses an upgrade before upgrading, with a problem ([§8](#8-the-hubs-api)). It accepts a client that doesn't offer `koopla.v1`, then closes the connection with `1002`.
- Each message is one text frame holding one JSON-RPC message, of at most 1 MiB, in either direction.
- The hub sends each request with exactly the bytes it would `POST` over HTTPS. The app answers on the same connection with the request's `id`. Several calls may be in flight on one connection, and their answers may come in any order.
- Requests over WebSocket aren't signed ([Authentication](#authentication)): only the hub can send on a connection that the app opened to its hub with its token. The hub uses TLS whenever its URL is `https://`.

**Keep-alive.** The app **MUST** send a frame at least every 30 seconds. It sends `{"jsonrpc":"2.0","id":"<a string>","method":"ping"}`, and the hub answers at once with `{"jsonrpc":"2.0","id":"<the same>","result":{}}`. A request from the app is always a `ping`, and a request from the hub is always a call, even to an action named `ping`; the hub answers any other request from the app with `-32601`.

| Timer                                           | Value                                                            |
| ----------------------------------------------- | ---------------------------------------------------------------- |
| The app sends `ping`                            | every 30 s                                                       |
| The hub closes a connection with no frame       | after 60 s, with `4008`                                          |
| The app closes and reconnects (**SHOULD**)      | after 10 s without the answer to its `ping`                      |
| The app waits before it reconnects (**SHOULD**) | 1 s, doubling up to 60 s, each times a random factor of 0.5 to 1 |

**Which call a response answers.** A response whose `id` is a string answers the call in flight with that `id` on this connection; with no such call, as after the call timed out, the hub drops it. A response with no string `id`, such as the `"id": null` of an error about a request the app couldn't read, answers the connection's only call in flight when exactly one is in flight, and is dropped otherwise. The hub then checks it as it checks a response over HTTPS.

**Close codes.** The hub closes a connection with one of these codes. An app reconnects after any of them but `4001` and `4003`, which mean its token or its manifest must change first:

| Code   | Means                                                                                             |
| ------ | ------------------------------------------------------------------------------------------------- |
| `1001` | the hub is stopping                                                                               |
| `1002` | the client didn't offer `koopla.v1`                                                               |
| `1003` | the app sent a binary frame                                                                       |
| `1009` | the app sent a frame over 1 MiB                                                                   |
| `1011` | the hub failed to record the connection                                                           |
| `4001` | the token no longer authenticates: it was revoked, or the hub was reset                           |
| `4003` | the connection is no longer allowed: the scope is gone, or the current manifest isn't `websocket` |
| `4008` | the hub had no frame from the app for 60 seconds                                                  |
| `4009` | the app opened a ninth connection, and this was its oldest                                        |

A call the hub sent on a connection that closes before its answer may have run: the hub records it as interrupted, and retries it only when the action is `idempotent` ([Retries](#retries)). A call not yet sent waits until the app connects again.

### Retries

A hub retries a call that failed in a way that can pass, up to the `retry.attempts` of its rule ([§9](#9-rules)):

| The attempt                                                         | Retried                              |
| ------------------------------------------------------------------- | ------------------------------------ |
| got no answer: the connection failed, or the status wasn't `200`    | yes                                  |
| got an error with any code but -32700, -32600, -32601 and -32602    | yes                                  |
| got an error with -32700, -32600, -32601 or -32602                  | never                                |
| got a `result` that doesn't match the action's `output` schema      | never: the same version breaks again |
| timed out, or got a body that isn't a JSON-RPC response to the call | only when the action is `idempotent` |

- `meta.attempt` grows by one on each attempt, and the hub never sends the same `id` and `meta.attempt` twice.
- When an attempt can't reach an app, or times out, the hub waits to retry the app's calls until it hears from the app again: a heartbeat, a manifest, an event or an answer to a call. Waiting spends no attempts.
- A `websocket` app is reachable while it has a connection open ([Over WebSocket](#over-websocket)). While it has none, the hub sends it nothing, not even a first attempt, and holds its calls until it connects. Holding spends no attempts, and a held call goes out as attempt 1 when it was never sent.
- An `http` app that takes calls **SHOULD** send `POST /api/v1/apps/{app}/heartbeat` every 30 seconds while it runs, so the hub hears from it as soon as it is back. A `websocket` app's `ping` replaces it.

A person can **replay** a call that failed, once they have fixed its cause ([§8](#8-the-hubs-api)):

- A replay sends the same `id`. Its `meta.attempt` continues from the call's last attempt, so the hub still never sends the same `id` and `meta.attempt` twice, and its attempts count again toward `retry.attempts`.
- A hub may send an `id` again for as long as it keeps the call: 7 days after its event, or after its latest replay. An app that de-duplicates on `id` **SHOULD** remember it at least that long, and answer a repeated `id` with the result it gave the first time.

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

### MCP servers

An MCP server joins as an app whose `transport.kind` is `mcp`. The hub lists the server's tools, publishes them as the app's actions, and calls them with MCP's `tools/call`. The server sends no manifest, and nothing at runtime is decided by AI: a rule names the action, as for any app.

- A server reached over streamable HTTP is paired with its `url` ([§8](#8-the-hubs-api)). It receives calls while its app token is active, as any app.
- A stdio server has no `url`. Only the hub's operator adds one, in the hub's own config, and the hub runs it. It receives calls while that config declares it.

**Authorization.** A server reached over streamable HTTP may need a static bearer token. The pairing or the operator gives it to the hub ([§8](#8-the-hubs-api)), and the hub sends it as `Authorization: Bearer <token>` ([RFC 6750](https://www.rfc-editor.org/rfc/rfc6750)) on every request to that server: the tool list, each call, the listen stream and the session's end.

- The token belongs to the app token the hub calls the server under, its newest active one. Revoking that app token deletes it, and pairing the app again revokes the old app token with its credential.
- The hub sends it only to the origin (scheme, host and port) it was given for, and follows no redirect, so a manifest whose `url` moves to another host never receives it.
- The hub stores it sealed under a key it keeps outside its database, and shows only its kind, origin and when it was set, never its value. It is never in a manifest, a URL, a log or the audit log.
- A server that answers `401` or `403` to a tool list fails it with the reason `authorization`, or `authorization_refused` when the hub sent a token. A call it answers so gets no answer, and is held as any unreachable app's calls are ([Retries](#retries)) until a list succeeds again, such as when the operator gives the hub a new token.
- A stdio server takes its credentials from its environment, which the hub's config sets.

**OAuth.** A server that accepts only MCP's OAuth 2.1 authorization may be signed in to instead ([ADR-0034](../docs/adr/0034-mcp-oauth-discovery-registration-callback-and-refresh.md)). The hub is the OAuth client, and a person allows it access in a browser.

- **Discovery.** From the server's `401` and its `WWW-Authenticate` challenge, the hub reads the protected resource metadata ([RFC 9728](https://www.rfc-editor.org/rfc/rfc9728)), or tries its well-known URLs, then the authorization server's metadata ([RFC 8414](https://www.rfc-editor.org/rfc/rfc8414), or OpenID Connect discovery). It signs in only to an authorization server that offers PKCE with `S256` and a registration endpoint.
- **Registration.** The hub registers itself by dynamic client registration ([RFC 7591](https://www.rfc-editor.org/rfc/rfc7591)), as a public client named `Koopla hub (<name>)`, with one redirect URI: its public address plus `/api/v1/oauth/callback`. That address is `http://127.0.0.1:<port>` unless the hub's operator sets another.
- **The sign-in** is the authorization code flow with PKCE and the `resource` parameter ([RFC 8707](https://www.rfc-editor.org/rfc/rfc8707)). The authorization server sends the browser to the hub's callback, which needs no credential: its single-use `state` is one. The hub trades the code for tokens, lists the tools with the access token, and only then keeps the grant.
- **The grant** belongs to the app token, as a bearer token does, is sealed the same way, and its access token is sent the same way. The hub refreshes it before it expires, with nobody present. When the authorization server refuses a refresh, the credential's state becomes `needs_consent` until someone signs in again, and the server's refused calls are held meanwhile.
- **Revoking** the app token deletes the grant, then asks the authorization server to revoke its tokens ([RFC 7009](https://www.rfc-editor.org/rfc/rfc7009)), when it offers that.

**Tools become actions.** [`fixtures/mcp/`](fixtures/README.md#mcp-tool-lists) holds tool lists and what each becomes. A tool that can't become an action is skipped with a code, and the others go ahead.

- **Names.** A tool's name is written in `snake_case`: `_` goes between a lower-case letter or digit and the capital after it, and before the last capital of a run followed by a lower-case letter; then the name is lower-cased; then each run of characters outside `a-z` and `0-9` becomes one `_`, trimmed from both ends.

  | Tool           | Action         |
  | -------------- | -------------- |
  | `send_receipt` | `send_receipt` |
  | `sendReceipt`  | `send_receipt` |
  | `search-docs`  | `search_docs`  |
  | `files.read`   | `files_read`   |
  | `HTTPGet`      | `http_get`     |
  | `get__item`    | `get_item`     |

  A name that becomes empty, starts with a digit or is longer than 64 characters is `name_invalid`. Tools that become the same name are all `name_collision`, whatever their order, so each action names exactly one tool.

- **Schemas.** Each tool's `inputSchema` and `outputSchema` are normalised into the manifest ([§5](#5-schemas)):
  - `$schema` is dropped at the root, and the schema is read as 2020-12. `items` as an array, `additionalItems` and `dependencies` mean something else in draft-07, so a tool that uses one is `keyword_unsupported`.
  - Each entry of the root's `$defs` or `definitions` moves into `schemas` as `<action>_<name>`, with every character outside `A-Za-z0-9_` written as `_`. A `$ref` to the root (`#`) moves the input to `<action>_input`, or the output to `<action>_output`. A `$ref` to another place in the same schema, such as `#/properties/billing`, copies that subschema to `<action>_<its pointer's segments joined by _>`. Every `$ref` is rewritten to point into `schemas`.
  - A schema name longer than 64 characters, or one that two different schemas would have, is `schema_name_invalid`. An input and an output may share a definition they have alike.
  - The actions are then checked as one manifest. A tool whose action fails is skipped with the checker's code: `schema` for a remote or relative-file `$ref`, `$id`, `$anchor`, `$dynamicRef` or `$dynamicAnchor`, `unresolved_ref`, `input_not_object`, or `pattern_not_portable` for a `patternProperties` name.
  - A `pattern` the checker refuses ([Patterns](#patterns)) is dropped instead, and listed as **relaxed**. The server still checks its own pattern, so a value the hub lets through fails there: MCP makes an input the server refuses a tool error, so the server answers with `isError: true`, which the hub records as `app_error` and retries (see **Calls** below). The manifest accepts more than the server does at that field.

- **The action:**

  | Field         | From the tool                                                                                                           |
  | ------------- | ----------------------------------------------------------------------------------------------------------------------- |
  | `description` | `description`, else `title`, else `annotations.title`. Left out when there is none                                      |
  | `input`       | `inputSchema`, normalised                                                                                               |
  | `output`      | `outputSchema`, normalised. A tool without one answers its content, `#/schemas/ToolContent`, which is in `schemas` then |
  | `idempotent`  | `true` when `annotations.readOnlyHint` or `annotations.idempotentHint` is `true`, and left out otherwise                |
  | `timeoutMs`   | left out: MCP has no per-tool timeout                                                                                   |

  Annotations are hints a server can get wrong. A person paired or configured the server, so the hub trusts them as it trusts an `http` app's `idempotent`.

The manifest has no `events` and no `group`. A stdio server with one tool, `send_email`, becomes:

<!-- fixture: manifests/valid/mcp-stdio.json -->

```json
{
  "koopla": "0.1",
  "app": "mailer-local",
  "version": "1.0.0",
  "transport": { "kind": "mcp" },
  "actions": {
    "send_email": {
      "description": "Send an email",
      "input": {
        "type": "object",
        "required": ["to", "subject", "body"],
        "properties": {
          "to": { "type": "string", "format": "email" },
          "subject": { "type": "string" },
          "body": { "type": "string" }
        },
        "additionalProperties": false
      },
      "output": { "$ref": "#/schemas/ToolContent" }
    }
  },
  "schemas": {
    "ToolContent": {
      "type": "object",
      "required": ["content"],
      "properties": {
        "content": { "type": "array", "items": { "type": "object" } }
      }
    }
  }
}
```

**Versions.** A tool list carries no version that follows [§6](#6-versioning-and-compatibility), so the hub picks each one. The first is `1.0.0`. Each later one bumps the highest version the app has stored: the major version when the change from the current version has a breaking finding, the minor version when it has only safe ones, and the patch version when only what §6 doesn't compare changed, such as a description, `idempotent` or the `url`. So a removed tool is always a new major version, and pauses the rules that call it.

**Syncs.** The hub lists a server's tools, following `nextCursor`, when the server starts or answers again after a failure, when it sends `notifications/tools/list_changed`, every 30 seconds, when a call names an action the latest list doesn't have, and on `POST /api/v1/apps/{app}/sync` ([§8](#8-the-hubs-api)). A list that gives another manifest is published as the next version, with the hub as its publisher. One that gives the same manifest publishes nothing, and a list that fails never publishes. A list that succeeds is the hub hearing from the app, as a heartbeat is ([Retries](#retries)).

**Calls.** The hub calls an action with `tools/call`:

- `name` is the action's tool.
- `arguments` is the call's `params`.
- `_meta["dev.koopla/call"]` is `{ "id", "attempt", "rule", "event" }`: the call's `id` and its `meta`, with `rule` and `event` left out when empty. A server can de-duplicate on `id`.

| The server                                                   | The call gets                                                                                                                                          |
| ------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| returns a result without `isError`                           | its `result`: the `structuredContent` when the tool has an `outputSchema`, and `{ "content": [ … ] }` otherwise, checked against the action's `output` |
| returns a result with `isError: true`                        | an error with code -32603, the first text content as its `message` (or "the tool failed"), and the content as its `data`                               |
| answers a JSON-RPC error                                     | that error                                                                                                                                             |
| can't be reached, or answers an HTTP status other than `2xx` | no answer                                                                                                                                              |
| exits, over stdio, after the request was written             | a body that isn't a response to the call                                                                                                               |

[Retries](#retries) then apply as to any app. Calls to an MCP server are not signed: a server has no way to check a signature, and a stdio server never leaves the host.

## 8. The hub's API

A hub also serves its own HTTP API under `/api/v1`, for tools that manage it, such as its dashboard and the `koopla` CLI. It is JSON, and every error is an RFC 9457 problem with a stable `code`. `problem-codes.json` lists every code a hub or an app sends, with its HTTP status. [`hub-api.schema.json`](hub-api.schema.json) defines each body under `$defs`:

| Definition                                                                   | Body of                                                                                                                                                  |
| ---------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ManifestSummary`                                                            | `POST /api/v1/manifests`                                                                                                                                 |
| `AppList`, `App`                                                             | `GET /api/v1/apps`, `GET /api/v1/apps/{app}`                                                                                                             |
| `ManifestList`, `ManifestDetail`                                             | `GET /api/v1/apps/{app}/manifests[/{version}]`                                                                                                           |
| `Hub`                                                                        | `GET /api/v1/hub`: the hub's name, version, health and who is asking (`you`)                                                                             |
| `LocalHub`                                                                   | not a route: `hub.json` in a hub's home folder (`--home`), the process serving it, which the `koopla` CLI reads to find the local daemon                 |
| `CallKeyList`                                                                | `GET /api/v1/call-keys`: the keys calls are signed with ([§7](#authentication))                                                                          |
| `Traffic` (`AppTraffic`, `Series`, `CallFailure`, `RuleTraffic`, `RuleCall`) | `GET /api/v1/traffic`: calls per minute, the last hour and failing calls, per app and for the hub, and each active rule's calls per minute and last call |
| `EventReceipt`                                                               | `POST /api/v1/apps/{app}/events` ([§4](#publishing-an-event))                                                                                            |
| `RuleSet` (`ActiveRule`)                                                     | `GET /api/v1/rules`: the active rule set ([§9](#9-rules))                                                                                                |
| `RuleSet` (`ActiveRule`)                                                     | `GET /api/v1/rules/revisions/{revision}`: one revision of the rule set, `0` being the empty one                                                          |
| `RuleSetRequest`                                                             | the request of `POST /api/v1/rules/plan` and `PUT /api/v1/rules`: every rule, or a revision to `restore`                                                 |
| `RulePlan` (`PlannedRule`)                                                   | `POST /api/v1/rules/plan`, `PUT /api/v1/rules`                                                                                                           |
| `RuleStates` (`RuleState`, `RulePause`, `RulePin`)                           | `GET /api/v1/rules/state`: each active rule running or paused, why, its pins and its held deliveries                                                     |
| `RuleState`                                                                  | `POST /api/v1/rules/{rule}/pause` and `/resume`, `PUT` and `DELETE /api/v1/rules/{rule}/pins/{app}` with a `PinRequest`                                  |
| `RulePreviewRequest` → `RulePreview`                                         | `POST /api/v1/rules/preview`: a rule, saved or not, checked and mapped on a recorded event or a sample. Nothing is sent                                  |
| `RuleRevisions` (`RuleRevision`)                                             | `GET /api/v1/rules/revisions?rule=…`, by `RuleRevisionsQuery`: the revisions that added, changed or removed one rule                                     |
| `RuleDrafts` (`RuleDraft`)                                                   | `GET /api/v1/rule-drafts`: the rules the operator saved in the dashboard, which run nothing until they reach git                                         |
| `RuleDraft`                                                                  | `PUT /api/v1/rule-drafts/{rule}` with a `RuleDraftRequest`; `DELETE` discards it                                                                         |
| `AppCheck` (`CompatReport`, `CompatFinding`)                                 | `GET /api/v1/apps/{app}/check`: the app's current version compared with the one before it                                                                |
| `ContractComparison` (`CompatReport`)                                        | `GET /api/v1/apps/{app}/compare`: two stored versions compared, `from` and `to` in `ContractComparisonQuery`, with the active rules that use the app     |
| `PairingCodeRequest` → `PairingCode`                                         | `POST /api/v1/pairing-codes`: an app's code with its `scopes`, or a link code with a `link` name ([Links](#8-the-hubs-api))                              |
| `PairingCode`                                                                | `GET /api/v1/pairing-codes/{id}`                                                                                                                         |
| `LinkRequest` → `LinkCreated` (`Link`)                                       | `POST /api/v1/links`: a link code exchanged for a link's token                                                                                           |
| `LinkList` (`Link`)                                                          | `GET /api/v1/links`: every link with an active token, its apps and how many are connected                                                                |
| `UpstreamRequest` → `Upstream` (`UpstreamApp`, `UpstreamError`)              | `GET` and `PUT /api/v1/upstream`, on a hub started with `--home`: its link to a team hub, and which of its apps it shares                                |
| `UpstreamUnlinked`                                                           | `DELETE /api/v1/upstream`: the link undone                                                                                                               |
| `PairingRequest` (`ManifestPairingRequest`, `McpPairingRequest`)             | the request of `POST /api/v1/pairings`: a manifest, or an MCP server's address, with its `bearer` token or `oauth` when it needs one                     |
| `Pairing` (`AppRules`, `PausedRule`, `McpSync`)                              | `POST /api/v1/pairings`: the app's token, its manifest, the hub's name and the rules that use it                                                         |
| `PairingPending` (`Consent`)                                                 | the `202` of `POST /api/v1/pairings` with `oauth`: the sign-in the pairing waits for                                                                     |
| `Consent`                                                                    | `POST /api/v1/tokens/{id}/consents`, `GET /api/v1/consents/{id}`: an OAuth sign-in for a paired MCP server, and how it stands                            |
| `McpSync` (`AppRules`)                                                       | `POST /api/v1/apps/{app}/sync`: an MCP app's tools listed, and published when they changed ([MCP servers](#mcp-servers))                                 |
| `ContractCheck` (`ContractCheckRule`, `CompatReport`, `CompatFinding`)       | `POST /api/v1/manifests/check`: what publishing a manifest would do, with each change and the rules it breaks ([§6](#6-versioning-and-compatibility))    |
| `TokenList`, `Token` (`ServerCredential`, `RefreshFailure`)                  | `GET /api/v1/tokens`: the active app and CI tokens, each with the server credential the hub presents under it                                            |
| `ServerCredentialRequest` → `McpSync`                                        | `PUT /api/v1/tokens/{id}/server-credential`: a paired MCP server's bearer token, set or replaced, and the tools the hub listed with it                   |
| `TokenRequest`, `CreatedToken`                                               | the request and `201` of `POST /api/v1/tokens`: a new CI token for one app                                                                               |
| `SignInLink`                                                                 | the `201` of `POST /api/v1/sign-in-links`: a one-time secret that signs the dashboard in                                                                 |
| `EventPage` (`EventSummary`, `DeliverySummary`)                              | `GET /api/v1/events`: events with their deliveries, newest first, filtered by `EventQuery`                                                               |
| `EventDetail` (`DeliveryDetail`, `CallAttempt`)                              | `GET /api/v1/events/{id}`: one event's payload, each mapped input and every attempt's response                                                           |
| `EventStats` (`EventBucket`)                                                 | `GET /api/v1/event-stats`: events, failures and first-try deliveries per bucket of `EventStatsQuery`'s range                                             |
| `AuditPage` (`AuditEntry`)                                                   | `GET /api/v1/audit`: the audit log, newest first, filtered by `AuditQuery`                                                                               |
| `AuditStats`                                                                 | `GET /api/v1/audit/stats`: entries made since `AuditStatsQuery`'s `since`, by actor                                                                      |
| `AuditVerification` (`AuditHead`, `AuditBreak`)                              | `GET /api/v1/audit/verify`: the whole chain checked                                                                                                      |
| `AuditWebhook`                                                               | `GET /api/v1/audit/webhook`, and `PUT` with an `AuditWebhookRequest`: where new entries stream to                                                        |
| `ReplayRequest` (`ReplaySelection`)                                          | the request of `POST /api/v1/replays/plan` and `POST /api/v1/replays`: which failed calls, and `against` which rules                                     |
| `ReplayPlan` (`ReplayItem`, `ReplaySkip`)                                    | `POST /api/v1/replays/plan`: every failed call the selection takes, with what would run or why it is skipped                                             |
| `ReplayStarted` (`Replay`, `ReplayItem`)                                     | `POST /api/v1/replays`: the replay and the calls it took                                                                                                 |
| `Replay` (`ReplayProgress`, `ReplayFailure`)                                 | `GET /api/v1/replays/{id}`: a replay and how its calls stand now                                                                                         |
| `MemberList` (`Member`, `Invite`)                                            | `GET /api/v1/members`: current members and pending invites                                                                                               |
| `InviteRequest` → `InviteCreated`                                            | `POST /api/v1/invites`, and the `201` of `POST /api/v1/members/{id}/sign-in-reset`: the link, and whether it was emailed                                 |
| `InviteAcceptRequest` → `InviteAccepted`                                     | `POST /api/v1/invites/accept`: the invite's secret as the bearer, a name, and the new member token                                                       |
| `RoleRequest` → `Member`                                                     | `PUT /api/v1/members/{id}/role`; `DELETE /api/v1/members/{id}` and `DELETE /api/v1/invites/{id}` answer `204`                                            |
| `Settings`, `SettingsRequest`                                                | `GET` and `PUT /api/v1/settings`: the hub's name and how long events are kept                                                                            |
| `Notifications` (`NotificationChannel`)                                      | `GET /api/v1/notifications`: the email, Slack and webhook channels and the kinds each sends                                                              |
| `NotificationChannelRequest` → `NotificationChannel`                         | `PUT /api/v1/notifications/{channel}`                                                                                                                    |
| `NotificationMessage`                                                        | what a webhook channel receives                                                                                                                          |
| `StreamMessage` (`HubMessage`, `InvalidateMessage`, `ActivityMessage`)       | each `data:` line of `GET /api/v1/stream`                                                                                                                |
| `Problem`                                                                    | every error                                                                                                                                              |

**Pairing.** `POST /api/v1/pairings` takes no credential: the pairing code in its body is one. It takes `{ code, manifest }`, and in one step spends the code, publishes the manifest and creates the app's token. Or it takes `{ code, mcp: { app, url } }` for an MCP server reached over streamable HTTP: the hub checks the code, lists the server's tools, and publishes them as `app`'s manifest with `url` ([MCP servers](#mcp-servers)), in the same step. With `mcp.bearer`, the hub lists the tools with that token and, in the same step, stores it for the new app token and revokes the app's older app tokens with their credentials ([Authorization](#mcp-servers)). With `mcp.oauth: {}` instead, a server that answers `401` gets a sign-in ([OAuth](#mcp-servers)): the hub answers `202` with a `PairingPending` whose `Consent` has the `authorizationUrl` a person opens, and doesn't spend the code. The client then sends `mcp.oauth: { consent }` with the same code, app and url every 2 seconds or so: `202` while it is pending, and `201` with the `Pairing` once the callback has paired the server, on every repeat. A server that needs no sign-in pairs at once. Its `201` has no secret, since nothing presents the token, and has `mcp`, the `McpSync` of that first sync. The hub reads `code` leniently, ignoring case, spaces, hyphens and the `KPL` prefix, while `PairingCodeText` is the form it shows, such as `KPL-7Q4-M2X`. For a manifest, the `201` holds the token's secret, the only time it is shown. Either way it holds `rules`: how many active rules use the app in their `on` or `call`, and those the new manifest's breaking changes pause ([§6](#6-versioning-and-compatibility)), each with the changes it uses. A paused rule doesn't stop the pairing. `POST /api/v1/links` takes none either: its link code is one ([Links](#8-the-hubs-api)). The exchange fails with one of these problems:

| Status        | `code`                                | When                                                                                                    |
| ------------- | ------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| `400`         | `pairing_code_invalid`                | the hub has no such code                                                                                |
| `410`         | `pairing_code_expired`                | the code is more than 10 minutes old                                                                    |
| `410`         | `pairing_code_used`                   | the code already paired an app                                                                          |
| `429`         | `too_many_attempts`                   | too many codes failed recently, each of the three above counting once. `Retry-After` says when to retry |
| `403`         | `forbidden`                           | the code doesn't grant a scope the manifest needs. The problem's `scope` names it                       |
| `422`         | `pairing_request_invalid`             | the body breaks `PairingRequest`. Its `problems` say where                                              |
| `422`         | `manifest_invalid`                    | the manifest breaks [Appendix A](#a-json-schema-for-manifests). Its `problems` say where                |
| `409`         | `version_conflict`                    | the hub has this `app` and `version` with another manifest                                              |
| `409`         | `app_managed`                         | `mcp` names an app the hub's MCP config declares: its operator runs it                                  |
| `502`         | `mcp_unreachable`                     | the hub can't list the server's tools. `reason` says why, such as `timeout` or `authorization`          |
| `502`         | `oauth_unavailable`                   | with `oauth`, the hub can't sign in to the server's authorization server. `reason` says why             |
| `409`         | `consent_failed`                      | the sign-in `oauth.consent` names failed or expired. `reason` is the `Consent`'s                        |
| `400` / `415` | `not_json` / `unsupported_media_type` | the body isn't JSON, or isn't sent as `application/json`                                                |

None of them spends the code. The first three each count as a failed attempt, and so does an `oauth.consent` that another code started. When `mcp_unreachable`'s reason is `authorization` and the hub found an authorization server it can sign in to, the problem names it in `authorizationServer`.

**MCP syncs.** The operator syncs an MCP app now with `POST /api/v1/apps/{app}/sync`, as a deploy script or a test does ([MCP servers](#mcp-servers)). It answers `200` with an `McpSync`: whether the tools were `published` as a new version or `unchanged`, the version before, how many tools the server lists, those it skipped and the patterns it relaxed, each with its reason, and the rules a new version paused. It fails with:

| Status | `code`            | When                                                                                             |
| ------ | ----------------- | ------------------------------------------------------------------------------------------------ |
| `404`  | `app_not_found`   | the hub has no such app                                                                          |
| `409`  | `not_mcp`         | the app's current manifest isn't `mcp`                                                           |
| `409`  | `not_serving`     | the hub may not call the app: its app token was revoked, or the MCP config no longer declares it |
| `502`  | `mcp_unreachable` | the hub can't list the server's tools, and published nothing. `reason` says why                  |

**Server credentials.** The operator sets or replaces the bearer token of a paired MCP server with `PUT /api/v1/tokens/{id}/server-credential` and a `ServerCredentialRequest`, where `{id}` is the app token the hub calls the server under ([Authorization](#mcp-servers)). The hub lists the server's tools with the new token first, within 10 seconds, and only when that works stores it in place of the old one and publishes the list as a sync does. It answers `200` with that `McpSync`. Each token's `serverCredential` in `GET /api/v1/tokens` says what is stored: its kind, its origin, when it was set, and its `state`, `ok`, `unreadable` when the hub can no longer open it, or `other_origin` when the server has moved since. It fails with:

| Status | `code`                      | When                                                                                                |
| ------ | --------------------------- | --------------------------------------------------------------------------------------------------- |
| `404`  | `token_not_found`           | the hub has no active token with that id                                                            |
| `409`  | `not_serving_token`         | the token isn't the one the hub calls a paired MCP server under, such as a CI token or an older one |
| `422`  | `server_credential_invalid` | the body breaks `ServerCredentialRequest`. Its `problems` say where, never what the token was       |
| `502`  | `mcp_unreachable`           | the hub can't list the server's tools with the token, and stored nothing. `reason` says why         |

**Sign-ins.** The operator signs a paired MCP server's hub in again, or switches it from a bearer token to OAuth, with `POST /api/v1/tokens/{id}/consents`, where `{id}` is its serving token ([OAuth](#mcp-servers)). It answers `201` with the `Consent` and its `Location`. `GET /api/v1/consents/{id}` says how a sign-in of either kind stands, and the stream's `consents` topic says that one finished. The credential stored now keeps working while a sign-in is pending, and after one fails. They fail with:

| Status | `code`              | When                                                                                  |
| ------ | ------------------- | ------------------------------------------------------------------------------------- |
| `404`  | `token_not_found`   | the hub has no active token with that id                                              |
| `409`  | `not_serving_token` | the token isn't the one the hub calls a paired MCP server under                       |
| `502`  | `mcp_unreachable`   | the hub can't reach the server at all                                                 |
| `502`  | `oauth_unavailable` | the hub can't sign in to the server's authorization server. `reason` says why         |
| `404`  | `consent_not_found` | `GET /api/v1/consents/{id}`: no such sign-in, because it expired or the hub restarted |

**The callback.** `GET /api/v1/oauth/callback` is where the authorization server sends the browser. It takes no credential and answers no problem: whatever happens, it redirects (`303`) to the dashboard's `/oauth/result` with `outcome`, `app` and `reason`, and never passes on the code or the state.

**WebSocket connections.** `GET /api/v1/apps/{app}/socket` is where a `websocket` app opens its connection ([Over WebSocket](#over-websocket)). It fails before upgrading with one of these problems:

| Status | `code`            | When                                                                                            |
| ------ | ----------------- | ----------------------------------------------------------------------------------------------- |
| `401`  | `unauthenticated` | no token, or one the hub doesn't accept                                                         |
| `403`  | `forbidden`       | the token isn't the app's own with `actions:serve`: the operator's, a CI token or another app's |
| `404`  | `app_not_found`   | the hub has no such app                                                                         |
| `409`  | `not_websocket`   | the app's current manifest has another transport, so the hub doesn't call it over WebSocket     |

**Links.** A local hub (`--home`) can link to a team hub, so its apps take part in the team's shared rules. The team hub's operator makes a link code with `POST /api/v1/pairing-codes` and `{ "link": "ada" }`: the code names the link, grants no scopes, and lasts and spends as a pairing code does. The local hub exchanges it at `POST /api/v1/links` with a `LinkRequest`, the second route that takes no credential, for a `kpl_hub_` token. A link's name is one lowercase word, such as `ada`, and it acts only for apps named `<link>-<app>`, such as `ada-notes`: it publishes their manifests, always with the `websocket` transport, publishes their events, sends their heartbeats and opens their sessions, and nothing else. Those ids are reserved for the link: pairing an app whose id starts with a link's name and a hyphen is `422 app_id_reserved`, and a link code for a name is `409 link_name_taken` while the hub has apps starting with it that no link made. A new code for the same name revokes the link's older tokens. `DELETE /api/v1/links/{name}`, by the operator or the link itself, revokes it and answers `204`, also when it was already revoked.

| Status | `code`                 | When                                                                                                                |
| ------ | ---------------------- | ------------------------------------------------------------------------------------------------------------------- |
| `422`  | `link_name_invalid`    | the link's name breaks `LinkName`                                                                                   |
| `422`  | `scope_invalid`        | a link code request also has `scopes`                                                                               |
| `400`  | `pairing_code_invalid` | the hub has no such code. Its `reason` is `wrong_kind` for an app's code at `/links`, or a link code at `/pairings` |
| `404`  | `link_not_found`       | the hub never had a link with that name                                                                             |
| `422`  | `app_id_reserved`      | a pairing's app id starts with a link's name and a hyphen                                                           |
| `409`  | `link_name_taken`      | a link code names a link whose apps' ids other apps already start with                                              |
| `403`  | `forbidden`            | a link acting for an app outside its name, publishing a manifest with another transport, or adding a 33rd app       |

The local hub's side is `/api/v1/upstream`, which only a hub started with `--home` serves: elsewhere it is `404 not_found`. `PUT` with a `code` links, and without one changes which apps are shared. `DELETE` sends the waiting events, closes the sessions and revokes the link on the team hub; `?force=true` does it without the team hub, which keeps the token until its operator revokes it.

| Status | `code`                     | When                                                                                                             |
| ------ | -------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| `422`  | `upstream_request_invalid` | the body breaks `UpstreamRequest`, its `hub` is `http://` off loopback, or it shares an app this hub can't share |
| `409`  | `upstream_exists`          | this hub is linked to another team hub                                                                           |
| `502`  | `upstream_unreachable`     | the team hub can't be reached. Its `detail` says why                                                             |
| `502`  | `upstream_unsupported`     | the team hub has no `/api/v1/links`                                                                              |
| any    | the team hub's own `code`  | the team hub refused the request, such as `pairing_code_used`, with its status. Its `detail` names the team hub  |

**Rule sets.** A viewer reads rules; an editor, an owner or the operator also plans and applies them. The hub keeps one active rule set, stored as numbered revisions that never change. `POST /api/v1/rules/plan` checks a whole set against the apps' current manifests and says how each rule changes, without storing anything. `PUT /api/v1/rules` applies it as the next revision, only while `basedOn` is still the active revision. Instead of `rules`, a request may name a revision to `restore`, which is how a rollback applies an older set again, as a new revision with that revision's commit. Each rule of the active set in a plan carries `lastRanAt`, when it last matched an event, and `queued`, its deliveries still to go out. A plan or an apply fails with one of these problems:

| Status | `code`               | When                                                                                                            |
| ------ | -------------------- | --------------------------------------------------------------------------------------------------------------- |
| `422`  | `rules_invalid`      | a rule breaks `rule.schema.json` or [its check](#checking-a-rule), or two share an id. Its `problems` say where |
| `409`  | `rules_changed`      | another apply landed after `basedOn`. The problem's `revision` is the active one                                |
| `409`  | `contracts_changed`  | an app published a new manifest during the check. Applying again re-checks it                                   |
| `404`  | `revision_not_found` | the hub has no revision `restore` names. The problem's `revision` names it                                      |

**Paused and pinned rules.** When a new version of an app has breaking changes that active rules use, the hub pauses exactly those rules in the same step that makes the version current, and holds their events as `paused` deliveries for up to 72 hours ([§6](#6-versioning-and-compatibility)). A rule resumes, and its held events run with the rule as it is then, when the app publishes a version it works with again, when an apply changes it, when it is pinned, or on `POST /api/v1/rules/{rule}/resume`. A pin holds a rule to an earlier stored version of one app: the rule's input is checked against that version, while the app is trusted to still accept it. In a plan, an unchanged paused rule that fails its check doesn't refuse the set: it stays paused, with its `problems`. These routes fail with:

| Status | `code`               | When                                                                                                                             |
| ------ | -------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| `404`  | `rule_not_found`     | the active set has no such rule. The problem's `rule` names it                                                                   |
| `404`  | `app_not_found`      | a pin names an app the hub doesn't have                                                                                          |
| `404`  | `manifest_not_found` | a pin names a version the hub doesn't have                                                                                       |
| `422`  | `pin_app_unused`     | a pin names an app the rule doesn't use                                                                                          |
| `422`  | `pin_current`        | a pin names the app's current version                                                                                            |
| `422`  | `rule_incompatible`  | a resume or a pin fails [the rule's check](#checking-a-rule) against the contracts it would be held to. Its `problems` say where |

**Drafts and the preview.** A draft is one rule the operator edited or added in the dashboard. It never changes the active set: only an apply does, and an apply deletes every draft whose rule and digest it lands. A draft's `base` is the digest of the active rule it was edited from, or `null` for a new rule, and it reads `stale` once the active rule's digest is no longer `base`. A draft may fail [the rule's check](#checking-a-rule), as work in progress does. `POST /api/v1/rules/preview` runs a rule through the same check as a plan and the same map as routing, on a recorded event of its `on` or a sample of the event's schema, and sends nothing. A rule with problems is answered with them, in `check.problems`, not as an error. These routes fail with:

| Status | `code`             | When                                                                                                                                         |
| ------ | ------------------ | -------------------------------------------------------------------------------------------------------------------------------------------- |
| `422`  | `rules_invalid`    | the body breaks its definition, or a draft's `rule` isn't the id in the path (`rule_mismatch`) or equals the active rule (`draft_unchanged`) |
| `409`  | `draft_stale`      | `base` is no longer the active rule's digest. The problem's `digest` is the active one, `null` when there is none                            |
| `409`  | `too_many_drafts`  | the hub already holds 1,000 drafts                                                                                                           |
| `404`  | `draft_not_found`  | the hub has no draft for that rule                                                                                                           |
| `404`  | `event_not_found`  | the preview's `event` isn't recorded, or is past retention                                                                                   |
| `422`  | `event_mismatch`   | the preview's `event` isn't the rule's `on`                                                                                                  |
| `422`  | `sample_too_large` | the `on` event's schema is too large to sample. Preview a recorded event instead                                                             |

**Contract checks.** `POST /api/v1/manifests/check` takes the same body as `POST /api/v1/manifests` and answers what publishing it would do, without storing anything: the live version, whether this version is `new`, `unchanged` or a `conflict` (compared without `transport`), every change from the live manifest as [§6](#6-versioning-and-compatibility) classes it, the rules each change breaks, and the next major version when one is needed. The operator may check any app; an app token with `contracts:check` or `contracts:publish`, or a CI token, only its own. A CI token (`kpl_ci_` and 64 lowercase hex characters) belongs to one app and can only check its contract. The operator creates one with `POST /api/v1/tokens` and `{ "kind": "ci", "app": "budget" }`; the secret is in the `201` only, and the token is listed and revoked like an app token. A request that breaks `TokenRequest` answers `422` `token_request_invalid` with its `problems`, and one for an app the hub doesn't have `404` `app_not_found`.

Every other route needs a token as `Authorization: Bearer <token>`, or the dashboard's session cookie, and answers `401` `unauthenticated` without one. That `401` is all a client without a credential learns, so it is how a client knows that an address is a Koopla hub.

**Dashboard sessions.** The dashboard signs in with `POST /api/v1/session`, which answers `204` and sets the session cookie. It takes the operator token as `Authorization: Bearer`, or a sign-in link's secret the same way. The operator token creates a link with `POST /api/v1/sign-in-links`, whose `201` is a `SignInLink`: its `secret`, `kpl_link_` and 64 lowercase hex characters, shown only there, and `expiresAt`. A link works once, within 60 seconds, and only to create a session. A used, expired or unknown link answers `401` `unauthenticated`, and so does a link on any other route.

**The audit log.** The hub records every change people, apps and the hub itself make to it, such as a pairing, a rule apply or a revoked token, as an `AuditEntry` that can't be edited or deleted. Anyone who may read the hub reads it. Entries are numbered by `seq`, 1, 2, 3 and so on, and each one's `hash` is the lowercase hex SHA-256 of these lines, joined by a line feed (0x0A), with none after `detail`:

```text
koopla-audit/1
<prev>      the hash of entry seq − 1, or 64 zeros for entry 1
<seq>       in decimal
<id>
<at>        RFC 3339 in UTC with milliseconds
<actor>
<token>     empty for the hub
<app>       empty unless the actor is an app
<apps>      the app ids separated by one space; empty for none
<action>
<detail>    the stored JSON text, byte for byte
```

So a changed entry no longer matches its `hash`, an entry rewritten with its hash no longer matches the next entry's `prev`, and a missing entry leaves a gap in `seq`. `GET /api/v1/audit/verify` checks the whole chain and lists each break. Cutting the newest entries, or rewriting every hash after an edit, shows only against a copy of the head kept elsewhere, such as the webhook's receiver.

`GET /api/v1/audit/export` takes `AuditQuery`'s filters and answers every matching entry, oldest first, as RFC 4180 CSV (`text/csv`, UTF-8, CRLF) with the columns `seq,id,at,actor,token,app,apps,action,kind,detail,prev,hash,member`. Every cell but `kind` and `member` (the email of the member behind a member entry, or empty) holds exactly the text the hash covers, so each row's hash can be recomputed from its cells, and an export with no filter is a copy of the whole chain anyone can check.

`PUT /api/v1/audit/webhook` with `{ "url": "https://logs.example.com/koopla", "enabled": true }` streams every new entry to that URL, one `POST` per entry, in `seq` order, at least once: a receiver deduplicates by the `webhook-id` header, which is the entry's id. The body is an `AuditWebhookMessage`, and the request is signed as calls are ([§7](#authentication)), with the endpoint id `koopla:audit`, so it verifies with the keys of `GET /api/v1/call-keys` and can never pass as a call to an app. Any `2xx` within 10 seconds is success. Otherwise the hub retries the same entry with backoff, up to an hour apart, for as long as the webhook is enabled, and sends nothing after it first. A request that breaks `AuditWebhookRequest`, such as one that enables the webhook without a `url`, answers `422` `webhook_invalid` with its `problems`.

**People, settings and notifications.** A hub knows its people. The operator token is the hub's bootstrap credential and acts as an owner; an owner invites other people by email with `POST /api/v1/invites`, and each person gets a member token (`kpl_mem_…`) when they accept, which works in the dashboard and as a bearer token wherever the operator token does, within their role. Roles are ordered, `viewer` < `editor` < `owner`. A viewer reads everything a person reads and changes nothing, apart from checking a rule on a sample (`POST /api/v1/rules/preview`), which stores nothing. An editor changes how apps work together: rules, replays, pairing codes and tokens. An owner also invites, changes roles and removes members, and changes settings and notifications. A request that needs a higher role answers `403` `forbidden`, with the problem's `role` naming the least role that may do it. An invite's link is `<public URL>/invite#kpl_inv_…`, with the secret in the fragment so it never reaches a log; it works once, within 7 days, and `POST /api/v1/invites/accept` takes it as the bearer token. `GET /api/v1/hub` says who is asking in `you`.

| Status | `code`                  | When                                                                                            |
| ------ | ----------------------- | ----------------------------------------------------------------------------------------------- |
| `400`  | `invite_invalid`        | the hub has no such invite                                                                      |
| `410`  | `invite_expired`        | the invite is more than 7 days old                                                              |
| `410`  | `invite_used`           | the invite was already accepted                                                                 |
| `410`  | `invite_revoked`        | an owner revoked it, or invited the same address again                                          |
| `404`  | `invite_not_found`      | `DELETE /api/v1/invites/{id}` names no invite                                                   |
| `404`  | `member_not_found`      | the hub has no such member                                                                      |
| `409`  | `member_exists`         | a current member has that email                                                                 |
| `409`  | `last_owner`            | the change would leave a hub that has had an owner member without one                           |
| `409`  | `single_user_hub`       | the hub runs with `--home`, which has no members                                                |
| `409`  | `email_not_configured`  | the email channel needs `KOOPLA_SMTP_URL` and `KOOPLA_SMTP_FROM` in the hub's environment       |
| `422`  | `members_invalid`       | a body breaks `InviteRequest`, `InviteAcceptRequest` or `RoleRequest`. Its `problems` say where |
| `422`  | `settings_invalid`      | the body breaks `SettingsRequest`                                                               |
| `422`  | `notifications_invalid` | the body breaks `NotificationChannelRequest`, or a `url` isn't one the channel may use          |

The hub sends a notification when a published version breaks and pauses rules (`contract_broke`), and when a rule goes above 5 failed calls in 10 minutes (`rule_failing`), on each channel an owner enabled for that kind. A webhook channel's request is a `NotificationMessage`, signed as the audit webhook's are ([§7](#authentication)) with the endpoint id `koopla:notifications`, so it verifies with the keys of `GET /api/v1/call-keys` and can never pass as a call to an app or an audit entry. Slack and webhook URLs are write-only: the API shows only their origin. Email goes to every owner and editor through the SMTP server the hub's operator configured.

**Replays.** Only an editor, an owner or the operator replays failed calls ([§7](#retries)). A `ReplayRequest` names the calls with `select`, whose parts combine with AND: event or call `ids`, an `app` the call involves, a `rule`, a `q` as `EventQuery`'s, and `since` and `until` on when the event arrived. An empty `select` takes every failed call. `against` has no default: `original` sends each call's stored input with the revision that made it, and `current` maps the event's payload again with the active rule of the same id. A call that can't be replayed is skipped with a `ReplaySkip` code, and the others go ahead. `POST /api/v1/replays/plan` says what a replay would take without storing anything; `POST /api/v1/replays` starts it, selecting again, and records one `replay.started` entry in the audit log. Each replayed call shows its latest replay as its delivery's `replay`. A replay fails with one of these problems:

| Status | `code`              | When                                                                                             |
| ------ | ------------------- | ------------------------------------------------------------------------------------------------ |
| `422`  | `replay_invalid`    | the request breaks `ReplayRequest`. Its `problems` say where                                     |
| `422`  | `replay_too_large`  | the selection takes more than 1,000 failed calls. Narrow it by `app`, `rule`, `since` or `until` |
| `409`  | `nothing_to_replay` | a start found no failed call it could replay: none matched, all were skipped, or all moved       |
| `409`  | `rules_changed`     | for `current`, rules kept being applied while the start mapped the calls                         |
| `404`  | `replay_not_found`  | the hub has no replay with that id                                                               |

`GET /api/v1/stream` is a Server-Sent Events stream that says what changed. It never carries bodies: payloads, inputs and responses come only from their endpoints. It sends a `hub` message first on every connection and again whenever the hub's health changes. After a change that alters what a list endpoint returns, it sends `invalidate` with the changed collections, its `topics`. Besides saying what changed, it sends the rows of events that were recorded or whose deliveries changed in `activity` messages, which a client upserts by each row's `changes`; `gap` means rows were dropped and the client refetches. The stream keeps no backlog, so a client refetches what it shows on every `hub` message. Clients **MUST** ignore message types and topics they don't know: new ones are added without a new version.

## 9. Rules

A rule wires one app's event to another app's action. Rules live in git, one per YAML file, conventionally under `rules/`. Tools convert each file to JSON before they send it, as with `koopla.yaml`, and [`rule.schema.json`](rule.schema.json) checks the result.

```yaml
# rules/invoice-on-order.yaml
rule: invoice-on-order
on: shop.order.paid
call: invoicer.create_invoice
map:
  billTo: $.customer.email
  amount: $.total
  currency: $.currency
retry:
  attempts: 5
```

The same rule in JSON:

<!-- fixture: rules/valid/invoice-on-order.json -->

```json
{
  "rule": "invoice-on-order",
  "on": "shop.order.paid",
  "call": "invoicer.create_invoice",
  "map": {
    "billTo": "$.customer.email",
    "amount": "$.total",
    "currency": "$.currency"
  },
  "retry": {
    "attempts": 5
  }
}
```

| Field   | Type   | Required | Description                                                                                                                                                                                                                                                                                         |
| ------- | ------ | -------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `rule`  | string | yes      | The rule's id, unique on the hub. It follows the rules for app ids.                                                                                                                                                                                                                                 |
| `on`    | string | yes      | The event, as `<app>.<event>`: `shop.order.paid` ([§4](#4-events)).                                                                                                                                                                                                                                 |
| `call`  | string | yes      | The action, as `<app>.<action>`: `invoicer.create_invoice` ([§3](#3-actions)).                                                                                                                                                                                                                      |
| `map`   | object | no       | For each input field to set, its name and a [JSONata](https://docs.jsonata.org/) expression. Leaving it out means `{}`.                                                                                                                                                                             |
| `retry` | object | no       | `attempts`, from 1 to 10 and 5 by default, counts the first attempt: `1` means no retries. `backoff` is `exponential`, the default and only value: the hub waits about 30 seconds after the first attempt, then twice as long each time, up to an hour ([§7](#retries)). Unknown fields are errors. |

Fields that this specification does not define are errors, so a typo like `retries:` is caught. `$schema` is allowed, for editors, and ignored. A rule names apps by id, never by version: it is checked against each app's current manifest, or the earlier version a hub pins it to while the app's change breaks it ([§6](#6-versioning-and-compatibility)).

YAML 1.2 reads `on` as a key. A YAML 1.1 parser reads it as `true`, so tools **MUST** parse rules as YAML 1.2.

### Maps

Each value in `map` is a JSONata expression, so it is a string. A YAML number such as `quantity: 1` is an error: write `quantity: "1"`.

- **The input** of every expression is the event's payload. `$` and `$$` are the payload.
- **A literal string needs JSONata's quotes inside YAML's:** `type: '"support_ticket"'`. Written as `type: support_ticket`, it is a path, and the check refuses it because the event has no field `support_ticket`.
- **A field whose expression gives nothing** (JSONata's undefined) is left out of the input. JSON `null` is a value, and it stays.
- **The input holds exactly the map's fields.** Nothing else is added.
- **A path over a one-item array gives the item, not an array.** `$.items.sku` gives `"A"` for one item and `["A","B"]` for two. That is JSONata's sequence rule. `[]` keeps an array: `$.items[].{"sku": sku, "qty": qty}` is an array for one item too.
- **Numbers are 64-bit floats,** as in JavaScript. An integer above 2^53 loses precision when an expression computes with it, so send ids as strings.
- **Each expression is bounded:** it fails after 100 ms, or when it builds a sequence of more than 100,000 items.
- **An expression that fails on an event,** such as `$.total + "x"`, fails that rule's call with `mapping_error`. The call isn't sent.

The hub makes each call a rule matches, and its calls follow no order, even for one app. Apps **MUST NOT** rely on an order.

### Checking a rule

A hub checks every rule against the apps' current manifests when the rule is applied, and refuses the rule if it would fail on an event. It reports every problem at once. Each problem points into the rule.

1. `on`'s app exists and declares the event, and `call`'s app exists and declares the action.
2. Every expression is JSONata.
3. Every field in `map` is declared by the action's input, and every field the input requires has an entry.
4. Every field an expression reads is declared by the event's payload. A name is declared by `properties`, a matching `patternProperties` or an `additionalProperties` schema, through `$ref`, `allOf`, `anyOf` and `oneOf`. Reading a field steps into arrays without saying so, as JSONata does.
5. Each expression is run on three samples of the payload, built from its schema, and the input it builds is checked against the shape of the action's input:
   - **one:** every declared property, and every array with one item
   - **two:** every declared property, and every array with two items
   - **least:** only required properties, every array with its `minItems` or one item, and `null` wherever the type allows it

A sample's value comes from the schema's `const`, its first `enum` value, its first `examples` value whose type fits, its `default` if its type fits, or a placeholder: `"text"`, `1` for an integer, `1.5` for a number, so that a number sent to an integer field is caught, `true` or `null`. `anyOf` and `oneOf` take their first branch, and nesting stops at a depth of 8. A recursive `$ref` is expanded at most twice on one path, where it first appears and once inside itself; where it would recur again, the value is left out. A sample reads at most 10,000 schema objects.

A shape keeps only what decides a value's structure: `type`, `properties`, `required`, `additionalProperties`, `patternProperties`, `items`, `prefixItems`, `$ref`, `allOf` and `anyOf`, with `oneOf` read as `anyOf`. What constrains values, such as `enum`, `pattern`, `format` or bounds, is checked when the call is made.

Step 5 is skipped, and the field reported as unchecked, when the expression may read input it doesn't name, as `$keys($)` and `**` do, or reads a value whose schema has no `type`, `const` or `enum`. Every field is unchecked when a sample of the payload would read more than 10,000 schema objects.

| Code               | At             | The rule breaks                                                                        |
| ------------------ | -------------- | -------------------------------------------------------------------------------------- |
| `app_not_found`    | `/on`, `/call` | The hub has no app with that id                                                        |
| `event_not_found`  | `/on`          | The app's current manifest doesn't declare the event                                   |
| `action_not_found` | `/call`        | The app's current manifest doesn't declare the action                                  |
| `mapping_syntax`   | `/map/<field>` | The expression isn't JSONata                                                           |
| `field_not_found`  | `/map/<field>` | The action's input doesn't declare the field                                           |
| `field_required`   | `/map`         | A field the input requires has no entry                                                |
| `source_not_found` | `/map/<field>` | The expression reads a field the event's payload doesn't declare. The message names it |
| `type_mismatch`    | `/map/<field>` | On some sample, the value has a shape the field doesn't accept                         |
| `value_missing`    | `/map/<field>` | The field is required, and the expression gives nothing on a sample                    |
| `mapping_error`    | `/map/<field>` | The expression fails on a sample, or on an event when the call is made                 |

A required field fed by an optional one is `value_missing`. A JSONata default fixes it: `$exists($.customer.name) ? $.customer.name : $.customer.email`.

## A. JSON Schema for manifests

The schemas are in this folder:

- [`manifest.schema.json`](manifest.schema.json), `$id` `https://koopla.dev/spec/0.1/manifest.schema.json`
- [`call.schema.json`](call.schema.json), `$id` `https://koopla.dev/spec/0.1/call.schema.json`, for the messages in [§7](#7-transport)
- [`event.schema.json`](event.schema.json), `$id` `https://koopla.dev/spec/0.1/event.schema.json`, for publishing an event ([§4](#publishing-an-event))
- [`rule.schema.json`](rule.schema.json), `$id` `https://koopla.dev/spec/0.1/rule.schema.json`, for rules ([§9](#9-rules))
- [`hub-api.schema.json`](hub-api.schema.json), `$id` `https://koopla.dev/spec/0.1/hub-api.schema.json`, for the hub's API in [§8](#8-the-hubs-api)

Add `"$schema": "https://koopla.dev/spec/0.1/manifest.schema.json"` to the top of `koopla.json` for completion and checks in your editor; the hub ignores it like any other unknown top-level field. Any JSON Schema 2020-12 validator that supports `$dynamicRef` can use the schemas, so you can check a manifest against `manifest.schema.json` before you publish it. They cover everything in this document except the three checks in [§5](#5-schemas), what the hub checks when an event arrives ([§4](#publishing-an-event)), and how a rule is checked against its apps ([§9](#checking-a-rule)). Rules take `"$schema": "https://koopla.dev/spec/0.1/rule.schema.json"` in the same way.

The `koopla` CLI checks a manifest in full. `koopla init` and `koopla pair` check `koopla.json` against the spec, the three checks in [§5](#5-schemas) included, before they use it, and `koopla pair` then publishes it to the hub. `koopla test` asks the hub what publishing it would do: which changes are breaking ([§6](#6-versioning-and-compatibility)) and which rules they would break.

The examples in this document are the first [conformance fixtures](fixtures/), and a test fails if they stop matching.

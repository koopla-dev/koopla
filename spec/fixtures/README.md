# Conformance fixtures

Shared fixtures that every Koopla implementation tests against: the hub in Go, and the SDK and CLI in TypeScript. Go reads them through `spec.Fixtures`; TypeScript reads them through the `@koopla/spec` package. The format is language-neutral, so any implementation can run them. [ADR-0004](../../docs/adr/0004-conformance-fixtures-checker-and-runner.md) records why it looks like this.

## Folders

| Folder                                   | Holds                                                                                      | Checked against                                                              |
| ---------------------------------------- | ------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------- |
| `manifests/valid`, `manifests/invalid`   | manifests                                                                                  | [`manifest.schema.json`](../manifest.schema.json) and §5                     |
| `calls/valid`, `calls/invalid`           | JSON-RPC requests, results and errors                                                      | [`call.schema.json`](../call.schema.json)                                    |
| `payloads/valid`, `payloads/invalid`     | values for one of a manifest's schemas: an action's input or output, or an event's payload | that manifest's schemas                                                      |
| `compat/breaking`, `compat/safe`         | pairs of manifest versions, the rules that use the app, and every change                   | the compatibility rules in [§6](../README.md#6-versioning-and-compatibility) |
| `signatures/valid`, `signatures/invalid` | signed calls as an app receives them                                                       | the authentication rules in [§7](../README.md#authentication)                |
| `events/valid`, `events/invalid`         | messages an app sends to publish an event                                                  | [`event.schema.json`](../event.schema.json)                                  |
| `rules/valid`, `rules/invalid`           | rules, as JSON                                                                             | [`rule.schema.json`](../rule.schema.json)                                    |
| `mappings/valid`, `mappings/invalid`     | a rule and the manifests of its apps                                                       | the checks of [§9](../README.md#checking-a-rule), in Go only                 |
| `mcp`                                    | an MCP server's tool list, and the actions and schemas it becomes                          | the rules of [§7, MCP servers](../README.md#mcp-servers), in Go only         |

Every file is `*.json`, apart from this README. No folder is empty, and there are no other folders: `mcp` holds its cases itself.

## Valid documents

A file in `manifests/valid/`, `calls/valid/`, `events/valid/` or `rules/valid/` is the document itself. The examples in [`spec/README.md`](../README.md) are fixtures: each one is marked with a `<!-- fixture: <path> -->` comment, and a test checks that it equals the file.

## Invalid documents

A file in `manifests/invalid/`, `calls/invalid/`, `events/invalid/` or `rules/invalid/` is a case with exactly these fields:

```json
{
  "description": "An action field the spec does not define is an error, so a typo such as timeout for timeoutMs is caught (§2).",
  "error": { "code": "schema", "at": "/actions/void_invoice/timeout" },
  "document": {
    "koopla": "0.1",
    "app": "invoicer",
    "version": "1.0.0",
    "transport": { "kind": "http", "url": "https://invoicer.example/koopla" },
    "actions": {
      "void_invoice": {
        "input": { "type": "object" },
        "output": { "type": "object" },
        "timeout": 5000
      }
    }
  }
}
```

- `description`: which rule the document breaks, citing the README section.
- `document`: a valid document with exactly one thing changed.
- `error.code`: what kind of rule it breaks.

  | Code                   | The document breaks                                                               |
  | ---------------------- | --------------------------------------------------------------------------------- |
  | `schema`               | its kind's JSON Schema                                                            |
  | `unresolved_ref`       | §5 check 1: a `$ref` names nothing in the manifest                                |
  | `input_not_object`     | §5 check 2: an action's input does not declare `"type": "object"`                 |
  | `pattern_not_portable` | §5 check 3: a `pattern` or a `patternProperties` name outside the portable syntax |

- `error.at`: an [RFC 6901](https://www.rfc-editor.org/rfc/rfc6901) JSON Pointer into `document`:

  | The problem is                                                                             | `at` points at                                         | Example                                         |
  | ------------------------------------------------------------------------------------------ | ------------------------------------------------------ | ----------------------------------------------- |
  | a value that breaks a rule: type, `const`, `enum`, `pattern`, a bound, a forbidden keyword | the value                                              | `/actions/void_invoice/timeoutMs`               |
  | a member that is not allowed: an unknown field, or a name that breaks a naming rule        | the member                                             | `/actions/voidInvoice`                          |
  | a required member that is missing                                                          | the object that should hold it                         | `/actions/void_invoice`                         |
  | `unresolved_ref`                                                                           | the `$ref` member                                      | `/actions/void_invoice/output/$ref`             |
  | `input_not_object`                                                                         | the action's `input`                                   | `/actions/void_invoice/input`                   |
  | `pattern_not_portable`                                                                     | the `pattern` value, or the `patternProperties` member | `/actions/submit/input/properties/code/pattern` |

A fixture for `unresolved_ref`, `input_not_object` or `pattern_not_portable` must pass the JSON Schema, so it tests the code check and nothing else.

## Payloads

A file in `payloads/valid/` or `payloads/invalid/` checks one value against one of a manifest's schemas:

```json
{
  "description": "format is an annotation, so a billTo that is not an email address still passes (§5).",
  "manifest": "manifests/valid/invoicer.json",
  "schema": "/actions/create_invoice/input",
  "value": { "billTo": "not-an-email", "amount": 10, "currency": "EUR" }
}
```

- `manifest`: the path of a fixture in `manifests/valid/`.
- `schema`: a JSON Pointer into that manifest, to an action's `input` or `output` or to an event's `payload`.
- An invalid case adds `error`, as above. Its `at` points into `value`, and its code is `schema`.

## Mappings

A file in `mappings/valid/` or `mappings/invalid/` checks one rule against the manifests of the apps it names, as a hub does when the rule is applied ([§9](../README.md#checking-a-rule)):

```json
{
  "description": "A map that reads a field the event doesn't declare is refused, and the problem names it (§9).",
  "manifests": ["manifests/valid/shop.json", "manifests/valid/invoicer.json"],
  "rule": {
    "rule": "invoice-on-order",
    "on": "shop.order.paid",
    "call": "invoicer.create_invoice",
    "map": {
      "billTo": "$.customer.emial",
      "amount": "$.total",
      "currency": "$.currency"
    }
  },
  "error": { "code": "source_not_found", "at": "/map/billTo" }
}
```

- `manifests`: the paths of fixtures in `manifests/valid/`, the current manifests of the hub's apps. An app the list leaves out doesn't exist.
- `rule`: a valid rule.
- An invalid case adds `error`. Its `at` points into `rule`, and its code is one of §9's: `app_not_found`, `event_not_found`, `action_not_found`, `mapping_syntax`, `field_not_found`, `field_required`, `source_not_found`, `type_mismatch`, `value_missing` or `mapping_error`.

Only the hub checks maps, in Go, so only Go has a subject for these cases. The TypeScript runner checks that each case is well formed.

## Compatibility pairs

A file in `compat/breaking/` or `compat/safe/` is one change from one manifest version to the next, the rules that use the app, and every change the pair has ([ADR-0020 §6](../../docs/adr/0020-compatibility-checker-findings-and-rule-use.md#6-the-fixtures)):

```text
{
  "description": "Remove a field (§6): create_invoice's input loses currency, which invoice-on-order maps.",
  "rules": [
    { "rule": "invoice-on-order", "on": "shop.order.paid", "call": "invoicer.create_invoice", "map": { … } }
  ],
  "findings": [
    {
      "code": "field_removed",
      "effect": "breaking",
      "at": "/actions/create_invoice/input",
      "path": ["currency"],
      "rules": [{ "rule": "invoice-on-order", "fields": ["currency"] }]
    }
  ],
  "before": <a whole manifest at version 1.2.0>,
  "after": <the same manifest at 2.0.0, without currency in create_invoice's input>
}
```

- Both manifests are valid and written out in full.
- `description` starts with the §6 row the pair covers. Every row has at least one pair.
- `after.version` bumps the major version in `breaking/` and the minor version in `safe/`.
- `rules`: valid rules that name `before.app` at `on`, `call` or both. The other app needs no manifest. Every case has the same four, and one adds a fifth.
- `findings`: every change, in the checker's order: by `at`, then `path` name by name, a path before the longer paths it starts, then `code`. Each has:
  - `code`: what changed

    | Code                                 | The change                                                                                    |
    | ------------------------------------ | --------------------------------------------------------------------------------------------- |
    | `action_removed`, `action_added`     | an action is gone, or new                                                                     |
    | `event_removed`, `event_added`       | an event is gone, or new                                                                      |
    | `field_removed`, `field_added`       | a property is gone, or new                                                                    |
    | `required_added`, `required_removed` | a property on both sides is now required, or no longer                                        |
    | `type_changed`                       | the types differ                                                                              |
    | `values_changed`                     | the `const` or `enum` values differ                                                           |
    | `constraint_changed`                 | a bound, `pattern` or `multipleOf` differs                                                    |
    | `schema_changed`                     | a keyword compared whole differs, such as `anyOf` or `not`, or something deeper than 8 levels |

  - `effect`: `breaking` or `safe`, by §6. The folder is `breaking/` when any finding is.
  - `at`: a JSON Pointer to the action or event, for `action_` and `event_` codes, and otherwise to its `input`, `output` or `payload`. It names something in `before` or `after`.
  - `path`: the field, as member names from the root of that value. Steps into arrays are implicit, as in a map (§9). Empty for the root and for a whole action or event.
  - `rules`: the rules that use the change (§6, "Which rules a change affects"), sorted by `rule`. Each lists in `fields` the map entries that read or set the field, sorted, or none when the rule uses it as a whole.

  A checker also gives each finding a one-line `reason` for people. Fixtures leave it out.

## MCP tool lists

A file in `mcp/` is one MCP server's tool list and what a hub makes of it ([§7, MCP servers](../README.md#mcp-servers), [ADR-0025 §3](../../docs/adr/0025-mcp-servers-as-apps-lifecycles-tools-versions-and-pairing.md#3-tools-become-actions-specmcptools-spec-7)):

```text
{
  "description": "A pattern the checker refuses is dropped and listed in relaxed (§7) …",
  "tools": [
    { "name": "sign_up", "description": "Create an account", "inputSchema": { … } }
  ],
  "actions": { "sign_up": { "description": "Create an account", "input": { … }, "output": { "$ref": "#/schemas/ToolContent" } } },
  "schemas": { "ToolContent": { … }, "sign_up_Handle": { "type": "string" } },
  "skipped": [],
  "relaxed": [
    { "tool": "sign_up", "at": "/actions/sign_up/input/properties/email/pattern" },
    { "tool": "sign_up", "at": "/schemas/sign_up_Handle/pattern" }
  ]
}
```

- `tools`: the tools as a `tools/list` result holds them, with only the members the hub reads: `name`, `title`, `description`, `inputSchema`, `outputSchema` and `annotations` (`title`, `readOnlyHint`, `idempotentHint`, `destructiveHint`, `openWorldHint`).
- `actions` and `schemas`: the manifest's, which together pass the checker. `schemas` is `{}` when there are none.
- `skipped`: the tools that are not actions, each with its `tool` and its `code`, sorted by tool, then code. Each tool is an action or a skip.

  | Code                                                                   | The tool                                                                                                      |
  | ---------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
  | `name_invalid`                                                         | has a name that becomes empty, starts with a digit or is longer than 64 characters                            |
  | `name_collision`                                                       | becomes the same action name as another tool                                                                  |
  | `keyword_unsupported`                                                  | uses `items` as an array, `additionalItems` or `dependencies`                                                 |
  | `schema_name_invalid`                                                  | moves a schema into `schemas` under a name longer than 64 characters, or one two different schemas would have |
  | `schema`, `unresolved_ref`, `input_not_object`, `pattern_not_portable` | breaks the checker, with that code ([Invalid documents](#invalid-documents))                                  |

- `relaxed`: the patterns dropped from kept tools, each with its `tool` and `at`, a JSON Pointer to where the pattern was in the manifest, sorted by tool, then at.

A hub also gives each skip and relaxed pattern a one-line `message` for people. Fixtures leave it out. `mcp/docs-search.json` becomes the actions of `manifests/valid/mcp-server.json`, and `mcp/mailer.json`'s `send_email` those of `manifests/valid/mcp-stdio.json`, so the two sets agree.

## Signatures

A file in `signatures/valid/` or `signatures/invalid/` is one call as an app receives it over HTTPS, with the app's clock:

```json
{
  "description": "The signature covers the app id, so a call signed for invoicer fails at shop (§7).",
  "error": { "code": "no_matching_signature" },
  "publicKeys": ["whpk_ebVWLo/mVPlAeLES6KmLp5AfhTrmlb7X4OORC60ElmQ="],
  "endpoint": "shop",
  "now": 1796570415,
  "headers": {
    "webhook-id": "call_8f2k1",
    "webhook-timestamp": "1796570415",
    "webhook-signature": "v2a,MTlFnxzTfXrCV6fYciyjD9HR9uq20Jv4qCoUz0iZQnVhBfqMl9Hl3ZAOx9DdZL8eKpGZGC5tWLXl+SwGYVAKDQ=="
  },
  "body": "{\"jsonrpc\":\"2.0\",\"id\":\"call_8f2k1\",…}"
}
```

- `publicKeys`: the hub's keys, as `GET /api/v1/call-keys` lists them.
- `endpoint`: the id of the app that received the call.
- `now`: the app's clock, in seconds since the Unix epoch.
- `headers`: the request's headers, by name. Names are case-insensitive, and a case may write them in any case.
- `body`: the request's body, a string sent as its UTF-8 bytes.
- A valid case adds `secretKey`, the `whsk_` key it was signed with, so an implementation can also check that it signs the same: Ed25519 signatures are deterministic.
- An invalid case adds `error`, with only a `code` from the table in [§7](../README.md#authentication). Apart from the change its description names, it is a valid case.

The keys are made up for the fixtures, and the signatures were made with the official [`standardwebhooks`](https://www.npmjs.com/package/standardwebhooks) library. `spec/test/callsig.test.ts` checks every case with that library too. To add a case, sign it with the key from any valid case, using `WebhookAsymmetricSigner` from `standardwebhooks` or `spec/callsig`.

## How an implementation passes

- **Valid document or payload:** no problems.
- **Invalid document or payload:** it refuses the input, and one of the problems it reports has the expected `code` and `at`. Other problems may come with it, because a value that matches no branch of a `oneOf` fails in every branch.
- **Mapping:** as for a document, with the problems pointing into the rule.
- **Compatibility pair:** it reports exactly the case's findings, in order, each with a one-line `reason`. Only Go has a subject for these; the TypeScript runner checks that each case is well formed, as for mappings.
- **MCP tool list:** it makes exactly the case's actions and schemas, skips the case's tools with their codes and relaxes its patterns, in order, each with a one-line `message`. Only Go has a subject for these; the TypeScript runner checks that each case is well formed.
- **Valid signature:** it verifies the call, and signing the case's id, timestamp and body with `secretKey` gives one of the signatures in `webhook-signature`.
- **Invalid signature:** it refuses the call with the expected `code`.

An implementation reports one problem per failing JSON Schema keyword:

- Keywords that only combine others (`allOf`, `anyOf`, `oneOf`, `not`, `if`, `then`, `else`, `$ref`, `$dynamicRef`) are not problems themselves; the keywords that failed inside them are. When nothing failed inside, as with a `not` whose schema matched or a `oneOf` that two branches matched, the combining keyword is the problem, at its value.
- `contains` is a problem at the array, and the keyword inside it that failed on each item is a problem at that item.
- `additionalProperties`, `unevaluatedProperties` and `propertyNames` give one problem per member, at the member.

The payload cases against `manifests/valid/forms.json` cover each of these rules.

The runners in `spec/conformance` (Go) and `@koopla/spec/conformance` (TypeScript) do all of this. The hub, the SDK and the CLI each run them in CI with `make conformance`. Signatures run against `spec/callsig` and `@koopla/spec/callsig`, which the hub and the SDK use.

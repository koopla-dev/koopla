# Conformance fixtures

Shared fixtures that every Koopla implementation tests against: the hub in Go, and the SDK and CLI in TypeScript. Go reads them through `spec.Fixtures`; TypeScript reads them through the `@koopla/spec` package. The format is language-neutral, so any implementation can run them. [ADR-0004](../../docs/adr/0004-conformance-fixtures-checker-and-runner.md) records why it looks like this.

## Folders

| Folder                                 | Holds                                                                                      | Checked against                                                              |
| -------------------------------------- | ------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------- |
| `manifests/valid`, `manifests/invalid` | manifests                                                                                  | [`manifest.schema.json`](../manifest.schema.json) and §5                     |
| `calls/valid`, `calls/invalid`         | JSON-RPC requests, results and errors                                                      | [`call.schema.json`](../call.schema.json)                                    |
| `payloads/valid`, `payloads/invalid`   | values for one of a manifest's schemas: an action's input or output, or an event's payload | that manifest's schemas                                                      |
| `compat/breaking`, `compat/safe`       | pairs of manifest versions, labelled by their folder                                       | the compatibility rules in [§6](../README.md#6-versioning-and-compatibility) |

Every file is `*.json`, apart from this README. No folder is empty, and there are no other folders. Rules and event messages get folders when the spec defines their schemas.

## Valid documents

A file in `manifests/valid/` or `calls/valid/` is the document itself. The examples in [`spec/README.md`](../README.md) are fixtures: each one is marked with a `<!-- fixture: <path> -->` comment, and a test checks that it equals the file.

## Invalid documents

A file in `manifests/invalid/` or `calls/invalid/` is a case with exactly these fields:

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

  | Code               | The document breaks                                               |
  | ------------------ | ----------------------------------------------------------------- |
  | `schema`           | its kind's JSON Schema                                            |
  | `unresolved_ref`   | §5 check 1: a `$ref` names nothing in the manifest                |
  | `input_not_object` | §5 check 2: an action's input does not declare `"type": "object"` |

- `error.at`: an [RFC 6901](https://www.rfc-editor.org/rfc/rfc6901) JSON Pointer into `document`:

  | The problem is                                                                             | `at` points at                 | Example                             |
  | ------------------------------------------------------------------------------------------ | ------------------------------ | ----------------------------------- |
  | a value that breaks a rule: type, `const`, `enum`, `pattern`, a bound, a forbidden keyword | the value                      | `/actions/void_invoice/timeoutMs`   |
  | a member that is not allowed: an unknown field, or a name that breaks a naming rule        | the member                     | `/actions/voidInvoice`              |
  | a required member that is missing                                                          | the object that should hold it | `/actions/void_invoice`             |
  | `unresolved_ref`                                                                           | the `$ref` member              | `/actions/void_invoice/output/$ref` |
  | `input_not_object`                                                                         | the action's `input`           | `/actions/void_invoice/input`       |

A fixture for `unresolved_ref` or `input_not_object` must pass the JSON Schema, so it tests the code check and nothing else.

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

## Compatibility pairs

A file in `compat/breaking/` or `compat/safe/` is one change from one manifest version to the next:

```text
{
  "description": "Make an input field required (§6): dueDate becomes required.",
  "before": <a whole manifest at version 1.0.0>,
  "after": <the same manifest at 2.0.0, with dueDate in the input's required list>
}
```

- Both manifests are valid and written out in full.
- `description` starts with the §6 row the pair covers. Every row has at least one pair.
- `after.version` bumps the major version in `breaking/` and the minor version in `safe/`.

## How an implementation passes

- **Valid document or payload:** no problems.
- **Invalid document or payload:** it refuses the input, and one of the problems it reports has the expected `code` and `at`. Other problems may come with it, because a value that matches no branch of a `oneOf` fails in every branch.
- **Compatibility pair:** it classifies the change as the folder says.

An implementation reports one problem per failing JSON Schema keyword:

- Keywords that only combine others (`allOf`, `anyOf`, `oneOf`, `not`, `if`, `then`, `else`, `$ref`, `$dynamicRef`) are not problems themselves; the keywords that failed inside them are. When nothing failed inside, as with a `not` whose schema matched or a `oneOf` that two branches matched, the combining keyword is the problem, at its value.
- `contains` is a problem at the array, and the keyword inside it that failed on each item is a problem at that item.
- `additionalProperties`, `unevaluatedProperties` and `propertyNames` give one problem per member, at the member.

The payload cases against `manifests/valid/forms.json` cover each of these rules.

The runners in `spec/conformance` (Go) and `@koopla/spec/conformance` (TypeScript) do all of this. The hub, the SDK and the CLI each run them in CI with `make conformance`.

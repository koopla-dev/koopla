# ADR-0003: The spec: layout, versioning and how packages use it

- **Status:** Accepted
- **Date:** 2026-12-06
- **Issue:** BORG-390

## Context

The manifest is the contract every app publishes, and everything else in Koopla is built on it. Three groups read the spec:

- app developers, who read the prose and validate their manifest
- the implementations: the hub in Go, and the SDK and CLI in TypeScript
- the shared fixtures, which keep those implementations in agreement

[ADR-0001](0001-monorepo-layout-and-toolchain.md) made `spec/` both a Go package and an npm package that only export files. It left three questions to this issue: how `spec/` is laid out, how the schema is versioned, and how Go and TypeScript code is derived from the schemas or checked against them. The quality bar rules out the easy answer: contracts are generated from `spec/` or checked against it, never hand-copied.

## Decision

### 1. Layout

```text
spec/
├── README.md              the specification (normative prose, examples)
├── manifest.schema.json   JSON Schema for a manifest
├── call.schema.json       JSON Schema for the JSON-RPC messages of one action call
├── manifest.messages.json plain messages for manifest.schema.json's patterns and length limits (§4)
├── spec.go                Go package spec: embeds the schemas and the fixtures
├── spec_test.go           checks that schemas, fixtures and README agree (§5)
├── validate/              Go checker (ADR-0004)
├── conformance/           Go conformance runner (ADR-0004)
├── src/, test/            TypeScript checker and runner (ADR-0004)
├── package.json           @koopla/spec: ships the same files to TypeScript
└── fixtures/              see fixtures/README.md and ADR-0004
    ├── README.md
    ├── manifests/         valid/ and invalid/
    ├── calls/             valid/ and invalid/
    ├── payloads/          valid/ and invalid/
    └── compat/            breaking/ and safe/
```

- `README.md` is the specification. The schemas check every rule JSON Schema can express. README §5 lists the few rules it can't, and implementations check those in code. When the prose and a schema disagree, one of them has a bug, and the fix goes into `spec/` in one PR.
- The website's spec page (BORG-416) is rendered from `README.md`, not written a second time.
- There is one schema per kind of document. Apps publish manifests, and the hub and apps exchange calls at runtime. `call.schema.json` takes the action-name rule from `manifest.schema.json` through `$ref` instead of repeating it.
- Fixture folders are named `<kind>/valid/` and `<kind>/invalid/`, where the kind matches a schema. [ADR-0004](0004-conformance-fixtures-checker-and-runner.md) adds `invalid/` folders, payloads and compatibility pairs, says how an invalid fixture names the error it expects, and adds the checker and runner packages to `spec/`.

### 2. Versioning

- **The spec version** is `MAJOR.MINOR`. A manifest names it in its `koopla` field, and the schema's `$id` carries it: `https://koopla.dev/spec/0.1/manifest.schema.json`. `koopla` is a `const`, so each schema accepts exactly one spec version.
- **`spec/` holds the current version.** When a later version is released, the previous version's schemas move to `spec/<version>/` unchanged, and a hub that still accepts that version embeds them.
- **0.1 is a draft until the first public release (P3).** Until then it changes in place, without a version bump, because no manifest outside this repo depends on it. The release freezes it. After that, any change to a schema is a new spec version. A minor version only adds: every manifest that was valid stays valid and means the same. Anything else is a new major version.
- **Hubs refuse spec versions they don't know.** A hub MUST refuse a manifest whose `koopla` version it doesn't support, with an error that lists the versions it does.
- **Strict by default.** Anything 0.1 forbids can be allowed later in a minor version. Anything it allows can only be forbidden in a major version. So:
  - Unknown top-level fields are ignored, as the Spec artboard says. That lets a manifest carry `$schema` for editor completion.
  - Inside `transport`, actions and events, unknown fields are errors. `"timeout": 5000` is a typo for `timeoutMs`, and it should fail rather than silently fall back to the default. Since a hub refuses unknown spec versions, no newer manifest needs that slack.
- **A manifest's own `version`** is a semantic version of its contract, classified by the compatibility rules in README §6. It is separate from the spec version.

### 3. Embedded schemas: JSON Schema 2020-12 with local `$ref` only

- Every input, output, payload and shared schema in a manifest is checked against the 2020-12 meta-schema. The meta-schema is extended through `"$dynamicAnchor": "meta"`, the extension point that 2020-12 defines for this purpose, so the rules below apply to every subschema at any depth, not only to the top level:
  - `$ref` must start with `#/schemas/`.
  - `$id`, `$schema`, `$anchor`, `$dynamicAnchor` and `$dynamicRef` are not allowed.

  A manifest is then complete on its own, and its schemas can be compared statically for the compatibility rules in README §6.

- `$ref` resolves against the manifest: `#/schemas/Invoice` is the `Invoice` entry of `schemas`. Implementations build that resource from the manifest's `schemas` (plus `actions` and `events` when they compile a schema in place). They never load the whole manifest as a schema document, because a top-level `$schema` would change its dialect.
- `format` is an annotation, never an assertion, which is the 2020-12 default. Validators differ in which formats they check and how, and the same payload must pass or fail the same way in Go and TypeScript.
- An action's input is always a JSON object, because JSON-RPC `params` must be an object or an array. The schema requires an input schema to declare `"type": "object"` or to `$ref` a shared schema. Implementations check that the shared schema declares it.

### 4. How packages use the spec

| Consumer         | Reads                    | Through                                                                     | Validates with                             |
| ---------------- | ------------------------ | --------------------------------------------------------------------------- | ------------------------------------------ |
| hub (Go)         | schemas, fixtures        | `spec.ManifestSchema`, `spec.CallSchema`, `spec.Fixtures` (`go:embed`)      | `github.com/santhosh-tekuri/jsonschema/v6` |
| SDK and CLI (TS) | schemas, types, fixtures | `@koopla/spec/manifest.schema.json`, `@koopla/spec/call.schema.json`, types | Ajv 8, `ajv/dist/2020`                     |
| website (P3)     | `README.md`              | rendered at build time                                                      | n/a                                        |
| editors          | `manifest.schema.json`   | the manifest's `$schema` field                                              | the editor's own                           |

**Data both checkers read.** A table the checkers share, such as `manifest.messages.json` (the plain message for each `pattern` in the manifest schema, keyed by the JSON Pointer of its subschema, and for each length keyword, with `{limit}` where the limit goes), is a JSON file in `spec/` read the same way as the schemas: Go through a `go:embed` variable in package `spec` (`spec.ManifestMessages`), TypeScript through a JSON import that the build copies into `dist/`. Neither language copies its entries or generates code from it, and each checker fails on a key that names no pattern in the schema (BORG-453, BORG-455).

**Validators.** Both support JSON Schema 2020-12 with `$dynamicRef`, which the extension in §3 needs, and both were run on the same 45 valid and invalid manifests and calls while writing this ADR. They agreed on every one. The Go validator also compiled action schemas against the example manifest the way §3 describes.

- Go: `santhosh-tekuri/jsonschema/v6` (Apache-2.0, pure Go) bundles the meta-schemas, so it never fetches from the network. Register each schema under its `$id` before compiling, so `call.schema.json` can resolve its reference into `manifest.schema.json`. It doesn't assert `format` unless asked to. This ADR approves it for the hub. The hub uses it only through `spec/validate` (ADR-0004).
- TypeScript: Ajv 8 with `new Ajv2020({ validateFormats: false, allErrors: true })` (`allErrors` added by ADR-0004). Both schemas compile with no warnings in Ajv's default strict mode. Leave Ajv's opt-in `strictRequired` off, because it flags the input-schema rule in §3.

**Types.**

- **Go: no generated structs.** The hub's `domain` package defines its own manifest types, with validated value types such as the app id, event name and version. It decodes a manifest only after the schema has accepted it, so the structure is checked against `spec/`, not re-implemented in Go. From BORG-393 on, the hub's conformance subject checks that every valid fixture decodes and every invalid one is refused (ADR-0004 §5). Generated Go structs would mirror the JSON (pointer fields, `any` for the transport union) rather than the domain. The manifest's own shape is small and only changes with a spec version.
- **TypeScript: generated and committed.** A script in `@koopla/spec` generates `.d.ts` types from the schemas with `json-schema-to-typescript`, mapping embedded schemas to a single `JSONSchema` type. The output is committed, and CI fails when it is stale. The SDK and CLI import `Manifest` and its parts from `@koopla/spec`, and nobody writes those interfaces by hand. Committing the output makes type changes show up in PR diffs. They compile with the rest of `@koopla/spec` (ADR-0004). The generator lands with the first package that imports the types, not before. That is the dashboard, which reads the hub API's types ([ADR-0008 §5](0008-dashboard-serving-live-updates-and-theming.md#5-the-contract-lives-in-spec)). BORG-398 adds the manifest and call schemas to it.

**Publishing.** `@koopla/spec` is published from P3 together with the SDK and CLI, because both depend on it at runtime: the CLI validates manifests with the schema, and the SDK's types come from it. Two MIT packages depending on an Apache-2.0 package is fine. ADR-0001 §7 is reworded in this PR to say that permissive licences may depend on each other.

### 5. The spec checks itself

`spec/spec_test.go` runs in `make test` and fails when:

- a schema doesn't compile, which includes failing the 2020-12 meta-schema, or its `$id` doesn't match its file name and the spec version in `koopla`
- a `json` code block in `README.md` isn't preceded by a `<!-- fixture: <path> -->` comment, or isn't equal as JSON to that fixture

The conformance runners ([ADR-0004](0004-conformance-fixtures-checker-and-runner.md)) check every fixture against the schemas and the folder layout, in Go and in TypeScript. So every JSON example in the README is a fixture, and every fixture passes the schema. Examples can't drift from fixtures, and fixtures can't drift from the schemas.

## Options considered

- **Generate the README from the schema.** A schema can't hold the prose, rationale and examples a reader needs, and generated prose reads badly. Rejected. The README examples are checked against the fixtures instead (§5).
- **Check embedded schemas only as `"type": ["object", "boolean"]` and enforce the local-`$ref` rule in code.** The schema would be simpler, but every validator, including the CLI's and editors', would accept remote `$ref`s and malformed keywords until code that only the hub runs caught them. Rejected in favour of the meta-schema extension (§3), which works in both chosen validators.
- **Allow any local `$ref` (`^#`).** Inside a shared schema, `#/$defs/Line` reads as "my own `$defs`" but would resolve against the manifest root and fail later as an unresolvable reference. Requiring `#/schemas/` turns that into a clear validation error. Rejected.
- **Ignore unknown fields everywhere.** Rejected for nested objects; see §2.
- **Generated Go structs** (go-jsonschema, quicktype). Rejected; see §4.
- **Hand-written TypeScript types, checked by tests.** The TypeScript types are the SDK's public authoring API and must match the schema exactly. Generating them guarantees that without a test to maintain. Rejected.
- **Versioned folders from the start (`spec/0.1/`).** There is only one version to keep apart, and the issue asks for `spec/manifest.schema.json`. The folder appears when 0.1 is frozen and 0.2 starts. Deferred.
- **Validate fixtures with Ajv in this PR instead of Go.** Rejected for now; see §5.

## Consequences

- The hub, SDK and CLI read the same schema bytes. A contract change is one PR to `spec/`, and every consumer picks it up.
- Each implementation needs a JSON Schema 2020-12 validator that supports `$dynamicRef`. The two chosen ones do. A later SDK, such as Python in P4, has to pick one that does too; [Bowtie](https://bowtie.report) shows which.
- Schemas written by generators or MCP servers often use `#/$defs/...` and `$schema`. The SDK and the MCP adapter (P2) normalise them by moving shared definitions into `schemas`, rewriting their `$ref`s and dropping `$schema`.
- `format` never fails validation, so an app that needs, for example, a real email address checks it in its own code.
- 0.1 can change in place until P3. After the release, a fix to the schema means a new spec version.
- The `$id` URLs should resolve once the website exists (BORG-416), so that editors can load the schema from `$schema`. Until then they are names only.

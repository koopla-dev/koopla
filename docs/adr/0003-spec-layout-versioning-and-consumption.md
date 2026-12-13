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
├── problem-codes.json     every problem code a hub or an app sends, for the hub, the SDK and the error pages (ADR-0028 §6)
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
- The website's spec page (BORG-416) is rendered from `README.md`, not written a second time ([ADR-0028 §4](0028-docs-spec-and-changelog-pages.md#4-the-spec-page-rendered-from-kooplaspec-versioned-every-schema-linkable)).
- There is one schema per kind of document. Apps publish manifests, and the hub and apps exchange calls at runtime. `call.schema.json` takes the action-name rule from `manifest.schema.json` through `$ref` instead of repeating it.
- Fixture folders are named `<kind>/valid/` and `<kind>/invalid/`, where the kind matches a schema. [ADR-0004](0004-conformance-fixtures-checker-and-runner.md) adds `invalid/` folders, payloads and compatibility pairs, says how an invalid fixture names the error it expects, and adds the checker and runner packages to `spec/`.

### 2. Versioning

- **The spec version** is `MAJOR.MINOR`. A manifest names it in its `koopla` field, and the schema's `$id` carries it: `https://koopla.dev/spec/0.1/manifest.schema.json`. `koopla` is a `const`, so each schema accepts exactly one spec version.
- **`spec/` holds the current version.** When a later version is released, the previous version's `README.md` and schemas move to `spec/<version>/` unchanged, so the site keeps a page for every version (ADR-0028 §4), and a hub that still accepts that version embeds them.
- **0.1 is a draft until the first public release (P3).** Until then it changes in place, without a version bump, because no manifest outside this repo depends on it. The release freezes it. After that, any change to a schema is a new spec version. A minor version only adds: every manifest that was valid stays valid and means the same. Anything else is a new major version.
- **What a spec version covers** ([ADR-0031 §8](0031-websocket-transport-sessions-offline-hold-and-sdk.md#8-the-spec-and-spec-versions-after-01)). It is the version of the documents a manifest's `koopla` field names: the manifest, call, event and rule schemas, and every fixture's verdict. A change that keeps all of those is made to the current version in place, and its PR's changelog names it. That covers a hub API route, a problem code, a transport binding the spec left to a later draft, and a description. Any change to a document schema's rules is still a new spec version.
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
- **Patterns use a portable syntax** (BORG-436). Go's `regexp` (RE2) and JavaScript's `RegExp` accept different patterns, and some patterns both accept still match differently. Tested on Go 1.27 and Node 24:

  | Pattern         | Go                                                | JavaScript (`u` flag)     |
  | --------------- | ------------------------------------------------- | ------------------------- |
  | `^(?!x)`        | refuses it                                        | lookahead                 |
  | `(?i)abc`       | case-insensitive                                  | refuses it                |
  | `\@`            | `@`                                               | refuses it                |
  | `a{1001}`       | refuses it                                        | 1001 times                |
  | `.`             | matches `\r` and U+2028                           | doesn't match them        |
  | `\s`            | ASCII whitespace only                             | also `\v`, U+00A0, U+3000 |
  | `a{01}`         | the text `a{01}`                                  | `a` once                  |
  | `\d`, `\w`, `$` | ASCII digits, ASCII word characters, the very end | the same                  |

  So:
  - Every `pattern`, and every name under `patternProperties`, in a manifest's schemas **and in the spec's own schemas** is a _portable pattern_. README §5 gives the grammar. It is the token list that JSON Schema 2020-12 Core §6.4 recommends (characters, sets and ranges, `*` `+` `?` and counted repetition with their lazy forms, `^`, `$`, groups and `|`), plus escaped syntax characters, `\t` `\n` `\v` `\f` `\r`, `.`, `\d` `\w` `\s` and their negations, and `\p{…}` and `\P{…}` with a Unicode General_Category short name. `Cs` is left out: Go reads a lone surrogate in JSON as U+FFFD and JavaScript keeps it, so `\p{Cs}` can't match the same way.
  - Limits keep every portable pattern inside what both engines compile: at most 1000 characters (code points), counts from 0 to 1000 with no leading zeros, and nested counts that multiply to at most 1000, which is Go's own rule. Go also refuses programs over about 3.3 million instructions; the worst 1000-character patterns repeated 1000 times stay under it.
  - A portable pattern means what it means in ECMA-262 with the `u` flag, JSON Schema's dialect. The README lists the characters `.`, `\d`, `\w` and `\s` match, so no implementation depends on its engine's defaults.
  - README §5 check 3 refuses any other pattern with the code `pattern_not_portable`, at the `pattern` value or the `patternProperties` member ([ADR-0004 §1](0004-conformance-fixtures-checker-and-runner.md#1-an-invalid-fixture-names-a-code-and-a-location)). It walks every schema, including shared schemas no action uses, and runs before any engine compiles a pattern. A manifest is then accepted or refused by the syntax alone, the same way in every implementation.
  - **TypeScript** compiles portable patterns with Ajv's native `RegExp` and the `u` flag (Ajv's default `unicodeRegExp`). Nothing changes there.
  - **Go** gives every `jsonschema.Compiler` in `spec/validate` one regexp engine, through `Compiler.UseRegexpEngine`, and the `patternProperties` lookup in `shape.go` calls the same function. It parses the portable pattern and compiles its RE2 equivalent, rewriting the three tokens whose meaning differs: `.` becomes `[^\n\r\x{2028}\x{2029}]`, and `\s` and `\S` become explicit classes (inside a set, their ranges). Everything else passes through unchanged. The hub keeps RE2's linear-time matching. The spec's own schemas get the same engine, so the `[^\s]` in `transport.url` stops meaning ASCII whitespace in Go only.
  - The syntax can grow in a minor version (§2), such as with `\b` or named groups, when each addition has fixtures that both languages pass.

- An action's input is always a JSON object, because JSON-RPC `params` must be an object or an array. The schema requires an input schema to declare `"type": "object"` or to `$ref` a shared schema. Implementations check that the shared schema declares it.

### 4. How packages use the spec

| Consumer         | Reads                    | Through                                                                     | Validates with                             |
| ---------------- | ------------------------ | --------------------------------------------------------------------------- | ------------------------------------------ |
| hub (Go)         | schemas, fixtures        | `spec.ManifestSchema`, `spec.CallSchema`, `spec.Fixtures` (`go:embed`)      | `github.com/santhosh-tekuri/jsonschema/v6` |
| SDK and CLI (TS) | schemas, types, fixtures | `@koopla/spec/manifest.schema.json`, `@koopla/spec/call.schema.json`, types | Ajv 8, `ajv/dist/2020`                     |
| website (P3)     | `README.md`, schemas     | rendered and published at build time (ADR-0028 §4)                          | n/a                                        |
| editors          | `manifest.schema.json`   | the manifest's `$schema` field                                              | the editor's own                           |

> Python reads the spec through `koopla-spec` in `spec/python/`: the same schema files and message tables, packaged with it rather than copied, checked with python-jsonschema's `Draft202012Validator` ([ADR-0033 §10](0033-python-sdk-api-schemas-transports-packaging-and-init.md#10-koopla-spec-the-python-checker-signatures-and-runner-in-spec)).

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
- **An ECMA-262 engine in Go** (`dlclark/regexp2` in ECMAScript mode through `UseRegexpEngine`, option 2 in BORG-436). It would accept lookaround and backreferences, but it backtracks. The hub runs each app's patterns on every call and event that reaches the app, so one pattern such as `(a+)+$` could stall the shared hub, and a match timeout would make the same value pass or fail depending on load. It wouldn't close the gap either: regexp2's ECMAScript mode is .NET's reading of ECMA-262, not V8's `u` mode, so it accepts `(?i)` and escapes such as `\@` that Ajv refuses. JavaScript engines also differ by version: `(?i:…)` compiles in Node 24 but not in Node 22, the SDK's minimum. Every later implementation, such as the Python SDK in P4, would need an ECMA-262 engine as well. Rejected in favour of the portable syntax (§3).
- **RE2's dialect everywhere** (`re2js` behind Ajv's `code.regExp`). Go and TypeScript would agree, but on a dialect that isn't JSON Schema's, so editors and other validators would disagree with the hub about the same manifest. The SDK would also carry a regex engine into every app. Rejected.
- **A syntax each engine reads natively, with no rewriting.** It would have to leave out `.` and `\s`, which most real patterns use. Rejected in favour of rewriting three tokens in Go.
- **Check the syntax in `manifest.schema.json`**, with a pattern that matches patterns. A regular expression can't check balanced groups or nested counts, the pattern would be unreadable, and its message could only say "not portable". Rejected for a §5 check that names the construct and where it is.
- **Accept any pattern both engines compile, and document how they differ.** The hub would refuse values that the SDK accepted, as `.` and `\s` show. Rejected.

## Consequences

- The hub, SDK and CLI read the same schema bytes. A contract change is one PR to `spec/`, and every consumer picks it up.
- Each implementation needs a JSON Schema 2020-12 validator that supports `$dynamicRef`. The two chosen ones do. A later SDK, such as Python in P4, has to pick one that does too; [Bowtie](https://bowtie.report) shows which.
- Schemas written by generators or MCP servers often use `#/$defs/...` and `$schema`. The SDK and the MCP adapter (P2) normalise them by moving shared definitions into `schemas`, rewriting their `$ref`s and dropping `$schema`. For MCP tools, `spec/mcptools` does it ([ADR-0025 §3](0025-mcp-servers-as-apps-lifecycles-tools-versions-and-pairing.md#3-tools-become-actions-specmcptools-spec-7)).
- `format` never fails validation, so an app that needs, for example, a real email address checks it in its own code.
- A pattern can't use lookaround, backreferences, named groups, flags or `\b`. The checker names the construct and its position, so the CLI and SDK can report it before the hub does. Schemas from generators or MCP servers that use them are refused with `pattern_not_portable`, and the MCP adapter (P2) decides whether to drop or rewrite those patterns. It drops a `pattern` and skips a tool with such a `patternProperties` key ([ADR-0025 §3.3](0025-mcp-servers-as-apps-lifecycles-tools-versions-and-pairing.md#3-tools-become-actions-specmcptools-spec-7)).
- `\p{…}` follows each platform's Unicode tables. Go 1.27 and Node 24 both have Unicode 17, but an older runtime may not know a newly assigned character, and then `\p{L}` doesn't match it there. The same holds for any validator that supports `\p{…}`.
- 0.1 can change in place until P3. After the release, a fix to the schema means a new spec version.
- The `$id` URLs should resolve once the website exists (BORG-416), so that editors can load the schema from `$schema`. Until then they are names only. ADR-0028 §4 publishes each schema at its `$id`.

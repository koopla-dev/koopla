# ADR-0004: Conformance fixtures, the spec checker and the runner

- **Status:** Accepted
- **Date:** 2026-12-06
- **Issue:** BORG-391

## Context

[ADR-0003](0003-spec-layout-versioning-and-consumption.md) put the spec's examples in `spec/fixtures/` and left four questions to BORG-391:

- how an invalid fixture names the error it expects
- the file format for compatibility pairs (README §6)
- which kinds of fixture spec 0.1 has
- the runner that the hub, the SDK and the CLI call to check themselves

The expected error has to mean the same thing in Go and in TypeScript, which use different validators (ADR-0003 §4). We ran `santhosh-tekuri/jsonschema` v6.0.3 and Ajv 8 on 31 manifests and calls, each broken in one place. They agree on pass or fail every time, but they report the error in different places:

- Go reports every node of its error tree, including the document root, so `""` matches any invalid document. Ajv reports the failing keywords, plus the `oneOf` or `anyOf` that contains them.
- Both report an unknown field at the object that holds it, not at the field itself.
- Go reports a bad member name (a `propertyNames` failure) at the wrong location: the error keeps a slice that the validator overwrites later ([upstream #276](https://github.com/santhosh-tekuri/jsonschema/issues/276), unfixed in the latest release). An action called `voidInvoice` is reported at `/transport`, and the hub would pass that on to the app's developer. §1 pins a fixed build of the validator.

## Decision

### 1. An invalid fixture names a code and a location

Each file in an `invalid/` folder is a case:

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

- `description` says which rule the document breaks and cites the README section.
- `document` is the whole document: a valid document with exactly one thing changed.
- `error.code` comes from a closed list:

  | Code                                                                                                                                                                                 | The document breaks                                                                                                                                                                                               | Kinds     |
  | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------- |
  | `schema`                                                                                                                                                                             | its kind's JSON Schema                                                                                                                                                                                            | all       |
  | `unresolved_ref`                                                                                                                                                                     | README §5 check 1: a `$ref` names nothing in the manifest                                                                                                                                                         | manifests |
  | `input_not_object`                                                                                                                                                                   | README §5 check 2: an action's input does not declare `"type": "object"`                                                                                                                                          | manifests |
  | `pattern_not_portable`                                                                                                                                                               | README §5 check 3: a `pattern` or `patternProperties` name outside the portable syntax ([ADR-0003 §3](0003-spec-layout-versioning-and-consumption.md#3-embedded-schemas-json-schema-2020-12-with-local-ref-only)) | manifests |
  | `app_not_found`, `event_not_found`, `action_not_found`, `mapping_syntax`, `field_not_found`, `field_required`, `source_not_found`, `type_mismatch`, `value_missing`, `mapping_error` | README §9: a rule checked against its apps' manifests ([ADR-0010 §5](0010-events-and-rules.md#5-the-apply-time-check))                                                                                            | mappings  |

  A new code goes into this table, the fixtures README and both checkers in one PR.

- `error.at` is an [RFC 6901](https://www.rfc-editor.org/rfc/rfc6901) JSON Pointer into `document`. It points at:
  - **a value that breaks a rule** (type, `const`, `enum`, `pattern`, a bound, or a keyword the spec forbids): the value, such as `/actions/void_invoice/timeoutMs` or `/schemas/Invoice/properties/id/$id`
  - **a member that is not allowed** (an unknown field, or a name that breaks a naming rule): the member, such as `/transport/timeout` or `/actions/voidInvoice`
  - **a missing required member**: the object that should hold it, such as `/actions/void_invoice` for a missing `output`, or `""` for a missing `transport`
  - for `unresolved_ref`, the `$ref` member, for `input_not_object`, the action's `input`, and for `pattern_not_portable`, the `pattern` value or the `patternProperties` member

An implementation passes an invalid fixture when it refuses the document and one of the problems it reports has the expected code and `at`. It may report other problems too, because a value that matches no branch of a `oneOf` fails in every branch. It passes a valid fixture when it reports no problems.

Checkers turn validator output into problems the same way in every language:

- One problem per failing keyword. Keywords that only combine others (`allOf`, `anyOf`, `oneOf`, `not`, `if`, `then`, `else`, `$ref`, `$dynamicRef`) are not problems themselves; the keywords that failed inside them are.
- A combining keyword with nothing failing inside it is the problem itself, at its value: a `not` whose schema matched, or a `oneOf` that more than one branch matched.
- `contains` is a problem at the array. When it fails, the keyword inside it failed on each item, and those failures are problems too, as Ajv reports them. `maxContains` has no failures inside.
- `additionalProperties`, `unevaluatedProperties` and `propertyNames` give one problem per member, at the member.
- Each problem also has a `message` for people. Fixtures never compare messages. The one exception is plain messages, which both checkers give in the same words. A failed `pattern` or length limit (`minLength`, `maxLength`) of the manifest schema gets its message from `spec/manifest.messages.json` ([ADR-0003 §4](0003-spec-layout-versioning-and-consumption.md#4-how-packages-use-the-spec)). A length limit says the limit the validator read from the schema, such as "must be at most 64 characters". A name that breaks `propertyNames` gets the plain messages of the rules it broke, length limits first and then the pattern, joined by `; `, in any schema. An empty value that breaks `minLength` has no `pattern` problem at the same location, in any schema: it would only repeat that the value is empty. A value with characters that breaks both has both. `spec/testdata/plain-messages.json` lists these messages for every invalid manifest and payload fixture, keyed by its path in `spec/fixtures`, and a test in each language compares its checker with it, so the two can't drift. Other patterns and length limits in calls, rules and an app's own schemas keep the validator's message.
- A `pattern_not_portable` problem says what breaks the syntax and where, in the same words in both checkers: `must be a portable pattern: "(?!" at character 2 is a lookahead`. Characters are Unicode code points counted from 1, never bytes or UTF-16 units. The message names the first thing in the pattern that breaks the syntax, or says `must be a portable pattern: at most 1000 characters`. `spec/testdata/plain-messages.json` lists these messages too, so the two checkers can't drift.

With these rules, the two validators produced the same set of locations for all 31 documents above and for 8 values checked against a manifest's schemas. The checkers built in BORG-391 produce the same set of locations as each other for every fixture: 155 manifests, calls and payloads.

**Go pins a fixed validator for #276.** v6.0.3 is still the latest release and #276 is still open, so `go.mod` replaces `github.com/santhosh-tekuri/jsonschema/v6` with the head commit of upstream fix PR [#260](https://github.com/santhosh-tekuri/jsonschema/pull/260), `80604bd`, which is v6.0.3 plus that one commit (BORG-435). Go can't fetch a commit that lives only in a pull request from the upstream module path, so the commit is pushed unchanged to the `fix-276-propertynames-location` branch of our fork, [koopla-dev/jsonschema](https://github.com/koopla-dev/jsonschema), and the `replace` names its pseudo-version, `github.com/koopla-dev/jsonschema/v6 v6.0.0-20260628181842-80604bd040ad`. The fork has no tags, hence `v6.0.0` in the pseudo-version. We picked #260 over the other open fix, [#269](https://github.com/santhosh-tekuri/jsonschema/pull/269): both pass our conformance suites and upstream's own tests, but #260 also passes #269's regression test, while #269 fails #260's, which checks the keyword location as well. With the fix the validator reports a bad name at the object that holds it, and the checker puts the problem at the member, as in TypeScript, in the manifest schema and in an app's own schemas alike. It needs no code of its own for this (BORG-478 and BORG-391 each had a workaround; BORG-435 removed the last one). The fixtures for bad action, event and schema names and the payload fixture `property-name-empty.json` fail without the fix, so they guard the pin. A `replace` applies only when this module is the main module, which the hub always is; a module that imported `spec/validate` would get v6.0.3 and its wrong locations. When upstream tags a release that fixes #276, we drop the `replace` and require that release.

### 2. Compatibility pairs

```text
fixtures/compat/
├── breaking/   pairs whose change is breaking
└── safe/       pairs whose change is safe
```

Each file holds one pair:

```text
{
  "description": "Make an input field required (§6): dueDate becomes required.",
  "before": <a whole manifest at version 1.0.0>,
  "after": <the same manifest at 2.0.0, with dueDate in the input's required list>
}
```

- The folder is the label, as with `valid/` and `invalid/`, so the label can't disagree with the file.
- `before` and `after` are whole manifests, written out in full, and both must be valid. The runner checks them.
- There is at least one pair for each row of the §6 table, plus one where the change is inside a shared schema reached through `$ref`. Each `description` starts with the row it covers.
- `after.version` bumps the major version in a breaking pair and the minor version in a safe one, so each pair is also an example of §6 versioning.
- The label applies to the change as a whole. [ADR-0020 §6](0020-compatibility-checker-findings-and-rule-use.md#6-the-fixtures) adds `rules` and `findings` (which field, which rule uses it, and why) to this format and to the runner.

### 3. Kinds in spec 0.1

| Folder                                   | Holds                                                                                      | Checked against                          |
| ---------------------------------------- | ------------------------------------------------------------------------------------------ | ---------------------------------------- |
| `manifests/valid`, `manifests/invalid`   | manifests                                                                                  | `manifest.schema.json` and the §5 checks |
| `calls/valid`, `calls/invalid`           | JSON-RPC requests, results and errors                                                      | `call.schema.json`                       |
| `payloads/valid`, `payloads/invalid`     | values for one of a manifest's schemas: an action's input or output, or an event's payload | that manifest's schemas (ADR-0003 §3)    |
| `compat/breaking`, `compat/safe`         | pairs of manifest versions                                                                 | the compatibility checker (P2)           |
| `signatures/valid`, `signatures/invalid` | signed calls as an app receives them (added by ADR-0009 §8)                                | `spec/callsig`, `@koopla/spec/callsig`   |

The `valid/` files of manifests and calls stay plain documents, so the README's examples are still fixtures (ADR-0003 §5). Every other file is a case object. A payload case names a manifest fixture and a pointer to one of its schemas:

```json
{
  "description": "format is an annotation, so a billTo that is not an email address still passes (§5).",
  "manifest": "manifests/valid/invoicer.json",
  "schema": "/actions/create_invoice/input",
  "value": { "billTo": "not-an-email", "amount": 10, "currency": "EUR" }
}
```

- `manifest` is the path of a fixture in `manifests/valid/`. `schema` points at an action's `input` or `output`, or at an event's `payload`.
- An invalid payload case adds `error`, and its `at` points into `value`.
- Case files have no other fields. The run fails if a case file has an unknown field, if there is a file other than `*.json` (apart from `README.md` at the root), or if a folder is empty or unknown.

**Sample events land as payloads.** Spec 0.1 defines what an event carries, through its `payload` schema, but not the message an app sends to publish it. Payload fixtures also test ADR-0003 §3, resolving a `$ref` against the manifest, in both languages before the hub (BORG-395) and the SDK (BORG-398) depend on it. Until now that was only tried in Go. In TypeScript, each manifest gets its own Ajv instance with strict mode off (§4).

**Rules and event messages wait for their spec.** Neither has a schema in 0.1, and a fixture with no schema to check it against tests nothing. Two languages read each of them: the CLI applies rules and the hub runs them, and the SDK publishes events and the hub receives them. So their schemas go into `spec/` before any code reads them, at the latest as the first PR of BORG-396, the first issue that needs them. They follow this ADR: `rules/` and `events/` folders with `valid/` and `invalid/`, plus new codes for what JSON Schema can't express, such as a mapping that names a field the event doesn't have. [ADR-0010 §10](0010-events-and-rules.md#10-what-goes-into-spec) defines them, with a third kind, `mappings/`, for a rule checked against its apps' manifests.

### 4. One checker per language, in `spec/`

The rules for turning validator output into problems, the §5 checks and compiling a manifest's schemas are too subtle to write more than once in each language. They live next to the schemas, together with the runner:

|         | Go                                         | TypeScript                 |
| ------- | ------------------------------------------ | -------------------------- |
| checker | `spec/validate` (package `validate`)       | `@koopla/spec/validate`    |
| runner  | `spec/conformance` (package `conformance`) | `@koopla/spec/conformance` |
| source  | `spec/validate/`, `spec/conformance/`      | `spec/src/`, `spec/test/`  |

> Python has the same in `spec/python/`: `koopla_spec.validate` and `koopla_spec.conformance` ([ADR-0033 §10](0033-python-sdk-api-schemas-transports-packaging-and-init.md#10-koopla-spec-the-python-checker-signatures-and-runner-in-spec)).

**The checker is production code.** The hub, SDK and CLI check manifests, calls and values with it, and wrap its problems in their own typed errors. The hub core, SDK and CLI ADRs decide how they wrap them. In both languages it offers:

- checking a manifest, which returns either every problem or the manifest's compiled schemas, ready to check a value against an action's input or output or an event's payload
- checking a call message
- `Problem { code, at, message }` and the codes from §1

Go reports problems through a typed error, `*validate.InvalidError`. TypeScript returns them as a value. The signatures:

|                 | Go (`spec/validate`)                                          | TypeScript (`@koopla/spec/validate`)                                    |
| --------------- | ------------------------------------------------------------- | ----------------------------------------------------------------------- |
| manifest        | `Manifest(data []byte) (*CheckedManifest, error)`             | `checkManifest(doc): { ok: true, manifest } \| { ok: false, problems }` |
| call            | `Call(data []byte) error`                                     | `checkCall(doc): readonly Problem[]`                                    |
| value           | `(*CheckedManifest).Check(schema string, value []byte) error` | `CheckedManifest.check(schema, value): readonly Problem[]`              |
| schema pointers | `ActionInput`, `ActionOutput`, `EventPayload`                 | `actionInput`, `actionOutput`, `eventPayload`                           |
| other errors    | `ErrNotJSON`, `ErrUnknownSchema` (wrapped, for `errors.Is`)   | `UnknownSchemaError` (thrown); the input is already parsed              |

- A value is checked against the schema at a JSON Pointer into the manifest, the same pointer a payload fixture names, such as `/actions/create_invoice/input`.
- Problems are sorted by location, code and message, without duplicates, so output is stable.
- The §5 checks run only on a manifest that passes the JSON Schema, so they never see a malformed one.
- A schema that passes the meta-schema and the §5 checks but that the validator still can't compile is a `schema` problem at that schema's pointer. Patterns no longer reach that path: README §5 check 3 refuses every pattern outside the portable syntax first, and both engines compile every pattern inside it ([ADR-0003 §3](0003-spec-layout-versioning-and-consumption.md#3-embedded-schemas-json-schema-2020-12-with-local-ref-only)).

- **Go.** `spec/validate` wraps `santhosh-tekuri/jsonschema/v6`, and the hub uses the validator only through it. That answers the question ADR-0003 §4 left to the hub core ADR.
- **Go, enforced.** depguard forbids `santhosh-tekuri/jsonschema/v6` outside `spec/validate`.
- **TypeScript.** Ajv 8, created as `new Ajv2020({ validateFormats: false, allErrors: true })`. `allErrors` is new: without it Ajv stops at the first failure in each schema, while the Go validator reports them all. The spec's own schemas compile in Ajv's default strict mode. An app's schemas compile in a fresh instance per manifest with `strict: false`, because JSON Schema allows keywords it doesn't define, such as `"x-widget"`, and the Go validator accepts them (fixture `manifests/valid/unknown-schema-keywords.json`).
- **`@koopla/spec` gets a build step** (`tsc -b` to `dist/`) and Ajv as a dependency. Until now it shipped only files (ADR-0001 §3). The checker imports the schema files with `with { type: "json" }`, so the build's root is `spec/`: the output is `dist/src/*.js` with copies of the schemas in `dist/`, and `./validate` and `./conformance` are exported from there. `make test` and `make conformance` build it first (`make build-spec`). The generated types (ADR-0003 §4) compile with the rest.

**The runner in Go:**

```go
package conformance

// Subject is the code under test. Leave a field nil for a kind the package
// does not handle. Manifest, Call and Payload return nil to accept their
// input, and an error that is or wraps a *validate.InvalidError to refuse it.
type Subject struct {
	Manifest func(doc []byte) error
	Call     func(doc []byte) error
	Payload  func(manifest []byte, schema string, value []byte) error
	Compare  func(before, after []byte) (Verdict, error)
}

type Verdict string

const (
	Safe     Verdict = "safe"
	Breaking Verdict = "breaking"
)

// Run checks s against every fixture of the kinds it handles, one subtest per
// fixture.
func Run(t *testing.T, s Subject)

// Checker is the subject backed by spec/validate, for stand-ins (§5).
func Checker() Subject
```

**The runner in TypeScript:**

```ts
export interface Subject {
  readonly manifest?: (doc: unknown) => Awaitable<readonly Problem[]>;
  readonly call?: (doc: unknown) => Awaitable<readonly Problem[]>;
  readonly payload?: (
    manifest: unknown,
    schema: string,
    value: unknown,
  ) => Awaitable<readonly Problem[]>;
  readonly compare?: (before: unknown, after: unknown) => Awaitable<Verdict>;
}

export function conformanceCases(subject: Subject): readonly ConformanceCase[];

export interface ConformanceCase {
  readonly name: string;
  readonly check: () => Promise<void>;
}

// The subject backed by @koopla/spec/validate, for stand-ins (§5).
export const checker: Required<Omit<Subject, "compare">>;
```

A package's test is then `it.each(conformanceCases(subject))("$name", ({ check }) => check())`.

- Go takes raw bytes, so the hub decodes JSON its own way. TypeScript takes the parsed value.
- Go subjects return an `error` rather than a list of problems, so a package's own typed errors, which wrap `*validate.InvalidError`, can be the subject directly. The runner finds the problems with `errors.As`, and fails a case that is refused with any other error.
- The Go runner follows `testing/slogtest.Run`. The TypeScript runner returns cases rather than registering tests, so `@koopla/spec` doesn't depend on Vitest.
- A case is named after its fixture's path under `spec/fixtures`, the same in both languages, so CI logs can be compared line by line.
- The run fails if the subject handles no kind, if a kind it handles has an empty folder, or if the fixture tree breaks §3. If the subject has `Manifest`, a compat case also checks that both sides pass it, and a payload case checks that its manifest does. Compat cases run when the subject has `Manifest` or `Compare`.
- The runner also checks each fixture itself: an expected `at` must name something in the document or value, a payload's `schema` must name an input, output or payload of its manifest, and a compat pair must bump the version as §2 says. `spec_test.go` checks that every row of README §6 has a pair whose description starts with it.
- The runner is test support, so production code never imports it. depguard forbids `spec/conformance` outside `_test.go` files, and ESLint forbids `@koopla/spec/conformance` outside `test/`.

### 5. Who runs the suite

| Package | Conformance test                            | Subject today                           | Changes to its own code in                                                                                                                                                                                    |
| ------- | ------------------------------------------- | --------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| spec    | `spec/conformance`, `spec/test/conformance` | the checker                             | (none: this tests the checker itself)                                                                                                                                                                         |
| hub     | `hub/internal/conformance`                  | the checker: manifests, calls, payloads | BORG-393 (manifests), BORG-395 (calls, payloads; [ADR-0009 §9](0009-hub-calls-to-apps.md#9-conformance)), BORG-408 (compat; [ADR-0020 §7](0020-compatibility-checker-findings-and-rule-use.md#7-the-runners)) |
| SDK     | `sdk-js/test/conformance`                   | the checker: manifests, calls, payloads | BORG-398                                                                                                                                                                                                      |
| CLI     | `cli/test/conformance`, new                 | the checker: manifests                  | BORG-400 (manifests). Never for compat: `koopla test` asks the hub ([ADR-0020 §1](0020-compatibility-checker-findings-and-rule-use.md#1-one-go-package-speccompat))                                           |

> [ADR-0033 §14](0033-python-sdk-api-schemas-transports-packaging-and-init.md#14-conformance-and-tests) adds `koopla-spec`'s run (`spec/python/tests`) and the Python SDK's (`sdk-py/tests/conformance`), which uses the SDK's own code from its first PR.

- Until a package has its own code for a kind, its subject for that kind is the checker, so the wiring already runs in CI. When a PR gives a package its own path for a kind, such as the hub's publish endpoint decoding into domain types after the check, it switches that kind's subject in the same PR. Until then, each stand-in is marked with the issue that replaces it, such as `TODO(BORG-393)`, and QA checks for it.
- `make conformance` runs `./spec/conformance`, `./hub/internal/conformance` and the `conformance` script of every package, now including `@koopla/spec` and `@koopla/cli`. `make test` leaves them out. CI's `conformance` job already runs `make conformance`.
- `spec_test.go` keeps its `$id` and README checks. Its valid-fixture and folder checks move into the runner, which now runs them in both languages.

## Options considered

- **Expect the validator's keyword or message.** The validators name keywords and nest errors differently, messages always differ, and neither tells a user where to look. Rejected in favour of a code and a location.
- **Use the validators' raw locations.** This is simpler, but `""` would match in Go, unknown fields would point at their parent, and #276 would put name errors in the wrong place. Rejected in favour of the rules in §1.
- **A sidecar file per invalid fixture, or one index file per folder.** This would keep invalid fixtures as plain documents, but two files per case can drift apart, and an index file collects merge conflicts. Rejected in favour of one case file.
- **Several expected errors per fixture.** Each fixture breaks one rule, so one is enough. Deferred until a fixture needs more.
- **A `verdict` field instead of `breaking/` and `safe/` folders.** It would work as well, but folders match `valid/` and `invalid/`. Rejected.
- **JSON Patch for `after`.** It would be shorter, but it needs a library in each language and is harder to read. Rejected.
- **Rules fixtures now, against a draft format in the fixtures README.** A format that isn't a schema in `spec/` can't check anything. Rejected; see §3.
- **A test-only reference checker, with each package writing its own.** That means two copies per language of the error rules and the §5 checks, or three in TypeScript once both the SDK and the CLI have one. Conformance would catch drift, but one copy can't drift. Rejected.
- **A separate private package for the TypeScript runner.** It would keep `@koopla/spec` free of a build, but the checker needs one anyway, and a published runner lets other implementations test themselves. Rejected.
- **Work around #276 in the Go checker.** The checker checked every name again in a vocabulary of its own and ignored the validator's `propertyNames` errors. It worked, but it was code to maintain and to explain, kept for a bug that already had a fix. Used until BORG-435, then replaced by the pin in §1.
- **Wait for an upstream release.** Nothing has shipped since v6.0.3, and #276 has had fixes waiting for months. Rejected in favour of the pin, which goes when a release lands.
- **Our own fix in the fork.** It would be ours to maintain. Rejected: upstream's PR #260 passes our fixtures as it is.

## Consequences

- Every implementation reports a problem as a code and a JSON Pointer, so the hub, CLI and dashboard can say what is wrong and where. The CLI's stable error codes (BORG-399) can build on the codes in §1.
- `@koopla/spec` now has a build and a runtime dependency, Ajv. The Go `spec/validate` package carries the validator dependency for the hub. ADR-0001 §3 and §9 and ADR-0003 §1, §4 and §5 now point here.
- A new kind of document, such as rules or event messages, arrives in one PR to `spec/` with its schema, its fixtures, any new codes and support in both checkers.
- Until a package switches its subject, its conformance run proves only the wiring and the fixtures, not the package's own behaviour. §5 lists the issues that switch them.
- Go builds the validator from our fork's copy of upstream PR #260 until upstream releases a fix for #276. The fork carries only that commit and needs no other upkeep; when a release lands, we move to it and can archive the fork.
- Go and TypeScript accept the same patterns and match them the same way, because both checkers allow only the portable syntax and Go rewrites the three tokens whose meaning differs (ADR-0003 §3). Fixtures cover each construct the syntax refuses and each token the rewrite changes.
- Other implementations, such as the Python SDK in P4 or third-party hubs, can run the fixtures with a runner of their own, because the format is language-neutral. [ADR-0033 §10](0033-python-sdk-api-schemas-transports-packaging-and-init.md#10-koopla-spec-the-python-checker-signatures-and-runner-in-spec) adds Python's checker and runner to `spec/` as `koopla-spec`, and §14 runs the Python SDK's own code against the fixtures.

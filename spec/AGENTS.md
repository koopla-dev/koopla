# spec/: guide for coding agents

The Koopla contract: the manifest, call, event and rule JSON Schemas, the specification, the shared conformance fixtures, and the checker, call signatures, rule maps, compatibility checker, MCP tool translation and runner every implementation uses. It is one Go package tree (`github.com/koopla-dev/koopla/spec/...`), one npm package (`@koopla/spec`) and one Python distribution (`koopla-spec`, in `python/`) over the same files. Apache-2.0.

Read before changing anything here:

- [`README.md`](README.md): the specification itself
- [`fixtures/README.md`](fixtures/README.md): the fixture folders and case format
- [ADR-0003](../docs/adr/0003-spec-layout-versioning-and-consumption.md): layout, versioning, and how packages read the spec
- [ADR-0004](../docs/adr/0004-conformance-fixtures-checker-and-runner.md): error codes and locations, the checker and the runner
- [ADR-0020](../docs/adr/0020-compatibility-checker-findings-and-rule-use.md): the compatibility checker, its findings and the compat fixtures
- [ADR-0025](../docs/adr/0025-mcp-servers-as-apps-lifecycles-tools-versions-and-pairing.md): MCP servers as apps, and how their tools become actions
- [ADR-0033 §10](../docs/adr/0033-python-sdk-api-schemas-transports-packaging-and-init.md#10-koopla-spec-the-python-checker-signatures-and-runner-in-spec): `koopla-spec`, the Python checker, call signatures and runner

## Commands

Run from the repo root.

```sh
make build-spec                           # tsc -b spec: builds dist/, which the SDK and CLI conformance tests import
pnpm --filter @koopla/spec generate       # regenerate src/types/ after changing a schema
go test -race -shuffle=on ./spec/...      # Go unit and conformance tests
pnpm --filter @koopla/spec test           # TS unit tests
pnpm --filter @koopla/spec conformance    # TS conformance tests
uv run pytest spec/python/tests           # Python unit and conformance tests
uv run mypy spec/python && uv run lint-imports
golangci-lint run ./spec/...
pnpm exec eslint --max-warnings 0 spec
pnpm exec prettier --check spec
make check                                # before you push
```

## Boundaries

- It imports nothing else in the repo, and every implementation depends on it. A change here reaches the hub, SDK and CLI in the same PR.
- Apache-2.0, so it never imports AGPL code.
- The JSON Schema validators stay inside the checker: `santhosh-tekuri/jsonschema` only in `validate/` (depguard), Ajv only in `src/`, python-jsonschema only in `python/koopla_spec/validate.py`, `_keywords.py` and `_problems.py` (import-linter).
- `koopla-spec` reads the spec's files from its wheel: `pyproject.toml`'s `force-include` maps them in, never as copies. An editable install doesn't see them, so the uv workspace installs it with `editable = false`, and `uv run` rebuilds it whenever a `*.json`, a fixture or a `.py` file changes. It replaces six of python-jsonschema's keywords (`_keywords.py`) so patterns are portable and each problem sits where ADR-0004 §1 puts it, and keeps the 2020-12 meta-schemas without `$schema` so those keywords hold in every subschema.
- `src/types/` is generated from the schemas by `scripts/types.ts` and exported as `@koopla/spec/types` ([ADR-0003 §4](../docs/adr/0003-spec-layout-versioning-and-consumption.md#4-how-packages-use-the-spec)). Never edit it: change the schema and run `generate`. `test/types.test.ts` fails when it is stale.
- Call signatures (`callsig/`, `@koopla/spec/callsig`, `koopla_spec.callsig`) are Standard Webhooks `v2a`, with each language's own Ed25519: Go's `crypto/ed25519`, Web Crypto in TypeScript so edge runtimes can verify, and `cryptography` in Python ([ADR-0009 §8](../docs/adr/0009-hub-calls-to-apps.md#8-signed-calls-borg-444)). The hub signs with it and the SDK verifies with it. `standardwebhooks` is a dev dependency only, for the test that checks every signature fixture with the official library.
- Rule maps (`mapping/`) are JSONata, compiled, applied and checked against manifests with [gnata](https://github.com/RecoLabs/gnata) ([ADR-0010 §4](../docs/adr/0010-events-and-rules.md#4-maps-jsonata-through-gnata)). Only `mapping/` imports gnata (depguard). It is Go only until a TypeScript reader needs maps, and the `mappings/` fixtures test it through the runner's `Mapping`. The parts of the check that read a manifest's schemas are `CheckedManifest.Lookup`, `Samples` and `CheckShape` in `validate/`.
- The compatibility checker (`compat/`) compares two versions of a manifest and finds the rules that use each change ([ADR-0020](../docs/adr/0020-compatibility-checker-findings-and-rule-use.md)). It is Go only and pure: it imports `validate`, `mapping` and `internal/jsonpointer`, reads what a map reads through `Mapping.Reads`, and only `conformance/` imports it in `spec/`. The hub reaches it, and `koopla pair` and `koopla test` reach it through the hub. The TypeScript runner checks only the form of the `compat/` fixtures.
- MCP tool lists become actions and schemas in `mcptools/`, by README §7's "MCP servers" ([ADR-0025 §3](../docs/adr/0025-mcp-servers-as-apps-lifecycles-tools-versions-and-pairing.md#3-tools-become-actions-specmcptools-spec-7)). It is Go only and pure: it imports `validate` and `internal/jsonpointer`, walks schemas with `validate.WalkSchema`, and checks what it builds with `validate.Manifest`, so the hub never publishes a manifest its checker refuses. It reads tools, not the protocol: only the hub's `transport/mcp` imports an MCP SDK (depguard). Only `conformance/` imports it in `spec/`, and the hub reaches it through `domain`. The `mcp/` fixtures test it through the runner's `MCP`; the TypeScript runner checks only their form.
- The runner (`conformance/`, `@koopla/spec/conformance`, `koopla_spec.conformance`) is test support. Production code imports the checker; only tests import the runner (depguard, ESLint, import-linter). The Python runner checks the `compat/`, `mappings/` and `mcp/` fixtures only through the subject's manifest and rule checks; Go and TypeScript check their finer form.

## Changing the contract

- A contract change is one PR that keeps the schema, the README prose, the fixtures, every checker (Go, TypeScript and Python) and the generated types in agreement. A new error code also goes into the code tables in ADR-0004 §1 and `fixtures/README.md`.
- The Go, TypeScript and Python checkers report the same `code` and `at` for every fixture. Run all three conformance suites.
- `manifest.messages.json` holds the plain messages of `manifest.schema.json`, so neither checker shows a person a regular expression or the validator's wording. Go reads it as `spec.ManifestMessages`, TypeScript through `src/messages.ts`. Never copy its words into code.
  - `patterns`: one message for every `pattern`, keyed by the pointer of its subschema. `test/messages.test.ts` fails when one is missing or a key names no pattern; the Go checker panics on such a key.
  - `lengths`: the message for a `minLength` or `maxLength`, for a limit of 1 (`one`) and any other (`other`), with `{limit}` where the limit the validator read from the schema goes. Every length limit in the manifest schema gets it, and a name gets it in any schema. Other length limits in an app's own schemas, calls and rules keep the validator's message. `test/messages.test.ts` and `validate/messages_test.go` fail when a length limit in the manifest schema has no fixture case.
  - An empty value that breaks `minLength` gets no `pattern` problem at the same location, in any schema ([ADR-0004 §1](../docs/adr/0004-conformance-fixtures-checker-and-runner.md#1-an-invalid-fixture-names-a-code-and-a-location)). Go reads the length from the validator's error; TypeScript reads the value from Ajv's error, so `src/validate.ts` keeps Ajv's `verbose` on.
- Every rule on a name under `propertyNames` (a `pattern`, `minLength` or `maxLength`) has a plain message, so a bad name never shows just "property name must be valid". `test/messages.test.ts` fails when a name gets a rule without one.
- `testdata/plain-messages.json` holds every plain-message problem of every invalid manifest and payload fixture, keyed by its path in `fixtures/`: patterns, length limits and `pattern_not_portable`. After changing a fixture or a message, regenerate it with `go test ./spec/validate -run TestPlainMessagesMatchTypeScript -update`; `test/messages.test.ts` and `python/tests/test_messages.py` then fail if the TypeScript or Python checker disagrees.
- Patterns use the portable syntax of README §5 ([ADR-0003 §3](../docs/adr/0003-spec-layout-versioning-and-consumption.md#3-embedded-schemas-json-schema-2020-12-with-local-ref-only)). `validate/pattern.go`, `src/pattern.ts` and `python/koopla_spec/_pattern.py` parse it with the same steps; change all three together. `testdata/patterns.json` lists patterns and the message each gets, and every language's tests read it. Python compiles every pattern through `compile_pattern`, never `re.search` on the raw string: it rewrites `.`, `\s`, `\S`, `$` and `\p{…}` to mean what they mean in ECMA-262, and compiles with `re.ASCII` for `\d` and `\w`. Go compiles every pattern, in the spec's schemas too, through `compilePattern`, never `regexp.Compile`: it rewrites `.`, `\s` and `\S` to mean what they mean in ECMA-262.
- `problem-codes.json` lists every problem `code` a hub or an app's SDK sends over HTTP: `codes` maps each, in alphabetical order, to its `status` by sender (`hub`, `app` or both) and a one-line `summary` ([ADR-0028 §6](../docs/adr/0028-docs-spec-and-changelog-pages.md#6-the-cli-reference-and-the-error-pages)). Go reads it as `spec.ProblemCodes`, TypeScript as `@koopla/spec/problem-codes.json`, and the site makes an error page per code from it. A code the hub or the SDK starts sending goes into it in the same PR: `hub/internal/transport/httpapi`'s `TestProblemCodesAreInTheCatalogue` fails otherwise, the SDK's `problem()` takes only codes listed for apps, and `test/problem-codes.test.ts` checks its form.
- Every `json` block in `README.md` follows a `<!-- fixture: <path> -->` comment and equals that fixture; `spec_test.go` checks it.
- Spec 0.1 is a draft and changes in place until the P3 release ([ADR-0003 §2](../docs/adr/0003-spec-layout-versioning-and-consumption.md#2-versioning)).

## Designs

- `design/source/Spec.dc.html` (`design/artboards/site/spec.png`): `README.md` carries this artboard's content. The page itself belongs to the website (P3), which renders it from `README.md`.

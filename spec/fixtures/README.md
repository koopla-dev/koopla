# Conformance fixtures

Shared fixtures that every Koopla package tests against: the hub in Go and the SDK in TypeScript. Go reads them through `spec.Fixtures`; TypeScript reads them through the `@koopla/spec` package.

Each folder holds one kind of document, checked by one schema ([ADR-0003](../../docs/adr/0003-spec-layout-versioning-and-consumption.md)):

| Folder       | Schema                                            | Holds                                 |
| ------------ | ------------------------------------------------- | ------------------------------------- |
| `manifests/` | [`manifest.schema.json`](../manifest.schema.json) | manifests                             |
| `calls/`     | [`call.schema.json`](../call.schema.json)         | JSON-RPC requests, results and errors |

- Every `*.json` file in a `valid/` folder passes its schema. `spec/spec_test.go` checks this, and fails on an empty `valid/` folder or a folder with no schema.
- The examples in [`spec/README.md`](../README.md) are fixtures. Each one is marked with a `<!-- fixture: <path> -->` comment, and the test checks that it equals the file.
- BORG-391 adds the `invalid/` folders, the remaining cases and the conformance runners. Until then the runners in the hub and the SDK only check that each fixture parses as JSON (ADR-0001 §9).

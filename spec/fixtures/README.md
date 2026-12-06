# Conformance fixtures

Shared fixtures that every Koopla package tests against: the hub in Go and the SDK in TypeScript.

This folder is empty until BORG-391 adds the real fixtures. Until then the conformance runners pass with zero fixtures (ADR-0001 §9).

Each fixture is a `*.json` file. Go reads them through `spec.Fixtures`; TypeScript reads them through the `@koopla/spec` package.

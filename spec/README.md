# Koopla spec

The Koopla manifest and protocol: the JSON Schemas apps publish their actions and events with, and the fixtures every implementation is tested against.

The spec itself lands in BORG-390 and the fixtures in BORG-391. In P0 this folder only wires the package up:

- **Go:** package `github.com/koopla-dev/koopla/spec` embeds the files, so the hub reads them without copies.
- **npm:** `@koopla/spec` ships the same files to the TypeScript packages.

Licensed under [Apache-2.0](LICENSE).

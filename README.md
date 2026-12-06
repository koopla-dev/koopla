# Koopla

Koopla is an open-source hub that lets apps use each other's capabilities, with no AI at runtime. Every app publishes a manifest of its actions and events as JSON Schemas. The hub routes calls and events between apps by explicit rules kept in git, and checks contracts so a changed app can't silently break the others.

Koopla is in early development and nothing here is usable yet.

## Repository

| Folder                     | What it is                                       | Licence    |
| -------------------------- | ------------------------------------------------ | ---------- |
| [`spec/`](spec/)           | Manifest and protocol schemas, shared fixtures   | Apache-2.0 |
| [`hub/`](hub/)             | The hub binary (Go)                              | AGPL-3.0   |
| [`sdk-js/`](sdk-js/)       | `@koopla/sdk` for JavaScript and TypeScript apps | MIT        |
| [`cli/`](cli/)             | `@koopla/cli`, the `koopla` command              | MIT        |
| [`dashboard/`](dashboard/) | The hub's web dashboard                          | AGPL-3.0   |
| [`examples/`](examples/)   | Example apps                                     | MIT        |

Run `make` to build and test everything. See [CONTRIBUTING.md](CONTRIBUTING.md) for the details and [LICENSING.md](LICENSING.md) for the licences.

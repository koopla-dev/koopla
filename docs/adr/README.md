# Architecture Decision Records

An ADR records one decision about a boundary: the context, the decision, the options we rejected and the consequences.

- Write the ADR before the code that depends on it.
- If code has to diverge from an ADR, update the ADR in the same PR.
- Name files `NNNN-kebab-title.md` and number them in order. A decision that replaces an older ADR gets a new ADR, and the old one's status changes to `Superseded by ADR-NNNN`.
- Status is one of `Proposed`, `Accepted` or `Superseded by ADR-NNNN`.

| ADR                                                                                | Decision                                                                                                                  | Status   |
| ---------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- | -------- |
| [0001](0001-monorepo-layout-and-toolchain.md)                                      | Monorepo layout and toolchain                                                                                             | Accepted |
| [0002](0002-design-tokens.md)                                                      | Design tokens and the design folder                                                                                       | Accepted |
| [0003](0003-spec-layout-versioning-and-consumption.md)                             | The spec: layout, versioning and how packages use it                                                                      | Accepted |
| [0004](0004-conformance-fixtures-checker-and-runner.md)                            | Conformance fixtures, the spec checker and the runner                                                                     | Accepted |
| [0005](0005-hub-core-storage-and-registry-api.md)                                  | Hub core, storage and the registry API                                                                                    | Accepted |
| [0006](0006-cli-structure-output-kit-and-errors.md)                                | CLI structure, output kit and errors                                                                                      | Accepted |
| [0007](0007-hub-authentication-pairing-tokens-and-scopes.md)                       | Hub authentication: the operator, pairing codes, app tokens and scopes                                                    | Accepted |
| [0008](0008-dashboard-serving-live-updates-and-theming.md)                         | The dashboard: serving, live updates, client structure and theming                                                        | Accepted |
| [0009](0009-hub-calls-to-apps.md)                                                  | Hub calls to apps: the caller port, JSON-RPC over HTTPS, validation, the call log and signatures                          | Accepted |
| [0010](0010-events-and-rules.md)                                                   | Events and rules: event intake, the rule model, JSONata maps and the apply-time check                                     | Accepted |
| [0011](0011-js-sdk-public-api.md)                                                  | The JS SDK: the app object, schemas, serving calls, connecting and errors                                                 | Accepted |
| [0012](0012-dashboard-read-model-traffic-groups-pairing.md)                        | The dashboard's read model: app traffic, groups, scopes and pairing                                                       | Accepted |
| [0013](0013-delivery-retries-idempotency-and-the-offline-queue.md)                 | Delivery: the state machine, retries and backoff, idempotency keys and the offline queue                                  | Accepted |
| [0014](0014-koopla-init-finders-schemas-and-re-runs.md)                            | koopla init: finders, schemas from TypeScript types and safe re-runs                                                      | Accepted |
| [0015](0015-events-feed-read-model-activity-and-filters.md)                        | The Events feed: the read model, filters, `activity` messages and 50 events a second                                      | Accepted |
| [0016](0016-koopla-pair-finding-the-hub-contract-check-and-the-token.md)           | koopla pair: finding the hub, the contract check and saving the token                                                     | Accepted |
| [0017](0017-koopla-rules-apply-rollback-audit-and-last-ran.md)                     | koopla rules apply and rollback: reading rules/, conflicts, the audit record and "last ran"                               | Accepted |
| [0018](0018-example-apps-and-the-end-to-end-test.md)                               | The example apps and the end-to-end test: the workspace, pairing without prompts, `make e2e` and CI                       | Accepted |
| [0019](0019-audit-log-hash-chain-verify-export-and-webhook.md)                     | The audit log: entries, the hash chain, `koopla audit verify`, the CSV export and the webhook stream                      | Accepted |
| [0020](0020-compatibility-checker-findings-and-rule-use.md)                        | The compatibility checker: `spec/compat`, findings, what rules use and the compat fixtures                                | Accepted |
| [0021](0021-koopla-test-the-check-endpoint-ci-tokens-and-output.md)                | koopla test: the check endpoint, CI tokens, exit codes, `--format github` and drift                                       | Accepted |
| [0022](0022-auto-pause-paused-queue-and-pinning.md)                                | Auto-pause, the paused queue and pinning rules to a contract version                                                      | Accepted |
| [0023](0023-contracts-page-comparisons-diffs-and-rule-use.md)                      | The Contracts page: comparing any two versions, the schema diff and rule use                                              | Accepted |
| [0024](0024-replay-runs-selection-rule-versions-and-audit.md)                      | Replaying failed calls: the run, the selection, rule versions and the audit entry                                         | Accepted |
| [0025](0025-mcp-servers-as-apps-lifecycles-tools-versions-and-pairing.md)          | MCP servers as apps: stdio and HTTP lifecycles, tools as actions, versions from the tool list, pairing                    | Accepted |
| [0026](0026-rules-page-drafts-preview-and-read-model.md)                           | The Rules page: drafts back to git, the preview on the hub, and the read model                                            | Accepted |
| [0027](0027-site-package-astro-tokens-demo-and-lighthouse.md)                      | The site package: Astro, tokens, the demo without third-party JS, Lighthouse in CI and the Pages deploy                   | Accepted |
| [0028](0028-docs-spec-and-changelog-pages.md)                                      | The docs, the spec page and the changelog: content, generation, search and llms.txt                                       | Accepted |
| [0029](0029-release-pipeline-artefacts-signing-dry-runs-and-notes.md)              | The release pipeline: artefacts, keyless signing, dry runs and release notes                                              | Accepted |
| [0030](0030-mcp-server-credentials-bearer-tokens-sealed-storage-and-revocation.md) | MCP server credentials: bearer tokens, sealed storage, the serving token and revocation                                   | Accepted |
| [0031](0031-websocket-transport-sessions-offline-hold-and-sdk.md)                  | The WebSocket transport: sessions, the offline hold for desktop apps, keep-alive and the SDK                              | Accepted |
| [0032](0032-local-daemon-single-user-hub-autostart-and-discovery.md)               | The local daemon: the hub's single-user mode, starting at login on each OS, finding it, and `koopla daemon`               | Accepted |
| [0033](0033-python-sdk-api-schemas-transports-packaging-and-init.md)               | The Python SDK: the app object, schemas from type hints, serving, both transports, packaging and `koopla init` for Python | Accepted |
| [0034](0034-mcp-oauth-discovery-registration-callback-and-refresh.md)              | MCP servers that need OAuth 2.1: discovery, registration, the hub's callback, sealed grants and the refresher             | Accepted |
| [0035](0035-team-hub-link-linked-apps-link-credential-and-dropped-links.md)        | Linking the daemon to a team hub: shared rules, linked apps, the link credential, loops and dropped links                 | Accepted |
| [0036](0036-koopla-dev-dev-hub-live-model-terminal-renderer-and-rules-on-save.md)  | `koopla dev`: the dev hub and joining it, the live model, the terminal renderer, rules on save and `.env.local`           | Accepted |
| [0037](0037-adapters-openapi-first-an-sdk-app-per-upstream.md)                     | Adapters: OpenAPI first, as an SDK app per upstream with a generated `koopla.json`; webhooks and the rest after           | Accepted |
| [0038](0038-members-roles-settings-notifications-and-audit.md)                     | Members and roles: invites, member tokens, one role check in `core`, hub settings, notifications and the audit entries    | Accepted |
| [0039](0039-os-bridges-macos-shortcuts-first-scopes-and-local-consent.md)          | OS bridges: macOS Shortcuts first, as an adapter; four gates and consent on the Mac for each rule                         | Accepted |

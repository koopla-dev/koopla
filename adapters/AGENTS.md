# adapters/: guide for coding agents

Adapters bring an app whose code can't change into a hub: a SaaS API, a backend someone else runs, an app that will never import an SDK. Each is a process that joins the hub **as an ordinary app** through `@koopla/sdk`, one per upstream, and publishes a normal manifest. MIT. [ADR-0037](../docs/adr/0037-adapters-openapi-first-an-sdk-app-per-upstream.md) decides which come first and why, and the OpenAPI adapter's design; [ADR-0039](../docs/adr/0039-os-bridges-macos-shortcuts-first-scopes-and-local-consent.md) adds the bridge to a Mac's apps and what it asks of the person at the machine.

| Folder                              | Job                                                                                                                | Status                           |
| ----------------------------------- | ------------------------------------------------------------------------------------------------------------------ | -------------------------------- |
| [`openapi/`](openapi/AGENTS.md)     | `@koopla/adapter-openapi`: the actions of an API that publishes an OpenAPI document                                | built (BORG-424)                 |
| [`shortcuts/`](shortcuts/AGENTS.md) | `@koopla/adapter-shortcuts`: the shortcuts on a Mac, each rule running one only after the person at the Mac agrees | built (BORG-425)                 |
| incoming webhooks                   | The events of an API that calls a URL: a public URL and a signature check for each sender                          | next, with its own ADR           |
| Postgres change feed                | Row changes as events, by logical replication                                                                      | after webhooks, with its own ADR |
| Stripe, GitHub                      | Presets on the generic adapters, not new code paths                                                                | after both                       |

## What every adapter follows

- **It is an SDK app with a normal manifest,** generated into a `koopla.json` that is committed. The contract lives in git, so `koopla pair`, `koopla test` and the hub's compatibility check work as they do for any app.
- **It changes nothing in the hub, the spec, the CLI or the dashboard.** If a design needs that, it is a new ADR first.
- **It exposes only what its config lists.** The adapter holds the upstream's credentials, so exposing everything by default would hand every rule author every `DELETE`.
- **Secrets come only from the environment** (or `.env.local`), never from a file in git, and never into `koopla.json`, a log line or an error.
- **It stops when the upstream's contract moved,** and a person regenerates and bumps the version. It never publishes a new version by itself.
- **It is published by the release pipeline,** in lockstep with `@koopla/sdk`, never by hand. A new adapter is added to `release/dist.sh`, `publish.sh` and `smoke.sh` in the PR that makes it publishable ([ADR-0029 §14](../docs/adr/0029-release-pipeline-artefacts-signing-dry-runs-and-notes.md#14-the-python-sdk-and-the-adapters)).
- **It never imports `hub/`, `dashboard/` or `cli/`.** It uses `@koopla/sdk` and `@koopla/spec`, and reaches a hub over the network only.
- **Its output is plain lines on stderr** with the CLI's glyphs (`✓`, `!`, `✕`) and no colour. It doesn't pull in the CLI's kit.

## Commands

Run from the repo root. Each adapter's `AGENTS.md` has the commands scoped to it.

```sh
pnpm exec tsc -b adapters/openapi          # typechecks and builds to adapters/openapi/dist
pnpm --filter @koopla/adapter-openapi test
pnpm exec tsc -b adapters/shortcuts
pnpm --filter @koopla/adapter-shortcuts test
pnpm exec eslint --max-warnings 0 adapters
pnpm exec prettier --check adapters
make e2e                                   # includes test/adapter-openapi.test.ts
make check                                 # before you push
```

## Designs

None on the canvas: an adapter has no UI. Its output wording (`generate` and `run`) is reviewed by the Designer on the PR that adds it.

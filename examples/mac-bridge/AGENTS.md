# examples/mac-bridge: guide for coding agents

`@koopla-examples/mac-bridge`: the folder [`koopla-shortcuts`](../../adapters/shortcuts/AGENTS.md) runs in to bring one shortcut on a Mac into a hub as the app `mac`, with its own rule. It is the folder [ADR-0039 §3](../../docs/adr/0039-os-bridges-macos-shortcuts-first-scopes-and-local-consent.md#3-the-folder-and-the-config) lays out, and the walk-through in the adapter's README runs it **by hand on a Mac**: GitHub's runners have no Shortcuts. MIT, so it can be copied out of the repo.

## Commands

Run from the repo root. `pnpm exec tsc -b adapters/shortcuts` comes first, because `koopla-shortcuts` runs from the adapter's `dist/`.

```sh
pnpm --filter @koopla-examples/mac-bridge test   # koopla.json is valid and matches the config
```

To use it, on a Mac with a shortcut named "Koopla Echo" (the adapter's README says how to make it), from this folder:

```sh
pnpm generate                  # koopla-shortcuts generate: rewrites koopla.json
pnpm koopla pair               # saves KOOPLA_TOKEN to .env.local
pnpm koopla rules apply rules
pnpm start                     # koopla-shortcuts run
```

## Layout

| File                       | Job                                                                                                                                 |
| -------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| `koopla-shortcuts.json`    | The config, written by a person: one action, `echo`, that runs "Koopla Echo" with a `title`                                         |
| `koopla.json`              | The contract, written by `koopla-shortcuts generate` and committed                                                                  |
| `rules/echo-on-order.yaml` | `shop.order.paid` → `mac.echo`. Kept here, not in `../rules/`, because the quickstart would refuse a rule to a Mac that never pairs |
| `test/contract.test.ts`    | The folder holds together, without a hub or a Mac                                                                                   |

## Boundaries

- It uses Koopla as an outside app would: the `koopla` CLI and `@koopla/adapter-shortcuts`'s bin. It never imports AGPL code.
- `koopla.json` is generated: change the config, and run `generate`. Bump `version` when the contract changes, as `koopla test` advises.
- It holds no decision. Consent lives in the Koopla home on the Mac (ADR-0039 §5.4), never here.

## Designs

None: it has no UI.

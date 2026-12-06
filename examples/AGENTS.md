# examples/: guide for coding agents

Example apps that talk to each other through Koopla, one folder per app. MIT, because they are meant to be copied. There are none yet; the first arrive in P1.

## Commands

Run from the repo root. Until the first example lands, the only check here is formatting:

```sh
pnpm exec prettier --check examples
make check                               # before you push
```

## Adding an example

- Create `examples/<name>/` as a workspace package named `@koopla-examples/<name>`: `"private": true`, `"license": "MIT"`, `"type": "module"`, and a `test` script so `make test` runs it. `pnpm-workspace.yaml` already includes `examples/*`.
- Add its `tsconfig.json` to the references in the root `tsconfig.json`, so `tsc -b` and `make lint` check it.
- Give it an `AGENTS.md` with its commands, and a `CLAUDE.md` that holds only `@AGENTS.md`.

## Boundaries

- An example uses Koopla the way an outside app would: through `@koopla/sdk` (as `workspace:*`) and the `koopla` CLI. It never imports AGPL code (`hub/`, `dashboard/`).

## Designs

None. The app names on the artboards, such as `shop` and `invoicer`, are made-up sample data.

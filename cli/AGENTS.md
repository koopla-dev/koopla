# cli/: guide for coding agents

`@koopla/cli`, the `koopla` command: it describes an app in a manifest, pairs it with a hub, applies rules from git and tests contracts. MIT, ESM only, published from P3. In P0 it only prints its version.

## Commands

Run from the repo root.

```sh
make build-spec                          # first: the conformance tests import @koopla/spec from its dist/
pnpm exec tsc -b cli                     # typechecks and builds to cli/dist
node cli/dist/main.js --version          # runs the built CLI
pnpm --filter @koopla/cli test
pnpm --filter @koopla/cli conformance    # runs against spec/fixtures
pnpm exec eslint --max-warnings 0 cli
pnpm exec prettier --check cli
make check                               # before you push
```

## Boundaries

- It may import `@koopla/spec` and npm libraries. It never imports AGPL code (`hub/`, `dashboard/`): it reaches a hub over the network only.
- The command structure, the output kit, error codes and exit codes are set in [ADR-0006](../docs/adr/0006-cli-structure-output-kit-and-errors.md). Every command prints, asks and fails through the kit (§9). BORG-399 builds the kit, commits the Designer's output spec as `OUTPUT.md`, and updates this file to the new layout. The CLI's error codes carry the spec's problem codes unchanged (§5).
- `src/cli.ts` exports `run(args, version, io)`, which writes only through the `Io` it is given and returns an exit code. `src/main.ts` is the only file that touches `process`, so tests call `run` with a capturing `Io`.
- Manifests are checked with `@koopla/spec/validate`. `test/conformance/` runs the CLI against the shared fixtures, with the spec's checker standing in until BORG-400 gives the CLI its own manifest check ([ADR-0004 §5](../docs/adr/0004-conformance-fixtures-checker-and-runner.md#5-who-runs-the-suite)).
- Colour is 16-colour-safe ANSI names, such as `green` or `bright black`. `color.terminal.*` in `design/tokens.json` records which name stands for which design colour, and the CLI does not depend on `@koopla/design` ([ADR-0002 §4](../docs/adr/0002-design-tokens.md#4-how-each-consumer-uses-the-tokens)).

## Designs

Each PNG shows its artboard's first state. The source's `Component` script lists every state and its copy.

| Artboard                 | Image                                      | Source                           |
| ------------------------ | ------------------------------------------ | -------------------------------- |
| CLI style guide          | `design/artboards/cli/style-guide.png`     | `design/source/CliStyle.dc.html` |
| koopla --help and errors | `design/artboards/cli/help-and-errors.png` | `design/source/CliHelp.dc.html`  |
| koopla init              | `design/artboards/cli/init.png`            | `design/source/CliInit.dc.html`  |
| koopla pair              | `design/artboards/cli/pair.png`            | `design/source/CliPair.dc.html`  |
| koopla rules apply       | `design/artboards/cli/rules-apply.png`     | `design/source/CliRules.dc.html` |
| koopla test              | `design/artboards/cli/test.png`            | `design/source/CliTest.dc.html`  |
| koopla dev (P4)          | `design/artboards/cli/dev.png`             | `design/source/CliDev.dc.html`   |

Known gaps between these artboards and the spec are listed under "Known issues in the canvas" in [`design/README.md`](../design/README.md).

# design/: guide for coding agents

`@koopla/design`: the repo copy of the design canvas, every artboard as a PNG and as source, plus `tokens.json`, the one source of design values. MIT, so every package may use it. Private and never published.

Read [`README.md`](README.md) first. It maps every artboard to its source, image and the issue that builds it, explains how to read an artboard's other states, and gives the steps for updating from the canvas. [ADR-0002](../docs/adr/0002-design-tokens.md) records the decisions.

## Commands

Run from the repo root. There is no build step: the package exports `tokens.json` as it is.

```sh
pnpm --filter @koopla/design test        # tokens.json equals the canvas, and every artboard has its PNG
pnpm exec tsc -b design                  # typechecks the tests
pnpm exec eslint --max-warnings 0 design
pnpm exec prettier --check design
make check                               # before you push
```

Re-rendering the PNGs needs Chrome and does not run in CI: follow "Updating from the canvas" in `README.md`.

## Boundaries

- It imports nothing from the repo. Packages read tokens as `@koopla/design/tokens.json`, never through a relative path.
- `source/*.dc.html` and `source/canvas.json` are the canvas export, byte for byte: they change only by re-exporting the canvas, and Prettier skips them. `source/support.js` is ours.
- `tokens.json` holds exactly the values the canvas uses; the test fails in both directions. Components that need a meaning, such as "card padding", add a semantic alias to an existing value.

## Designs

None: this package holds every artboard rather than implementing one. Each package's `AGENTS.md` lists the artboards it implements.

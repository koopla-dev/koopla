# sdk-js/: guide for coding agents

`@koopla/sdk`: the library a JavaScript or TypeScript app uses to publish its manifest, serve its actions and publish its events through a hub. MIT, ESM only, published from P3. In P0 it exports only `VERSION`.

## Commands

Run from the repo root.

```sh
make build-spec                          # first: the conformance tests import @koopla/spec from its dist/
pnpm exec tsc -b sdk-js                  # typechecks and builds to sdk-js/dist
pnpm --filter @koopla/sdk test
pnpm --filter @koopla/sdk conformance    # runs against spec/fixtures
pnpm exec eslint --max-warnings 0 sdk-js
pnpm exec prettier --check sdk-js
make check                               # before you push
```

## Boundaries

- It may import `@koopla/spec` and npm libraries. It never imports AGPL code (`hub/`, `dashboard/`): it reaches a hub over the network only.
- The public API is everything `src/index.ts` exports. The JS SDK ADR decides it before its code lands (BORG-398); check [`docs/adr/README.md`](../docs/adr/README.md).
- Manifest types are generated in `@koopla/spec` from the schemas ([ADR-0003 §4](../docs/adr/0003-spec-layout-versioning-and-consumption.md#4-how-packages-use-the-spec)). The SDK imports them and checks documents with `@koopla/spec/validate`, wrapping its problems in the SDK's own typed errors.
- `test/conformance/` runs the SDK against the shared fixtures. The spec's checker stands in until BORG-398 gives the SDK its own checks; that PR switches the subject ([ADR-0004 §5](../docs/adr/0004-conformance-fixtures-checker-and-runner.md#5-who-runs-the-suite)).

## Designs

None. The TypeScript samples on two site artboards show how the SDK should feel to use. The SDK ADR reads them and names any deviation:

- `design/source/Docs.dc.html` (`design/artboards/site/docs.png`)
- `design/source/Repo.dc.html` (`design/artboards/site/github-readme.png`)

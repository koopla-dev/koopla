# Licensing

Koopla uses a different licence per folder, set in [ADR-0001 §7](docs/adr/0001-monorepo-layout-and-toolchain.md#7-licence-per-folder). Each folder below carries its own full `LICENSE` file, and each `package.json` or `pyproject.toml` sets the matching SPDX `license` field. `spec/python/` (`koopla-spec`) is Apache-2.0 with the rest of `spec/`, and `cli/python/` (the scanner `koopla init` runs in a Python app) is MIT with the CLI.

| Path                                                                    | Licence       | Why                                                                           |
| ----------------------------------------------------------------------- | ------------- | ----------------------------------------------------------------------------- |
| `hub/`, `dashboard/`                                                    | AGPL-3.0-only | The dashboard ships inside the hub binary, so it takes the hub's licence.     |
| `spec/`                                                                 | Apache-2.0    | Anyone can implement the spec.                                                |
| `sdk-js/`, `sdk-py/`, `cli/`, `adapters/` (later), `examples/`, `site/` | MIT           | Apps embed these freely. Examples and the site's docs are meant to be copied. |
| `design/`                                                               | MIT           | Every package, including the CLI, may use the design tokens.                  |
| Everything else (root config, `scripts/`, `docs/`, `.github/`, `e2e/`)  | AGPL-3.0-only | Covered by the root [`LICENSE`](LICENSE).                                     |

Code may depend only on code under the same licence or a more permissive one. AGPL code may use Apache-2.0 or MIT code; Apache-2.0 and MIT code never import AGPL code.

## Bundled third-party assets

| Asset                                                                      | Where                                                          | Licence                                                                                                                   |
| -------------------------------------------------------------------------- | -------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| Geist and Geist Mono fonts (`@fontsource/geist`, `@fontsource/geist-mono`) | the dashboard build, embedded in the hub, and the site build   | SIL Open Font License 1.1. The build ships the licence as `licenses/geist-OFL.txt` next to the fonts.                     |
| Subsets of Geist and Geist Mono, from the same packages                    | the README's images in `.github/readme/`, embedded in each SVG | SIL Open Font License 1.1, which allows embedding fonts in documents. `design/scripts/readme/fonts.ts` makes the subsets. |

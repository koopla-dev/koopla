# release/: guide for coding agents

`@koopla/release`: the release pipeline's scripts. They build every artefact people install, install and run each one on a clean machine, publish those same files, and draft the release notes. [ADR-0029](../docs/adr/0029-release-pipeline-artefacts-signing-dry-runs-and-notes.md) decides all of it; [`.github/workflows/release.yml`](../.github/workflows/release.yml) runs it. AGPL like the rest of the root's tooling, private and never published. It imports no other package: it reads the others as files (`package.json`, `dist/`) and runs them as processes.

**Never push a `v*` tag.** A tag publishes, and only a person pushes one. A PR that touches release files runs the whole workflow as a dry run, which is how you test a change here.

**npm waits for the owner.** npm holds every publish of `koopla`, `@koopla/sdk` and `@koopla/spec` until a maintainer approves it on npmjs.com (staged publishing, ADR-0029 §9). A tag's `publish` job goes green once the versions are staged, and the `verify` job's npm check passes only after the owner approves them. `0.1.0-rc.2` is on npm under `next`, and `0.2.0` under `latest`. The adapters, `@koopla/adapter-openapi` and `@koopla/adapter-shortcuts`, ship from the release after 0.2.0 (ADR-0029 §14).

**PyPI waits for a variable.** `koopla-spec` and `koopla` go to PyPI by trusted publishing, so there is no secret: the step runs only when the `release` environment's variable `PYPI_TRUSTED_PUBLISHING` is `true`, which the owner sets once PyPI trusts `release.yml` (ADR-0029 §14). Python spells the version in PEP 440 (`0.2.1-rc.1` is `0.2.1rc1`): `pep440.sh` holds the mapping.

## Commands

Run from the repo root.

```sh
make dist                                  # every artefact in dist/, for KOOPLA_VERSION (default 0.0.0-dev); needs GoReleaser, and docker buildx for the image
make dist KOOPLA_VERSION=0.1.0-rc.1        # another version
make smoke                                 # installs and runs everything in dist/ on this machine
make draft-notes VERSION=0.1.0             # drafts site/src/content/releases/0.1.0.md from the PRs since the last tag; needs gh
node release/src/main.ts 0.1.0 --pr 60 --title T --summary S   # as a PR's dry run drafts: PR #60's changes included
KOOPLA_VERSION=0.0.0-dev release/publish.sh --dry-run   # what a tag would publish, from dist/; needs uv
release/smoke.sh --from dist dist --check python   # one check; KOOPLA_SMOKE_PYTHON=3.14 for another Python
pnpm --filter @koopla/release test         # the drafter's, install.sh's and pep440.sh's tests
make lint                                  # includes shellcheck on release/*.sh
```

## Layout

| File                   | Job                                                                                                                                                                                                                                           |
| ---------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `dist.sh`              | `make dist`: go-licenses, then GoReleaser (archives, checksums, signature), the five npm tarballs and the Python wheels and sdists with the version stamped in and put back, then the two-platform image as an OCI archive (§4, §5, §10, §14) |
| `goreleaser.yaml`      | The six hub archives and `checksums.txt`. It only builds: GoReleaser never publishes (§4)                                                                                                                                                     |
| `Dockerfile`           | The hub image: distroless static, non-root, the binary GoReleaser built for each platform (§5)                                                                                                                                                |
| `install.sh`           | `curl -fsSL https://koopla.dev/install.sh \| sh`: platform, download, checksum, optional cosign check, install to `~/.local/bin` (§7). Its copy is in `design/specs/install-sh.md`                                                            |
| `smoke.sh`             | Installs and runs every artefact, from `dist/` or from a published release, and prints the evidence table (§8)                                                                                                                                |
| `publish.sh`           | The only code that publishes: GitHub release, GHCR, Docker Hub, npm, PyPI, in that order, each skipped when its target already has the bytes or its secret is missing (§9, §14)                                                               |
| `pep440.sh`            | The version in Python's spelling. Sourced by the three scripts above, so the jobs' sparse checkouts include it (§14)                                                                                                                          |
| `src/changelog.ts`     | Reads a PR body's `## Changelog` section: `none`, or ADR-0028 `changes[]` items (§11)                                                                                                                                                         |
| `src/draft.ts`         | Writes the draft release file, with every PR it left out in a comment                                                                                                                                                                         |
| `src/history.ts`       | The PRs squash-merged since the last stable tag, through `git` and `gh`                                                                                                                                                                       |
| `src/main.ts`          | `make draft-notes`                                                                                                                                                                                                                            |
| `test/install.test.ts` | `install.sh` with a fake `uname` against fixture archives on a `file://` base                                                                                                                                                                 |
| `test/pep440.test.ts`  | `pep440.sh`'s mapping                                                                                                                                                                                                                         |

## Rules

- **The tested bytes are the published bytes.** `publish.sh` pushes the files in `dist/` that the smoke job ran. Nothing rebuilds after the smoke test: not GoReleaser, not `docker build`, not `npm pack`, not `uv build`.
- **`make dist` leaves the working tree as it found it.** The release workflow fails when `git status --porcelain` isn't empty after it.
- **Scripts are POSIX `sh`** and pass `shellcheck`. `smoke.sh` also runs under Git Bash on Windows. Never pass a secret as an argument: `publish.sh --dry-run` prints every command.
- **Third-party actions are pinned by SHA** (ADR-0001 §8), and the workflow prefers the CLIs the runner already has (`gh`, `docker`, `skopeo`, `npm`). `astral-sh/setup-uv` uses the SHA in `.github/actions/setup`: bump both together.
- **The release file's format belongs to the site** (ADR-0028 §5). The drafter writes it; it never renders it. The workflow renders it with `pnpm --filter @koopla/site release-notes`.
- **`install.sh`'s output follows [`cli/OUTPUT.md`](../cli/OUTPUT.md)** and the Designer's `design/specs/install-sh.md`. Change its copy there first, and keep `test/install.test.ts` in step.
- Node runs `src/` as TypeScript directly, so it uses only erasable syntax and `.ts` imports.

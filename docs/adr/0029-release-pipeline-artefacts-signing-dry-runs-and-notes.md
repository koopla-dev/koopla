# ADR-0029: The release pipeline: artefacts, keyless signing, dry runs and release notes

- **Status:** Accepted
- **Date:** 2026-12-07
- **Issue:** BORG-418

## Context

BORG-418 makes every artefact people install from one tag on `main`:

- hub binaries for Linux, macOS and Windows on amd64 and arm64, with checksums and signatures
- a multi-arch Docker image of the hub that is small and runs as non-root
- an `install.sh` that detects the platform and verifies the checksum
- the npm packages for the CLI and the SDK, published with provenance
- release notes drafted from merged PRs, which feed the changelog

It is done when "a test tag produces all artefacts, and each one installs and runs `koopla version` on a clean machine".

**The Product Manager decided these on the issue:**

- **No `v*` tag pushes by agents,** because the squad rules forbid them. "A test tag" is a dry run: it builds every artefact, then clean Linux, macOS and Windows runners, plus `docker run`, install each one and run its version command. That run is the evidence for "Done when".
- **Publishing waits on BORG-473,** where the owner registers the names and adds the secrets. Publishing sits behind a `release` environment and skips cleanly when a secret is missing. npm runs with `--dry-run` until then, with provenance already wired up. The image goes to `ghcr.io/koopla-dev/hub`, and to Docker Hub's `koopla/hub` only when its secrets exist. PyPI waits for P4.
- **Signing is keyless,** through GitHub's OIDC token, so the owner holds no keys.

**What is already fixed elsewhere:**

- **[ADR-0001](0001-monorepo-layout-and-toolchain.md) §3:** every package stays `"private": true` "until the P3 release pipeline turns on publishing for the ones that ship". `@koopla/spec`, `@koopla/sdk` and the CLI ship from P3. **§8:** CI runs on `ubuntu-latest` only, and third-party actions are pinned to a full commit SHA.
- **[ADR-0003](0003-spec-layout-versioning-and-consumption.md):** `@koopla/spec` is published with the SDK and the CLI, because both need it at run time. The spec's own version (`0.1`) is separate from the product's.
- **[ADR-0007](0007-hub-authentication-pairing-tokens-and-scopes.md), Consequences:** "The P3 release (BORG-418) decides on built-in TLS or a reverse-proxy recipe, and the Docker image's listen address." §4 below decides both.
- **[ADR-0011 §8](0011-js-sdk-public-api.md#8-package-layout-dependencies-and-runtimes):** `@koopla/sdk` supports Node 22 and later.
- **[ADR-0028 §5](0028-docs-spec-and-changelog-pages.md) (BORG-416):** the changelog is one file per release, `site/src/content/releases/<version>.md`. Its front matter holds `version`, `date`, `title` and `changes[]`, and its body is the summary. Each change has a `kind`, an `area`, a `text`, an optional `breaking` with a required `migrate`, and an optional `pr`. The site owns that format and every rendering of it. `pnpm --filter @koopla/site release-notes <version> [--json]` prints the GitHub Release body, or `{version, title, body}`. It is a plain Node script with no network, and it exits 1 on a missing or invalid file. ADR-0028 leaves the drafting, the review and the tag to this ADR.
- **The hub** has `var version = "dev"` in `hub/cmd/koopla-hub`, set with `-ldflags "-X main.version=…"`, and `--version` prints `koopla-hub <version>`. **The CLI's** `--version` prints the `version` from its `package.json` (ADR-0006).

**The designs:**

- The Docs artboard's install tabs: `docker run -d -p 7400:7400 -v koopla-data:/data koopla/hub:0.1`, and `curl -fsSL https://koopla.dev/install.sh | sh` followed by `koopla hub start --data ./koopla-data`.
- The Repo artboard uses the same `docker run`. The help board lists `hub start` under Hub.
- The Changelog artboard is ADR-0028's.

**Checked for this ADR on 2026-12-07:**

- With `CGO_ENABLED=0` the hub builds for all six targets, because `modernc.org/sqlite` is pure Go.
- The stripped `linux/amd64` binary is 16 MB, or 6.7 MB gzipped, before the dashboard is embedded.
- The npm names `koopla` (unscoped) and `@koopla/cli` are both unregistered.

**"Runs `koopla version`"** in "Done when" means each artefact's version command: `koopla-hub --version` for the binaries and the image, and `koopla --version` for the CLI. Neither gains a `version` subcommand, because ADR-0006 gives `--version` to the root.

## Decision

### 1. What changes, by package

| Where                                                                 | Change                                                                                                                                                                                                                                                                                                   |
| --------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `release/` (new): `@koopla/release`, private                          | `dist.sh` (what `make dist` runs), `goreleaser.yaml`, `Dockerfile`, `install.sh`, `smoke.sh` and `publish.sh`. `src/` holds the notes drafter (§11), with Vitest tests for the drafter and `install.sh`. It also gets `AGENTS.md` and a `CLAUDE.md`. Licence: the root AGPL, like `scripts/` and `e2e/`. |
| `.github/workflows/release.yml` (new)                                 | The workflow (§3)                                                                                                                                                                                                                                                                                        |
| `Makefile`                                                            | `make dist`, `make smoke` and `make draft-notes` (§3, §8, §11). Pins `GORELEASER_VERSION`, and checks it the way `GOLANGCI_LINT_VERSION` is checked. `make lint` also runs `shellcheck` on `release/*.sh`.                                                                                               |
| `spec/`, `sdk-js/`, `cli/` `package.json`                             | The publish metadata (§10). `@koopla/cli` is renamed `koopla`.                                                                                                                                                                                                                                           |
| root `package.json`                                                   | Renamed `koopla-monorepo`, so the name `koopla` is free for the CLI                                                                                                                                                                                                                                      |
| `cli/src`                                                             | The Docker hints become `docker run -p 127.0.0.1:7400:7400 koopla/hub` (§5). `main.ts`'s error names `koopla`.                                                                                                                                                                                           |
| `e2e/`, `examples/`                                                   | `@koopla/cli` becomes `koopla` in dependencies and paths                                                                                                                                                                                                                                                 |
| `pnpm-workspace.yaml`, `tsconfig.json`                                | Add `release`                                                                                                                                                                                                                                                                                            |
| `CONTRIBUTING.md`, `AGENTS.md` (root, `cli`, `examples`), `README.md` | The PR `## Changelog` section (§11), GoReleaser and shellcheck in the prerequisites, the `release/` row and the CLI's new name                                                                                                                                                                           |
| `docs/adr/`, `design/README.md` (this ADR's commit)                   | ADR-0001 §1, §3, §5 and §8; ADR-0007's open TLS question; two new "Known issues in the canvas"                                                                                                                                                                                                           |

### 2. One version for the whole product

- **Lockstep SemVer.** The hub binaries, the image, `@koopla/spec`, `@koopla/sdk` and `koopla` all carry the same version, and so do the adapters and the Python distributions, which spell it in PEP 440 (§14). The protocol version (`"koopla": "0.1"`) is separate (ADR-0003).
- **A release is a `vX.Y.Z` or `vX.Y.Z-pre` tag on a commit in `main`.** Pushing it publishes. _(Amended after v0.2.0: this said only a person pushes it. The owner lifted that rule, so an agent may push the tag when asked.)_
- **Nothing is committed back.** `package.json` files keep `0.0.0` and the hub keeps `dev`. The workflow stamps the version into every artefact at build time.
- **Prerelease or stable is decided by the hyphen:**

| Version      | GitHub release | npm dist-tag | Image tags               |
| ------------ | -------------- | ------------ | ------------------------ |
| `0.1.0`      | latest         | `latest`     | `0.1.0`, `0.1`, `latest` |
| `0.1.0-rc.1` | prerelease     | `next`       | `0.1.0-rc.1` only        |

The `0.1` tag is the one the artboards' `koopla/hub:0.1` names.

### 3. One workflow, two modes

`.github/workflows/release.yml`:

| Trigger                                                                                                                                                                                   | Mode    | Version                                   |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------- | ----------------------------------------- |
| `push` of a tag `v*`                                                                                                                                                                      | publish | the tag without its `v`                   |
| `workflow_dispatch`, with an optional `version` input                                                                                                                                     | dry run | the input, or `0.0.0-dryrun.<run_number>` |
| `pull_request` that touches `release/**`, `.github/workflows/release.yml`, `hub/cmd/koopla-hub/**`, `site/src/content/releases/**`, or the `package.json` of `spec/`, `sdk-js/` or `cli/` | dry run | `0.0.0-dryrun.<run_number>`               |

"A test tag" in "Done when" is a dry run. GitHub runs `workflow_dispatch` only for workflows already on `main`, so before this PR merges, the PR-triggered dry run is the evidence. Both modes run the same jobs and scripts. They differ only in the publish job.

```mermaid
flowchart LR
  version --> build --> smoke["smoke (3 runners)"] --> publish
  version --> prepare --> publish
  publish -- "publish mode" --> verify
```

| Job       | Runs on                       | Does                                                                                                                                                                                                                                            |
| --------- | ----------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `version` | `ubuntu-latest`, full history | Works out the mode and the version. In publish mode it checks that the tag is SemVer and that its commit is on `main`. No setup, so it takes seconds.                                                                                           |
| `prepare` | `ubuntu-latest`, full history | Gets the release notes (§11), beside `build`. `publish` needs it, so a tag whose notes are missing or invalid builds and smoke-tests but publishes nothing.                                                                                     |
| `build`   | `ubuntu-latest`               | Runs `make dist` with `KOOPLA_VERSION` set (§4), signs `checksums.txt` (§6), checks that `git status --porcelain` is empty, and uploads `dist/` as one workflow artifact                                                                        |
| `smoke`   | three clean runners (§8)      | Installs and runs every artefact. The table it prints is the evidence.                                                                                                                                                                          |
| `publish` | `ubuntu-latest`               | Publish mode: environment `release`, then `release/publish.sh` (§9). A dry run runs `publish-dry-run` instead: no environment, no secrets, then `release/publish.sh --dry-run`. Two jobs, because a job's permissions can't depend on the mode. |
| `verify`  | two clean runners             | Publish mode only: runs `smoke.sh` against what was published (§8)                                                                                                                                                                              |

- **Permissions:** `contents: read` by default. `prepare` adds `pull-requests: read` for the drafter. `build` adds `id-token: write`. `publish` adds `contents: write`, `packages: write` and `id-token: write`. `publish-dry-run` adds only `id-token: write`.
- **Concurrency:** one group per ref. A new push cancels the older run on a PR, and a tag run is never cancelled.
- **Actions:** third-party actions are pinned by SHA (ADR-0001 §8). Where the runner already has a CLI, the workflow uses it (`gh`, `docker`, `npm`, `skopeo`), so fewer third-party actions run with write permissions. The actions it adds are GoReleaser's in `install-only` mode and `sigstore/cosign-installer`. `dist.sh` creates its own `docker-container` buildx builder, the driver that can write an OCI archive, so local builds and the workflow build the image the same way.
- **Timeouts:** 20 minutes for `build`, which builds the dashboard, six Go targets and two image platforms, and 10 minutes for every other job.
- **Not part of `ci`.** The required `ci` check stays on Ubuntu. The release workflow runs only on PRs that touch release files, and QA reads it as the evidence on those PRs.
- **The run summary** lists every artefact with its size and SHA-256, the smoke table, and everything that was skipped and why. Dry runs keep `dist/` for 7 days.

### 4. The artefacts

`make dist` writes all of them to `dist/` (gitignored) for `KOOPLA_VERSION`, which defaults to `0.0.0-dev`, and leaves the working tree as it found it.

| Artefact                  | File in `dist/`                                                                                                            | Made by                                         |
| ------------------------- | -------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------- |
| Hub archives, six of them | `koopla-hub_<os>_<arch>.tar.gz` (`.zip` for Windows). `os` is `linux`, `darwin` or `windows`; `arch` is `amd64` or `arm64` | GoReleaser                                      |
| Checksums                 | `checksums.txt`: SHA-256 of the six archives and `install.sh`                                                              | GoReleaser                                      |
| Signature                 | `checksums.txt.sigstore.json` (§6)                                                                                         | GoReleaser through cosign, in the workflow only |
| Installer                 | `install.sh` (§7)                                                                                                          | copied from `release/`                          |
| Image                     | `hub-image.oci.tar`: one OCI index for `linux/amd64` and `linux/arm64` (§5)                                                | `docker buildx`                                 |
| npm packages              | `npm/koopla-spec-<v>.tgz`, `npm/koopla-sdk-<v>.tgz`, `npm/koopla-<v>.tgz` (§10), and the two adapters' (§14)               | `pnpm pack`                                     |
| Python distributions      | `pypi/koopla_spec-<pv>-py3-none-any.whl` and `.tar.gz`, `pypi/koopla-<pv>-py3-none-any.whl` and `.tar.gz` (§14)            | `uv build`                                      |

- **Asset names carry no version.** `https://github.com/koopla-dev/koopla/releases/latest/download/<name>` then always works, and `install.sh` needs no API call. The tag carries the version.
- **The hub binary** is built with `CGO_ENABLED=0`, `-trimpath`, `-ldflags "-s -w -X main.version=<version>"` and the commit's time as the file time, so builds are reproducible. `make dist` runs `make build-dist` first: every TypeScript package, and the dashboard built and embedded. It doesn't run the rest of `make build`, which nothing in `dist/` uses. It fails when `hub/internal/dashboard/dist/` holds only `.gitkeep`, so no release ships "dashboard not built".
- **Each archive holds** `koopla-hub` (`koopla-hub.exe` on Windows), the hub's `LICENSE`, and `licenses/` with the licence of every Go module compiled in. `go-licenses save` writes that folder, run through `go run` at a pinned version.
- **GoReleaser OSS only builds.** It runs `goreleaser release --snapshot --clean --config release/goreleaser.yaml`, with the snapshot version taken from `KOOPLA_VERSION`, in both modes. It never publishes: §9 does, from the same files the smoke test ran.
- **`make dist` builds the image only when `docker buildx` is available,** and says so when it skips it. The workflow always has it.

### 5. The hub image, its listen address and TLS

**`release/Dockerfile`:**

- `FROM` distroless `static` (`gcr.io/distroless/static-debian12:nonroot`, or the current Debian), pinned by digest. It has CA certificates and tzdata, and no shell.
- It copies the Linux binary for `TARGETARCH` from `dist/`. Nothing compiles inside Docker, so the image's binary is byte for byte the archive's, and no QEMU is needed. `LICENSE` and `licenses/` go in too.
- It runs as `nonroot` (65532:65532). `/data` exists and is owned by that user, so a new named volume is writable.
- `ENTRYPOINT ["/koopla-hub"]`, `CMD ["--listen=0.0.0.0:7400", "--db=/data/koopla-hub.db"]` and `EXPOSE 7400`. `docker run <image> --version` replaces the `CMD`.
- `ENV KOOPLA_HUB_NAME=koopla-hub` (BORG-504). Without `--name`, the hub takes its name from `KOOPLA_HUB_NAME`, then the host name (ADR-0008), and a container's host name is its ID. So the hub in the image is `koopla-hub`, which `koopla pair` and the dashboard show. `-e KOOPLA_HUB_NAME=…` or `--name` changes it. An empty value falls back to the host name. The binary sets no default, so outside Docker the hub is still named after its machine.
- No `VOLUME`, because it creates anonymous volumes nobody asked for. No `HEALTHCHECK`, because there is no shell or curl to run it with, and orchestrators probe over HTTP.
- OCI labels: `source` (`https://github.com/koopla-dev/koopla`, which also links the GHCR package to the repo), `version`, `revision`, `licenses` (`AGPL-3.0-only`), `title` and `description`.
- `docker buildx build --platform linux/amd64,linux/arm64 --output type=oci,dest=dist/hub-image.oci.tar`. §9 pushes that archive, so the digest people pull is the digest the smoke test ran.
- **Small:** the base is about 2 MB, plus the binary. The smoke test fails when either platform's image is over 40 MB uncompressed. Today it is about 20 MB.
- **Names:** always `ghcr.io/koopla-dev/hub`. Also `docker.io/koopla/hub` when the Docker Hub secrets exist, with the same digest and tags.

**The listen address.** Inside the container the hub listens on `0.0.0.0:7400`, the only address a published port can reach. The host side decides who can reach it. The docs, the README and the CLI's hints write `-p 127.0.0.1:7400:7400`, so the hub is reachable from exactly as far as the binary's loopback default allows (ADR-0007 §10). The artboards' `-p 7400:7400` publishes the hub's plain-HTTP port on every interface of the host. That is a known issue in the canvas.

**TLS.** v0.1 has no built-in TLS. A hub that other machines reach sits behind a reverse proxy that terminates TLS, and the self-hosting docs (BORG-416) give a Caddy recipe. Built-in TLS (ACME) can come later without changing the image's contract.

### 6. Signing: keyless, through GitHub's OIDC token

- **Tooling:** cosign keyless, with Sigstore's Fulcio and Rekor. The identity in each certificate is this workflow at its ref. No key exists, so nobody has to hold one.
- **What is signed:**

| What                                                           | How                                                                                   | When                                                      |
| -------------------------------------------------------------- | ------------------------------------------------------------------------------------- | --------------------------------------------------------- |
| `checksums.txt`, which covers the archives and `install.sh`    | `cosign sign-blob --bundle checksums.txt.sigstore.json`, through GoReleaser's `signs` | `build`, both modes                                       |
| The image index and each platform's manifest, in each registry | `cosign sign --recursive <registry>/hub@<digest>`                                     | `publish`, publish mode                                   |
| The npm packages                                               | npm provenance (`--provenance`), also through Sigstore, shown on npmjs.com            | `publish`. The dry run passes the flags with `--dry-run`. |

- **Verifying a release.** The docs give these commands, and `verify` runs both (§8):

```sh
cosign verify-blob checksums.txt \
  --bundle checksums.txt.sigstore.json \
  --certificate-identity-regexp '^https://github\.com/koopla-dev/koopla/\.github/workflows/release\.yml@refs/tags/v' \
  --certificate-oidc-issuer https://token.actions.githubusercontent.com

cosign verify ghcr.io/koopla-dev/hub:0.1.0 \
  --certificate-identity-regexp '^https://github\.com/koopla-dev/koopla/\.github/workflows/release\.yml@refs/tags/v' \
  --certificate-oidc-issuer https://token.actions.githubusercontent.com
```

- **Dry runs sign too,** so keyless signing is proven before the first tag. Their certificates name `refs/pull/…` or `refs/heads/…`, which the expression above rejects, so a dry-run signature never passes as a release's. The smoke test checks a dry run's signature against that run's own ref instead. Each dry run leaves one public Rekor entry, and we accept that. Runs with no OIDC token, such as PRs from forks, skip signing and say so in the summary. Their smoke test skips the signature check and says why in its table; `prepare` decides both, from one condition.

### 7. `install.sh`

`release/install.sh` is POSIX `sh` for Linux and macOS on amd64 and arm64. It is attached to every release. `https://koopla.dev/install.sh` serves the same script: the Pages deploy copies `release/install.sh` from `main` into the site ([ADR-0027 §11](0027-site-package-astro-tokens-demo-and-lighthouse.md#11-deploy-github-pages-from-main)). _(Amended in BORG-419: this first said the site redirects to the release's copy, and GitHub Pages can't redirect.)_

1. The whole script is one function, called on its last line, so a download cut short runs nothing.
2. It detects the OS (`uname -s`) and the architecture (`uname -m`, mapping `x86_64` to `amd64` and `aarch64` to `arm64`). On an arm64 Mac it picks arm64 even under Rosetta. Any other platform stops with an error that names it and links the releases page.
3. It installs the latest stable release. `KOOPLA_VERSION=0.1.0` pins a version. It downloads from `…/releases/latest/download/` or `…/releases/download/v$KOOPLA_VERSION/`. `KOOPLA_DOWNLOAD_URL` overrides that base, and the smoke test and unit tests point it at `file://`.
4. It downloads the archive and `checksums.txt` with `curl`, or `wget` when curl is missing, into a temporary folder that is removed on exit.
5. It checks the SHA-256 with `sha256sum`, or `shasum -a 256`, and stops if it has neither. On a mismatch it stops with exit code 1 and installs nothing.
6. When `cosign` is on the PATH, it also verifies the signature against the release identity in §6. Otherwise it prints one dim line saying how to verify. With `KOOPLA_DOWNLOAD_URL` set, the files aren't a published release, so it skips this check and says so.
7. It puts `koopla-hub` in `KOOPLA_INSTALL_DIR`, which defaults to `$HOME/.local/bin`. It never runs `sudo`. When that folder isn't on the PATH, it prints the line that adds it.
8. It ends with the next step: run `koopla-hub`, then open `http://localhost:7400`.

**Output** follows [`cli/OUTPUT.md`](../../cli/OUTPUT.md): the CLI's symbols, plain words, indents, Next block and error block, no colour under `NO_COLOR` or when stdout isn't a terminal, errors on stderr, and exit codes 0 and 1 (130 on Ctrl-C). [`design/specs/install-sh.md`](../../design/specs/install-sh.md) has the exact copy and every state: replacing a version, the PATH warnings and each error. The first install:

```text
$ curl -fsSL https://koopla.dev/install.sh | sh

  koopla-hub · latest release · macOS arm64

✓ Downloaded koopla-hub_darwin_arm64.tar.gz  7.8 MB
✓ Checksum matches  sha256 3f9a…c21e
  Signature not checked: install cosign, then run this again to check it
✓ Installed koopla-hub 0.1.0  ~/.local/bin/koopla-hub

┃ Next
┃ 1  Start the hub          koopla-hub
┃ 2  Open the dashboard     http://localhost:7400
```

**Windows** users download the zip from the release page. v0.1 has no PowerShell installer.

### 8. The smoke test: every artefact on a clean machine

`release/smoke.sh` takes `--from dist <dir>` or `--from published <version>`. It is POSIX `sh`, and runs under Git Bash on Windows. `make smoke` runs it on `dist/`.

| Cell          | Runner             | Hub binary           | npm | Image |
| ------------- | ------------------ | -------------------- | --- | ----- |
| Linux amd64   | `ubuntu-latest`    | through `install.sh` | ✓   | ✓     |
| Linux arm64   | `ubuntu-24.04-arm` | through `install.sh` | ✓   | ✓     |
| Windows amd64 | `windows-latest`   | the zip              | ✓   |       |

The runners are GitHub-hosted and free for public repositories. _(Amended after v0.2.0: a macOS arm64 cell on `macos-latest` was dropped. On 2026-12-14 it was cancelled four times out of five after 15 minutes without a runner, holding back every release run. `verify`'s macOS arm64 cell was dropped for the same reason. Then macOS amd64 and Windows arm64 were dropped too, so a release takes under 10 minutes (§15): macOS amd64 waited 5 minutes for a runner and took 3 more to `pip install`, and Windows arm64 was the slowest cell at 3 minutes. Nothing smoke-tests a macOS or Windows arm64 artefact now. They are the same Go cross-compile and the same npm and Python packages that the other cells run.)_ If GitHub renames a label, the engineer uses its successor.

- **Clean:** a smoke job checks out only `release/smoke.sh` (sparse checkout), downloads the `dist` artifact, and never runs `make`, `pnpm` or `go`.
- **The hub binary:**
  - On Linux and macOS it installs through `install.sh` with `KOOPLA_DOWNLOAD_URL=file://…`. On Windows it checks the zip's checksum and unzips it.
  - `koopla-hub --version` must print exactly `koopla-hub <version>`.
  - It starts the hub on a temporary database and waits until `GET /` returns the dashboard's `index.html` and `GET /api/v1/hub` returns `401`. Then it stops it.
- **npm:**
  - In a new temporary folder it runs `npm init -y`, then `npm install` with the three tarballs. Third-party dependencies come from the public registry.
  - `npx koopla --version` must print `<version>`.
  - It imports every JS entry in each package's `exports`. It typechecks a two-line consumer of `@koopla/sdk` with the TypeScript the CLI already depends on.
  - It uses `.nvmrc`'s Node version. Linux amd64 also imports the SDK on Node 22 (ADR-0011 §8).
- **The image, on Linux:**
  - It loads its own platform from the same OCI archive that §9 pushes, and checks the size budget.
  - `docker run --rm <image> --version` must print `koopla-hub <version>`.
  - It runs the image with `-v koopla-smoke:/data -p 127.0.0.1:17401:7400` and makes the same two HTTP checks. That proves the non-root user can write `/data`. The host port isn't 7400, so `make smoke` works next to a hub that already runs.
- **The signature:** when the run signed `checksums.txt`, Linux amd64 runs `cosign verify-blob` on it, with the identity of this workflow at the run's own ref.
- **Python and the adapters:** §14.
- **`verify`,** in publish mode only, runs `smoke.sh --from published <version>` on Linux amd64 and Windows amd64. It installs through the real `https://koopla.dev/install.sh`, pulls the image from GHCR and runs `cosign verify` on it, runs `npm install koopla@<version>` when npm was published, and `pip install koopla==<pv>` when PyPI was. A failing `verify` undoes nothing. We fix forward with a patch release.

### 9. Publishing

`release/publish.sh [--dry-run]` is the only code that publishes. It reads `dist/` and the notes from `prepare`. The steps run in this order, so `releases/latest`, and with it `install.sh`, never points at a release that is only half published:

1. **GitHub release, as a draft** for the tag: the six archives, `checksums.txt`, `checksums.txt.sigstore.json` and `install.sh`. Its name is `v<version> · <title>`, and its body comes from `release-notes --json`. It uses `gh` with `GITHUB_TOKEN`.
2. **GHCR:** `skopeo copy --all` from `hub-image.oci.tar` to `ghcr.io/koopla-dev/hub` with each tag from §2. Then `cosign sign --recursive` on the digest.
3. **Docker Hub,** when `DOCKERHUB_USERNAME` and `DOCKERHUB_TOKEN` are set: the same steps for `docker.io/koopla/hub`.
4. **npm,** when `NPM_TOKEN` is set: `@koopla/spec`, then `@koopla/sdk`, then `koopla`, then the two adapters (§14), each with `npm publish <tgz> --provenance --access public --tag <latest|next>`.
5. **PyPI,** when `PYPI_TRUSTED_PUBLISHING` is `true`: `koopla-spec`, then `koopla` (§14).
6. **The GitHub release goes live.** It is marked as a prerelease, or as latest for a stable version.

- **Re-runs are safe.** Before each step, the script checks whether its target already has the same bytes: the release asset, the image digest, or npm's `dist.integrity`. If so, it skips the step. Re-running a failed tag run then finishes the release instead of failing on "already exists".
- **A missing secret skips its step with a warning,** not a failure. The run ends green, and its summary lists what wasn't published. Until BORG-473 is done, a tag publishes to GitHub and GHCR only.
- **npm holds each publish for a maintainer's approval** (npm's staged publishing, turned on for `koopla`, `@koopla/sdk` and `@koopla/spec`). Step 4 succeeds when npm has staged the version, but nobody can install it until the owner approves it on npmjs.com. So every release, prerelease or stable, ends with the owner approving the three packages, and only then can the `verify` job's npm check pass; re-run it after approving. `v0.1.0-rc.2` went through this path and is on npm under `next`. _(Added in BORG-419, after the v0.1.0 release.)_
- **`--dry-run`** runs every check and prints each command it would run. The npm steps run `npm publish --dry-run` with the same flags, so the packaging and the provenance flags are exercised.
- **The `release` environment** only accepts deployments from `v*` tags. The npm and Docker Hub secrets live there as environment secrets. The repository secrets that BORG-473 describes also work, because the workflow reads them only in this job. It has no required reviewers: pushing the tag is the human approval. The engineer creates the environment and its tag rule with `gh api` if the token allows it. Otherwise that becomes one more line on BORG-473.

### 10. npm packages and the CLI's name

- **Published:** `@koopla/spec`, `@koopla/sdk` and the CLI, and from 0.2.1 `@koopla/adapter-openapi` and `@koopla/adapter-shortcuts` (§14). `@koopla/design`, `@koopla/dashboard`, `@koopla/e2e`, `@koopla/site`, `@koopla/release` and the examples stay private.
- **The CLI is published as the unscoped `koopla`.** The workspace package `@koopla/cli` is renamed `koopla`. Every artboard and the docs run `npx koopla init` after `npm install @koopla/sdk`. In a project that doesn't have the CLI installed, npx resolves `koopla` as the unscoped package name, so we must own that name and publish the CLI under it. Otherwise the quickstart either fails or runs whoever registers `koopla` first. Scoped libraries with an unscoped CLI is a common npm pattern (`prisma` and `@prisma/client`). Nothing has been published yet, so the rename costs only the 18 references in the repo. BORG-473 gains the name: the owner's npm token must be able to publish `koopla` as well as `@koopla/*`.
- **Metadata:** this PR removes `"private": true` from the three packages and adds:
  - `repository` with `directory`, which provenance requires
  - `homepage` and `bugs`
  - `publishConfig.access: "public"`
  - `engines.node`: `>=22` for the spec and the SDK (ADR-0011 §8), and `>=24` for the CLI, the only Node version CI tests it on
- **Packing:** `pnpm pack` replaces `workspace:*` with the exact version, which lockstep makes right. `make dist` stamps the version before packing and restores the `package.json` files afterwards.

### 11. Release notes

ADR-0028 owns the release file and how it renders. This ADR owns how a draft is made, reviewed and tagged.

**Each PR describes its own change.** Every PR body has a `## Changelog` section. It holds either the word `none`, for PRs users won't notice, or a fenced `yaml` list of ADR-0028 `changes[]` items without `pr`:

````md
## Changelog

```yaml
- kind: added
  area: cli
  text: "`koopla test` says when koopla.json is behind the code"
```
````

CONTRIBUTING.md and the root `AGENTS.md` require the section. Agents write PR bodies with `gh pr create --body`, which skips templates, so no PR template is added. No CI check enforces the section yet. The drafter lists every PR that lacks it, and a check can come later if entries go missing.

**The drafter,** `release/src/` and `make draft-notes VERSION=0.1.0`:

1. It lists the squash commits on `main` since the last stable `v*` tag, or all of them while there is no tag yet. It reads each PR number from the `(#N)` suffix.
2. It reads each PR's body with `gh pr view N --json body,title,url`.
3. It parses the `## Changelog` section, checks each item's `kind`, `area`, `text`, and `breaking` with `migrate`, and adds `pr: N`.
4. It writes `site/src/content/releases/<version>.md`, dated today, with an empty `title` and an empty summary. ADR-0028's schema rejects both until someone writes them. Every PR with no section, or with one that doesn't parse, goes in a YAML comment with its number, title and the reason.

**The flow:**

1. Whoever prepares the release runs `make draft-notes`, edits the file in a release PR, and gets it reviewed and merged.
2. The owner, or an agent the owner asks, pushes the tag.
3. `prepare` runs `pnpm --filter @koopla/site release-notes <base> --json`. `<base>` is the version without its prerelease part, so `v0.1.0-rc.1` uses `0.1.0.md`.

**In a dry run,** `prepare` runs the drafter into the throwaway checkout, filling in "Dry run" as the title and the summary. On a pull request it also passes `--pr <number>`, so the draft holds that PR's own `## Changelog` section as if it had merged. It then calls the same `release-notes` command and shows the body in the run summary. That is how the Designer reviews the format on this PR. The drafter checks each item against the rules above, and `release-notes` checks the whole file against ADR-0028's `format.ts`, so a drift between the two fails the dry run. When nothing renders, because no PR has changes yet, a dry run warns and builds the rest; a tag fails.

### 12. Tests

- **`@koopla/release` (Vitest, in `make test`):**
  - The drafter's parser, on PR bodies with valid items, `none`, no section, broken YAML, an unknown `kind` or `area`, and `breaking` without `migrate`.
  - The writer: once its title and summary are filled in, a draft parses with ADR-0028's `format.ts`. An unedited draft fails on those two fields and nothing else.
  - `install.sh`, run with a fake `uname` and a `file://` base against fixture archives: success, a pinned version's URL, a checksum mismatch that installs nothing, an unsupported platform, the PATH hint, and `NO_COLOR`.
- **`shellcheck`** on `release/*.sh`, in `make lint`.
- **The smoke test** is the integration test, on every release PR's dry run.
- **`publish.sh --dry-run`** runs on every release PR. Its real path first runs at the first tag. A `v0.1.0-rc.1` tag before `v0.1.0` rehearses it without moving `latest` (§2), and BORG-419 decides whether to push one.

### 13. Delivery and the evidence for "Done when"

- This PR (#60) carries this ADR as its first commit. Software Engineer (Mac) builds on the same branch, and the Designer then reviews the `install.sh` output and the release-notes format on the PR.
- **Evidence:** a green PR-triggered dry run whose summary shows every artefact, and a smoke table with `koopla-hub <version>`, `koopla` and the SDK import on all six runners, plus the image on both Linux architectures.
- **It depends on BORG-416:** the notes steps call `@koopla/site`'s `release-notes` (ADR-0028 §5). If BORG-416 hasn't merged when everything else is ready, this branch rebases onto it before QA.

### 14. The Python SDK and the adapters

_(Added in BORG-419, after the v0.2.0 release, which shipped neither.)_ ADR-0033 left publishing `koopla` and `koopla-spec` to PyPI to this pipeline, and ADR-0037 and ADR-0039 built the adapters as publishable packages that nothing packed.

- **The adapters** go through §10 unchanged: `dist.sh` stamps and packs `adapters/openapi` and `adapters/shortcuts` with the other three, and `publish.sh` publishes them after `koopla`, because they depend on `@koopla/sdk` and `@koopla/spec`. They have no `--version`, so the smoke test checks that `npx koopla-openapi --help` and `npx koopla-shortcuts --help` print their usage line, on all six runners. The Shortcuts adapter only runs shortcuts on macOS, but its help works anywhere.
- **The Python distributions** lose `Private :: Do Not Upload` (ADR-0033 §11). `koopla-scan` and the Python examples keep it.
- **One version, Python's spelling.** `release/pep440.sh`, which `dist.sh`, `smoke.sh` and `publish.sh` source, turns the version into PEP 440: `0.2.0` stays, `-rc.N`, `-beta.N` and `-alpha.N` become `rcN`, `bN` and `aN`, and any other prerelease becomes `.devN` (`0.0.0-dryrun.57` is `0.0.0.dev57`). `<pv>` above is that spelling. PyPI orders prereleases by it, so it needs no dist-tag: `pip install koopla` skips them.
- **Building.** `dist.sh` stamps the version into `spec/pyproject.toml` and `sdk-py/pyproject.toml`, pins `koopla`'s dependency to `koopla-spec==<pv>` as `pnpm pack` pins `@koopla/spec`, runs `uv build --no-sources` for each, and puts the files back. `uv build` makes the sdist, then the wheel from the sdist, so a file the sdist leaves out fails the build.
- **The smoke test's `python` check** makes a virtual environment with uv on Python 3.11, the oldest `koopla` supports, and `pip install`s the two wheels, as the docs' `pip install koopla` would. It checks that `koopla.__version__` and `koopla-spec`'s version are `<pv>`, that the wheel's checker accepts a fixture, and that an app declares an action: what `make build-py` checks, without the repo. It runs on all three runners; Linux amd64 runs it again on `.python-version`'s Python.
- **Trusted publishing, no secret.** `publish.sh` runs `uv publish --trusted-publishing always`, which trades the job's OIDC token for a short-lived PyPI token. Before that, `pypi-attestations sign` (pinned, through `uvx`) signs a PEP 740 attestation for each file with the same identity, and `uv publish` uploads it: PyPI's counterpart of npm provenance. `uv publish` uploads only the attestations named on its command line, so each `<file>.publish.attestation` follows its file there. _(v0.2.1 named only the files, so its PyPI files have no attestations, and PyPI takes them only with an upload.)_ The step needs PyPI to trust `release.yml` in the `release` environment for both projects, which only the owner can set up, so it runs only when the `release` environment's variable `PYPI_TRUSTED_PUBLISHING` is `true`, and is skipped with a warning otherwise, as a missing secret is. Before uploading, it reads `https://pypi.org/pypi/<project>/<pv>/json` and skips a file PyPI already has with the same SHA-256, and stops on one with other contents, because PyPI files can't be replaced.
- **The dry run** runs `uv publish --dry-run --trusted-publishing never` on the same files, and signs the attestations when the run has an OIDC token, so signing is proven before a tag. Nothing uploads them.
- **uv in the workflow.** The smoke, publish and verify jobs add `astral-sh/setup-uv`, pinned by SHA as in `.github/actions/setup`, with `pyproject.toml` in their sparse checkout so it reads `required-version`.

### 15. Under 10 minutes

_(Added after v0.2.1, whose run took 18 minutes.)_ Every run of this workflow, a tag's included, finishes in under 10 minutes. v0.2.1's time went to the hub's six cross-compiles (2–3.5 minutes of `build`), a macOS cell that queued for 5 minutes, Windows arm64 (3 minutes) and `prepare` running before `build`.

- **`version` is its own job,** with no setup. `build` and `prepare` both start after it, in parallel.
- **`make dist` runs `make build-dist`,** not `make build` (§4).
- **The Go build cache for GoReleaser's targets comes from `main`.** CI's `release-cache` job runs on every push to `main`. It runs `goreleaser build --snapshot` with the same config and saves `~/.cache/go-build` under a key made from `go.mod`, `go.sum` and `goreleaser.yaml`. `build` restores that key with `actions/cache/restore` and never saves. Cold, the six targets take 42 seconds on an M-series Mac and 2–3.5 minutes on a 4-core runner. Warm, they take about a second, plus whatever changed in the hub. Only `main` writes the cache: a tag's run can read caches from the default branch, a PR's run writes only to its own scope, and this workflow never saves one. So the bytes in a release still come from the tagged source and `main`'s own builds. A tag pushed straight after a `go.sum` change, before `release-cache` finishes, builds cold and takes a few minutes more.
- **Three smoke cells:** Linux amd64, Linux arm64 and Windows amd64 (§8).
- **Expected times:** `version` under 30 seconds, `build` about 2.5 minutes, the slowest smoke cell about 2 minutes, `publish` about 3 minutes and `verify` about 1 minute.

## Options considered

- **GoReleaser end to end, publishing included.** OSS GoReleaser builds and publishes in one run. Either it publishes before the smoke test, or it rebuilds for the real run, and then the published bytes aren't the tested ones. Skipping on a missing secret is also awkward in its config. Rejected: GoReleaser builds, and §9 publishes.
- **Our own scripts for cross-compiling, archives, checksums and signing.** GoReleaser already handles archive formats, reproducible builds, checksums and cosign, and later Homebrew, Scoop and deb/rpm through config. Rejected.
- **A non-`v` test tag** such as `test-0.1.0`. It clutters the tags, needs a push, and tests nothing a `workflow_dispatch` or PR run doesn't. Rejected.
- **Pushing dry-run images to GHCR** under a `dryrun-*` tag. That fills the public package with tags nobody should pull. Rejected for an OCI archive that the publish step pushes unchanged.
- **A long-lived signing key** (a cosign key pair or GPG). The owner would have to hold and rotate a secret. Rejected, as the Product Manager decided.
- **GitHub artifact attestations** (`actions/attest-build-provenance`) instead of cosign. Verifying them needs `gh` and GitHub's API, while a cosign bundle verifies offline and is the usual choice for Go and container tools. They can be added alongside later.
- **Independent package versions (changesets).** The packages change together, and lockstep needs no release PR per package. Revisit if the SDK needs its own pace.
- **Built-in TLS (ACME).** It needs public DNS, ports 80 and 443, and certificate storage, which reverse proxies already handle well. Not for v0.1.
- **`koopla hub start` in the CLI,** wrapping the hub binary. The CLI would have to find or download the binary. That is a later command, if people ask for it. [ADR-0032](0032-local-daemon-single-user-hub-autostart-and-discovery.md) adds `koopla daemon`, which finds the binary and runs it at login.
- **Keeping `@koopla/cli` and writing `npx @koopla/cli init`.** That differs from every artboard. A second `koopla` package that wraps `@koopla/cli` collides on the `koopla` bin. Rejected for the rename.
- **`install.sh` into `/usr/local/bin` with `sudo`.** A piped script that prompts for a password is a bad first impression and a security smell. Rejected.
- **A local registry (Verdaccio) for the npm smoke test.** It is closer to a real publish, but it is one more service. Installing the tarballs into a new project tests the same contents.
- **A root `CHANGELOG.md`.** ADR-0028 chose one file per release, and the GitHub release pages and koopla.dev/changelog render it.

## Consequences

- **For the owner (BORG-473):** the npm token must also publish the unscoped `koopla`, and the two adapters under `@koopla` (§14). For PyPI, the owner adds a trusted publisher (repository `koopla-dev/koopla`, workflow `release.yml`, environment `release`) to the existing project `koopla` and, as a pending publisher, to `koopla-spec`, then sets `PYPI_TRUSTED_PUBLISHING=true` on the `release` environment. GitHub's container package may start private, in which case the owner makes `ghcr.io/koopla-dev/hub` public once, after the first tag (BORG-419's checklist). Without the Docker Hub secrets, BORG-419 replaces `koopla/hub` with `ghcr.io/koopla-dev/hub` in the docs, the README and the CLI's hints.
- **A tag without secrets is a partial release:** GitHub and GHCR only. The run says so, and a re-run after BORG-473 finishes it.
- **macOS and Windows binaries carry no Apple or Microsoft signature,** because notarization and Authenticode need paid accounts. `install.sh` downloads with curl, which Gatekeeper doesn't quarantine. A zip downloaded in a browser needs `xattr -d com.apple.quarantine` on macOS, and SmartScreen warns on Windows. The docs say so. Revisit when spending is on the table.
- **`go install …/koopla-hub@v0.1.0` builds a hub without the dashboard,** because `dist/` isn't committed. The docs don't offer it.
- **The CLI rename** touches 18 references across `package.json` files, `e2e`, `examples`, the AGENTS files and the README. Older ADRs keep the old name as history.
- **Every PR gets a `## Changelog` section.** That is a little more writing in exchange for release notes nobody has to reconstruct. PRs merged before this one have none, so the 0.1.0 notes are written by hand from the draft's list.
- **Dry runs** cost runner minutes, which are free on a public repository, and add one public Rekor entry each.
- **The `ci` check stays Ubuntu-only.** The release workflow is the only one on macOS and Windows until P4.

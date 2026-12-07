---
title: Upgrading
description: How Koopla's versions work, what a new release can change, and how to move a hub and its apps to it.
---

## One version for everything

Every release has one version, shared by the hub binaries, the hub's image, `@koopla/sdk`, `@koopla/spec` and the `koopla` CLI. Run the same version of each.

```console
$ koopla-hub --version
koopla-hub 0.1.0
$ npx koopla --version
0.1.0
```

Versions follow [semantic versioning](https://semver.org). A version with a hyphen, such as `0.1.0-rc.1`, is a prerelease: npm publishes it under the `next` tag, and the image gets only that exact tag. Stable releases are npm's `latest`, and the image is tagged with the version, the minor version (`0.1`) and `latest`.

While the major version is 0, a release may have breaking changes in a minor version, such as `0.2.0`. A patch release never has them.

## The spec's version is separate

A manifest names the spec version it follows in its `koopla` field, `"0.1"`. That is the version of the contract format, not of the software, and it changes far less often:

- A spec version is frozen once it is released. A later minor version, such as 0.2, only adds: every manifest valid under 0.1 stays valid and means the same.
- A hub refuses a manifest whose spec version it doesn't support, and says which ones it does.
- Every version of the spec keeps its own page and schemas, such as [`/spec/0.1/`](/spec/0.1/).

## Before you upgrade

Read the [changelog](/changelog/). A release with breaking changes lists them first, each with what to do about it.

Back up the hub's database ([Self-hosting](/docs/self-hosting/#backups)). The new hub migrates it when it starts, and an older hub can't open a migrated database: it stops with "the database has schema version N, but this hub knows only up to M". The backup is the way back.

## Upgrade the hub

Stop the hub, install the new version, and start it on the same database. While it is down, apps get `HubUnreachableError` when they publish. Calls the hub hasn't sent yet are in its database, and go out when it starts again.

```console title="Docker"
$ docker pull ghcr.io/koopla-dev/hub:0.1
$ docker rm -f koopla-hub
$ docker run -d --name koopla-hub \
    -p 127.0.0.1:7400:7400 \
    -v koopla-data:/data \
    ghcr.io/koopla-dev/hub:0.1
```

```console title="Binary"
$ curl -fsSL https://koopla.dev/install.sh | sh
$ koopla-hub
```

- **Docker:** the data is in the `koopla-data` volume, so a new container keeps it. Pull an exact tag, such as `0.1.0`, to choose the version.
- **Binary:** `install.sh` installs the latest stable release over the old binary. Set `KOOPLA_VERSION=0.1.0` to install a given one. Start it with the same `--db` and flags as before.

The operator token, the app tokens and the key the hub signs calls with are in the database, so nothing has to pair again.

## Upgrade apps and the CLI

In each app, move `@koopla/sdk` to the new version, and run the same version of the CLI:

```console title="npm"
$ npm install @koopla/sdk@latest
$ npx koopla@latest --version
```

```console title="pnpm"
$ pnpm add @koopla/sdk@latest
$ pnpm dlx koopla@latest --version
```

Then run `koopla init` again: a new CLI may describe your code more precisely, and init shows each change to `koopla.json` before it writes. If the contract changed, bump its `version` and run `koopla test` before you deploy ([Contracts](/docs/contracts/)).

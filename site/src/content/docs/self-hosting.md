---
title: Self-hosting
description: Run the hub with Docker or as a single binary, keep its data safe, and put it behind TLS when other machines reach it.
---

## Install

```console title="Docker"
$ docker run -d --name koopla-hub \
    -p 127.0.0.1:7400:7400 \
    -v koopla-data:/data \
    ghcr.io/koopla-dev/hub:0.1
$ docker logs koopla-hub
```

```console title="Binary"
$ curl -fsSL https://koopla.dev/install.sh | sh
$ koopla-hub
```

At its first start the hub prints the operator token, once. Then it serves the dashboard and its API on port 7400.

The hub needs no Node. Your apps do: `@koopla/sdk` runs on Node 22 or later, and the `koopla` CLI that pairs them needs Node 24 or later.

**The image** is `ghcr.io/koopla-dev/hub`, for `linux/amd64` and `linux/arm64`. Each release is tagged with its version, such as `0.1.0`, and stable releases also as `0.1` and `latest`. It is a distroless image with no shell. The hub runs as a non-root user (65532) and keeps its database at `/data/koopla-hub.db`, so mount a volume on `/data`.

**`install.sh`** installs `koopla-hub` for Linux or macOS, on amd64 or arm64. It checks the download's SHA-256 against the release's checksums, and stops without installing anything if they differ. It puts the binary in `~/.local/bin` and never runs `sudo`. These variables change what it does:

| Variable             | Effect                                                                  |
| -------------------- | ----------------------------------------------------------------------- |
| `KOOPLA_VERSION`     | Install this version, such as `0.1.0`, instead of the latest stable one |
| `KOOPLA_INSTALL_DIR` | Install into this folder instead of `~/.local/bin`                      |

On Windows, download the zip for your architecture from the [releases page](https://github.com/koopla-dev/koopla/releases).

## Flags

| Flag                     | Default                                    | What it does                                                                                                                                                                                                                                                                                |
| ------------------------ | ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `--listen`               | `127.0.0.1:7400`                           | The address the hub serves the dashboard and its API on                                                                                                                                                                                                                                     |
| `--db`                   | `koopla-hub.db`                            | The SQLite database file. It is created when missing                                                                                                                                                                                                                                        |
| `--name`                 | `KOOPLA_HUB_NAME`, then the machine's name | The hub's name, as the dashboard and the CLI show it. The image sets `KOOPLA_HUB_NAME=koopla-hub`                                                                                                                                                                                           |
| `--allow-http-apps`      | off                                        | Call apps and the audit webhook at `http://` addresses on any host. Without it, `http://` works only on loopback                                                                                                                                                                            |
| `--mcp-config`           | none                                       | A JSON file of the stdio MCP servers the hub runs as apps ([MCP servers](/docs/mcp-servers/#stdio-servers))                                                                                                                                                                                 |
| `--sealing-key-file`     | the `--db` path plus `.key`                | The key that seals MCP servers' bearer tokens, created on the first start ([The sealing key](#the-sealing-key))                                                                                                                                                                             |
| `--home`                 | none                                       | Run for one user, as the [local daemon](/docs/local-daemon/): the database, its sealing key, the operator token, `hub.json`, a lock and the log go in this folder, and `--listen` must be loopback. Replaces `--db`. With `--reset-operator-token`, the new token goes to the folder's file |
| `--public-url`           | `http://127.0.0.1:<port>` of `--listen`    | The address browsers reach the hub at, for MCP servers' sign-ins ([Signing in](#signing-in-to-mcp-servers))                                                                                                                                                                                 |
| `--reset-operator-token` |                                            | Revoke the operator token and every dashboard session, print a new token and exit. Works while the hub runs                                                                                                                                                                                 |
| `--stop-with-stdin`      | off                                        | Stop, as on SIGTERM, when standard input ends, so the hub stops with the process that started it                                                                                                                                                                                            |
| `--version`              |                                            | Print `koopla-hub <version>` and exit                                                                                                                                                                                                                                                       |

The binary listens on loopback by default, because the hub serves plain HTTP. Change `--listen` only behind a reverse proxy or on a network you trust ([TLS](#tls-and-a-reverse-proxy)).

In the image, the hub listens on `0.0.0.0:7400` inside the container, and the host side of `-p` decides who can reach it. `-p 127.0.0.1:7400:7400` keeps it on your machine. Arguments after the image name replace the image's own, `--listen=0.0.0.0:7400 --db=/data/koopla-hub.db`, so repeat them when you add a flag. `--version` alone needs neither. To rename the hub, pass `-e KOOPLA_HUB_NAME=…` before the image name instead.

## For a team

A hub is for one person until its operator invites others. The operator token acts as an owner: sign in with it, open Settings › Members and invite people by email. Each person opens their invite link once, picks a name and gets a member token, shown once, which works in the dashboard and in the CLI (set `KOOPLA_OPERATOR_TOKEN` to it). A person has one of three roles:

- **Viewer:** reads everything, and changes nothing.
- **Editor:** also changes how apps work together: applies rules, replays failed calls, pairs apps and keeps their tokens.
- **Owner:** also invites and removes people, changes roles and sets the hub's name, how long it keeps events, and its notifications.

Two things make a team hub work off your machine:

- **`--public-url`** is the address invite links start with. Without it they point at `http://127.0.0.1`, which only works on the hub's own machine. Set it to the address your team uses, such as `https://hub.example.com`.
- **Email** needs an SMTP server of yours. Set `KOOPLA_SMTP_URL` (`smtp://user:password@mail.example.com:587`, which starts with STARTTLS, or `smtps://…` for TLS from the first byte) and `KOOPLA_SMTP_FROM` (an address, such as `koopla@example.com`) in the hub's environment, not as flags: `ps` shows flags. The hub then emails each invite, and owners can turn on the email channel in Settings › Notifications, which goes to every owner and editor. Without them, Settings › Members shows each invite's link once, to copy and send yourself, and notifications can go to Slack or a webhook.

A hub started with `--home`, the [local daemon](/docs/local-daemon/), has no members: it serves one person on loopback.

To reset the operator token of a hub in Docker:

```console
$ docker exec koopla-hub /koopla-hub --db /data/koopla-hub.db --reset-operator-token
```

## Calling apps on the Docker host

The hub calls each app at its manifest's `transport.url`. Inside a container, `localhost` is the container itself, so a hub in Docker can't call apps that run on your machine at `http://localhost:3000`. On your machine, either run the binary, or give the container a way to the host and tell your apps to publish that address:

1. Start the hub with `--add-host=host.docker.internal:host-gateway`, which Docker Desktop already provides and Linux needs, and with `--allow-http-apps`, because `host.docker.internal` isn't loopback:

   ```console
   $ docker run -d --name koopla-hub \
       -p 127.0.0.1:7400:7400 \
       -v koopla-data:/data \
       --add-host=host.docker.internal:host-gateway \
       ghcr.io/koopla-dev/hub:0.1 \
       --listen=0.0.0.0:7400 --db=/data/koopla-hub.db --allow-http-apps
   ```

2. In each app's `.env.local`, set `KOOPLA_APP_URL` to the app's address as the container sees it, such as `KOOPLA_APP_URL=http://host.docker.internal:3001/koopla`, before you run `koopla pair`. Pairing and the SDK both publish that address ([Web apps](/docs/web-apps/#configuration)).

Apps still reach the hub at `http://localhost:7400`, through the published port. In production, give each app an `https://` address and leave `--allow-http-apps` off.

## Data

Everything the hub keeps is in its database file: apps and every version of their manifests, the rule revisions, events and calls, tokens, the key it signs calls with, the sealed bearer tokens of MCP servers, and the audit log. The one other file is the sealing key, `koopla-hub.db.key`. SQLite runs in WAL mode, so `koopla-hub.db-wal` and `koopla-hub.db-shm` sit beside the file while the hub runs.

| Data                                        | Kept                                                    |
| ------------------------------------------- | ------------------------------------------------------- |
| Events and their calls                      | 7 days, longer while a call is still waiting to be sent |
| Manifests, rule revisions and the audit log | for good                                                |
| Pairing codes                               | 24 hours after they expire                              |

## Backups

Back up the database file. It holds the hub's secrets in hashed form and its signing key, so a hub restored from a backup keeps every app's pairing. A hub that loses it starts empty, and every app has to pair again.

- **While the hub runs,** copy it with SQLite's online backup, which is safe alongside the hub's writes: `sqlite3 koopla-hub.db ".backup koopla-hub-backup.db"`.
- **Or stop the hub** and copy the database file, with its `-wal` and `-shm` files if they are there. For Docker, stop the container and copy the volume.

To restore, stop the hub, put the backup in place of `koopla-hub.db`, and start it.

Back up the sealing key too, and keep it apart from the database backups: a copy of the database alone opens no MCP server. A hub restored without its key keeps everything else, and Settings shows each MCP server's bearer token as unreadable until you set it again.

## The sealing key

The hub presents some MCP servers a bearer token ([MCP servers](/docs/mcp-servers/#servers-that-need-a-bearer-token)). It stores each one sealed with AES-256-GCM, under a key it keeps outside the database:

- **On the first start** the hub creates `koopla-hub.db.key` beside the database, readable only by its user (mode `0600`), and logs its path once. In the image that is `/data/koopla-hub.db.key`, on the same volume.
- **The file** holds `kpl_seal_` and 64 lowercase hex characters. A file that isn't a key stops the hub at start with exit code 2 and the file's path. The hub logs a warning when other users can read it.
- **With another key**, tokens sealed under the old one stay stored but aren't sent, and the hub names their apps in one warning at start. Starting again with the right file brings them back.

To keep the key out of the volume, make one and hand it to the hub as a Docker secret, or any read-only file:

```console
$ printf 'kpl_seal_%s\n' "$(openssl rand -hex 32)" > koopla-seal
$ chmod 600 koopla-seal
```

Then mount it and point `--sealing-key-file` at it, such as `--sealing-key-file=/run/secrets/koopla-seal`. The file must be readable by the hub's user (65532 in the image).

## TLS and a reverse proxy

The hub doesn't terminate TLS. A hub that other machines reach, such as one your production apps or CI use, sits behind a reverse proxy that does. [Caddy](https://caddyserver.com) gets and renews certificates by itself, so a `Caddyfile` of three lines is enough:

```text title="Caddyfile"
hub.example.com {
	reverse_proxy 127.0.0.1:7400
}
```

- Keep the hub on loopback, or on a private network only the proxy reaches. With Docker, publish it on `127.0.0.1` as above.
- Apps then use `KOOPLA_HUB=https://hub.example.com`, and `koopla pair --hub https://hub.example.com` writes it to `.env.local`.
- The dashboard's live updates are a Server-Sent Events stream. Caddy passes it through unbuffered. With another proxy, turn off response buffering for `/api/v1/stream`.
- The hub sets its session cookie's `Secure` flag only when it serves TLS itself, so behind a proxy the cookie lacks it. Serve the hub only through the proxy's `https://` address, so the cookie never travels in clear.

## Signing in to MCP servers

When the hub signs in to an MCP server with OAuth ([MCP servers](/docs/mcp-servers/#servers-that-need-a-sign-in)), the authorization server sends the browser back to the hub, at `--public-url` plus `/api/v1/oauth/callback`. Only the browser has to reach that address: the authorization server never connects to the hub.

- **On loopback, nothing to set.** The default, `http://127.0.0.1:7400`, works from a browser on the hub's machine, for the binary and for the Docker image published on `127.0.0.1` as above.
- **From another machine,** tunnel to the hub with the same port, then open the sign-in address in that machine's browser:

  ```console
  $ ssh -L 7400:127.0.0.1:7400 hub-host
  ```

- **Behind a reverse proxy,** start the hub with the address browsers use, such as `--public-url https://hub.example.com`. It must be `https://`, or `http://` on loopback, with no query. A path is kept, for a hub at a prefix.
- **Changing it is safe.** Grants already made keep refreshing, and the next sign-in registers the hub again with the new address.

## Verifying a release

Each release's `checksums.txt` is signed with [Sigstore](https://www.sigstore.dev) through GitHub's OIDC, with no long-lived key, and so is each image. `install.sh` verifies the signature itself when `cosign` is installed. To check by hand:

```console
$ cosign verify-blob checksums.txt --bundle checksums.txt.sigstore.json --certificate-identity-regexp '^https://github\.com/koopla-dev/koopla/\.github/workflows/release\.yml@refs/tags/v' --certificate-oidc-issuer https://token.actions.githubusercontent.com
$ cosign verify ghcr.io/koopla-dev/hub:0.1.0 --certificate-identity-regexp '^https://github\.com/koopla-dev/koopla/\.github/workflows/release\.yml@refs/tags/v' --certificate-oidc-issuer https://token.actions.githubusercontent.com
```

## Health

`GET /api/v1/hub` answers the hub's name, version and health to the operator. Without one, the hub answers `401`, which is how a probe tells that a Koopla hub is up. The CLI finds a hub this way.

Upgrading a hub is covered in [Upgrading](/docs/upgrading/).

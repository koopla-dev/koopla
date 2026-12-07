---
title: Security
description: Who can do what on a hub, how its tokens work, how apps know a call came from their hub, and how the audit log shows every change.
---

## Credentials

A request to the hub acts for one of three principals, each with its own credential:

| Principal | Credential                     | Comes from                                         | May                                            |
| --------- | ------------------------------ | -------------------------------------------------- | ---------------------------------------------- |
| Operator  | the operator token, `kpl_op_…` | printed once when the hub first starts             | everything                                     |
| App       | an app token, `kpl_live_…`     | `koopla pair`, which exchanges a pairing code      | what its scopes allow, for its own app only    |
| CI        | a CI token, `kpl_ci_…`         | the operator, in **Settings › Pairing and tokens** | check its own app's contract, and nothing else |

Every token is a bearer secret of 32 random bytes after its prefix. The prefixes let secret scanners recognise a leaked token. The hub never stores a secret: it keeps its SHA-256 hash, and shows only the prefix and the first 4 hex characters in lists, such as `kpl_live_3f9a`.

## The operator token

At its first start the hub prints the operator token to its error output, once. Use it to sign in to the dashboard, and as `KOOPLA_OPERATOR_TOKEN` for the CLI's operator commands, such as `koopla rules apply`. There is exactly one.

:::warning[The operator token can change everything]
It applies rules, creates pairing codes, revokes tokens and reads every event. Keep it in a password manager. Never put it in an app's environment or in CI: apps need their own token, and CI needs a CI token.
:::

If it leaks or is lost, reset it. The command revokes the old token and every dashboard session, and prints a new token. It works while the hub runs:

```console
$ koopla-hub --db koopla-hub.db --reset-operator-token
```

The dashboard doesn't keep the operator token in the browser. Signing in swaps it for a session cookie that scripts can't read (`HttpOnly`, `SameSite=Strict`), which lasts 30 days or until you sign out.

## Pairing codes

The operator creates a pairing code in **Settings › Pairing and tokens**. A code such as `KPL-7Q4-M2X`:

- works once, for 10 minutes
- isn't tied to an app: the app id comes from the manifest exchanged with it
- grants the default scopes, `actions:serve`, `contracts:publish` and `events:publish`

The hub allows 10 failed exchanges a minute across the whole hub, so a code can't be guessed in its 10 minutes. Whoever holds a live code can pair any app id, including one that already exists, so pass codes only to people you'd let do that. The new token shows in the token list at once.

## Tokens and scopes

An app token acts only for its own app, and only as its scopes allow:

| Scope               | Lets the app                                                   |
| ------------------- | -------------------------------------------------------------- |
| `contracts:publish` | publish its manifest                                           |
| `actions:serve`     | declare actions, and be sent calls                             |
| `events:publish`    | declare events, and publish them                               |
| `contracts:check`   | check its manifest against the live one, as `koopla test` does |

A token keeps its scopes for life. To change them, pair again with a code that grants the new set, then revoke the old token.

**Revoking** a token in **Settings › Pairing and tokens** works at once: the hub checks every request against its store, with no cache. The hub also stops sending calls to an app that has no active token with `actions:serve`.

**Where tokens live:** `koopla pair` writes the app token to `.env.local`, readable by you only, and adds that file to `.gitignore`. In production, keep `KOOPLA_TOKEN` in your host's secrets ([Web apps](/docs/web-apps/#tokens-and-envlocal)).

## TLS

The hub serves plain HTTP and doesn't terminate TLS. A token sent over plain HTTP can be read by anyone on the path, so:

- The binary listens on `127.0.0.1:7400` by default, reachable from your machine only.
- A hub other machines reach sits behind a reverse proxy that terminates TLS ([Self-hosting](/docs/self-hosting/#tls-and-a-reverse-proxy)).
- `koopla pair` warns with [`W-PLAIN-HTTP`](/docs/errors/plain-http/) when it pairs over `http://` with a hub that isn't on your machine.

## Signed calls

The hub signs every call it sends to a web app, so the app can tell that a call came from its hub and not from someone who found its URL. Signatures follow [Standard Webhooks](https://github.com/standard-webhooks/standard-webhooks/blob/main/spec/standard-webhooks.md) with Ed25519 keys. The signature covers the receiving app's id, the call id, the time and the exact body, so a call signed for one app fails at another.

The SDK checks it on every call, before it parses the body:

- It refuses a call whose signature doesn't verify with the hub's keys, or that was signed more than 5 minutes from its own clock, with `401`, and the action doesn't run.
- It fetches the hub's public keys from `GET /api/v1/call-keys` when it connects, and again when no key verifies.
- It doesn't run the same call id and attempt twice: it remembers each for 10 minutes, in memory, per process.

An app without the SDK can check the signature with any Standard Webhooks library. [Spec §7](/spec/0.1/#authentication) has the details. Calls to MCP servers aren't signed: a server has no way to check them.

## What the hub calls

The hub only sends calls to addresses it is allowed to reach:

- `https://` addresses, and `http://` addresses on the hub's own machine. Other `http://` addresses need `--allow-http-apps`.
- Never a link-local address, and never through a redirect.

The same rules cover the audit webhook.

## The audit log

The hub records every change made to it as an entry that can't be edited or deleted: pairings, published contracts, rule applies and rollbacks, paused and resumed rules, new codes, revoked tokens, operator token resets and settings. Each entry says who made the change, with which token, and which apps it involves. Only the operator reads the log, on the dashboard's Audit page. Entries are kept for good.

Each entry carries the SHA-256 hash of the entry before it, so a changed entry no longer matches, and a removed one leaves a gap. [`koopla audit verify`](/docs/cli/audit-verify/) checks the whole chain:

```console
$ npx koopla audit verify
✓ Verified 8 entries on hub.local  the chain is intact

    head   #8 · 2026-12-07 15:50:25
    hash   2e8d573c2d4a

Note the head somewhere else: a later check can show a rewrite against it
```

Someone with the database file could rewrite every hash after an edit, or cut the newest entries. To catch that, keep a copy of the head somewhere else:

- **Stream the log.** Point the audit webhook at a log service, on the dashboard's Audit page or with `PUT /api/v1/audit/webhook`. The hub sends each new entry, in order, signed like a call.
- **Export it.** `GET /api/v1/audit/export` answers the entries as CSV, from which anyone can recompute every hash.

[Spec §8](/spec/0.1/#8-the-hubs-api) defines the hash and the export.

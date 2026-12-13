# ADR-0019: The audit log: entries, the hash chain, `koopla audit verify`, the CSV export and the webhook stream

- **Status:** Accepted
- **Date:** 2026-12-07
- **Issue:** BORG-411

## Context

BORG-411 turns ADR-0017's one `audit_log` writer into a tamper-evident record of who changed what on the hub:

- record pairings, token changes, rule applies and rollbacks, pauses, replays and settings changes
- hash-chain the entries so that any edit or gap shows, and check the chain with `koopla audit verify`
- an Audit page with filters by actor, app and kind of change
- a CSV export, and a stream of new entries to a webhook

It is done when changing one stored entry makes `verify` fail and name that entry, and when the page matches the Audit artboard (`design/artboards/dashboard/audit-log.png`, `design/source/Audit.dc.html`). The artboard shows entries grouped by day, each with a time, an avatar, "<actor> <sentence>", a kind tag (`rule`, `contract`, `replay`, `app`, `token`, `member`, `settings`, `hub`) and Details. It also has Everyone, People, Apps and Hub chips, "Search changes", "Export CSV" (`✓ audit-2026-12-06.csv`), a "This week: 41 changes" card split by People, Apps and Hub, a "Stream to a webhook" toggle with an Endpoint field, and the line "Entries can't be edited or deleted. Each one is hash-chained to the one before, so gaps are detectable." Its footer says "Older entries load as you scroll · kept for 90 days".

**What is already fixed elsewhere:**

- **[ADR-0017 §7](0017-koopla-rules-apply-rollback-audit-and-last-ran.md#7-the-audit-record)**: `audit_log` (`aud_<ULID>` ids, `actor` of `operator`, `app` or `hub`, `token`, `app`, a dotted `action`, and a JSON `detail` shaped by the action). `core.Rules` writes one entry in the same `Update` as each stored revision. The store port can only append (`AddAuditEntry`). "BORG-411 decides retention, the read API, the page and the `audit` topic … it can also add the artboard's hash chain."
- **[ADR-0007](0007-hub-authentication-pairing-tokens-and-scopes.md)**: principals, token and code ids, the operator token and its reset, revocation, and the rule that every `core` use case takes `who` and checks it first.
- **[ADR-0008 §3](0008-dashboard-serving-live-updates-and-theming.md#3-live-updates-one-server-sent-events-stream)**: topics on the live stream are published after a commit.
- **[ADR-0009 §4 and §8](0009-hub-calls-to-apps.md#4-the-caller-port-and-the-json-rpc-adapter)**: which URLs the hub may dial, and Standard Webhooks `v2a` signatures with the hub's Ed25519 call key (`spec/callsig`).
- **[ADR-0013 §4](0013-delivery-retries-idempotency-and-the-offline-queue.md#4-backoff-and-where-attempts-are-set)**: `domain.Backoff`.
- **[ADR-0015 §3 and §4](0015-events-feed-read-model-activity-and-filters.md#3-the-list-get-apiv1events)**: keyset pages, at most 5,000 candidates a request, and `query_invalid`.
- **[ADR-0017 §2](0017-koopla-rules-apply-rollback-audit-and-last-ran.md#2-the-hub-and-the-operator-token)**: how a CLI command finds the hub and the operator token.

This ADR decides the rest: the entry and its actions, the chain's format, where audit writes sit between the core and storage, how `verify` names a broken entry, the read API, the CSV export, the webhook stream, and retention.

## Decision

### 1. What changes, by package

| Package                          | Gains                                                                                                                                                                                              |
| -------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `spec`                           | `AuditEntry`, `AuditPage`, `AuditQuery`, `AuditStats`, `AuditVerification`, `AuditWebhook`, `AuditWebhookRequest` and `AuditWebhookMessage` in `hub-api.schema.json`; the `audit` topic; README §8 |
| `hub/internal/domain`            | the entry with `Seq`, `Apps`, `Prev` and `Hash`; the actions and their kinds; a constructor per action; the hash; `SealAuditEntry`; `ChainVerifier`; `AuditFilter`; `AuditWebhook`                 |
| `hub/internal/core`              | `appendAudit`, which every writer calls inside its `Update` (§4); the `Audit` use cases (§5 to §8); `AuditStream` and its `AuditSender` port (§8); `Feed.Notify`                                   |
| `hub/internal/store/sqlite`      | migration `0011_audit_chain.sql`; the reads in §4; the webhook's row                                                                                                                               |
| `hub/internal/transport/httpapi` | the endpoints in §10, the CSV writer (§7)                                                                                                                                                          |
| `hub/internal/transport/egress`  | new: the outbound HTTP client and its address rules, moved out of `jsonrpc` (§8)                                                                                                                   |
| `hub/internal/transport/webhook` | new: `core.AuditSender`, which signs and posts one entry (§8)                                                                                                                                      |
| `cli`                            | `koopla audit verify` (§5)                                                                                                                                                                         |
| `dashboard`                      | the Audit page in place of its placeholder (§11)                                                                                                                                                   |

### 2. The entry

| Field    | Holds                                                                                                                   |
| -------- | ----------------------------------------------------------------------------------------------------------------------- |
| `seq`    | its place in the chain: 1, 2, 3 and so on, with no gaps. Lists, pages, the export and the webhook all go by it          |
| `id`     | `aud_<ULID>`, as in ADR-0017. It names the entry to people and is the webhook's `webhook-id`                            |
| `at`     | when the change was made, to the millisecond                                                                            |
| `actor`  | `operator`, `app` or `hub`: the artboard's People, Apps and Hub. People are the operator until members exist (BORG-427) |
| `token`  | the id of the credential the actor used. `null` for the hub                                                             |
| `app`    | the acting app, for an `app` actor                                                                                      |
| `apps`   | every app the change involves, sorted and without repeats, the acting app included. The `app` filter reads it (§6)      |
| `action` | `<kind>.<verb>`. The kind is the artboard's tag and the "kind of change" filter, so it is never stored apart            |
| `detail` | a JSON object shaped by the action                                                                                      |
| `prev`   | the `hash` of entry `seq − 1`, or 64 zeros for entry 1                                                                  |
| `hash`   | §3                                                                                                                      |

**Actions.** BORG-411 writes the first eight. The others are named so that their issues follow the same pattern.

| Action                   | Actor                | `apps`                                                           | `detail`                                                                                                                                                                           | Written by                                                                                                                                                                                                                                                                                                                                                                                                              |
| ------------------------ | -------------------- | ---------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `rule.applied`           | operator             | the `from` and `to` apps of every added, changed or removed rule | ADR-0017 §7's                                                                                                                                                                      | `Rules.Apply`                                                                                                                                                                                                                                                                                                                                                                                                           |
| `rule.rolled_back`       | operator             | as `rule.applied`                                                | ADR-0017 §7's, with `restores`                                                                                                                                                     | `Rules.Apply` with `restore`                                                                                                                                                                                                                                                                                                                                                                                            |
| `contract.published`     | app, operator or hub | the app                                                          | `{ "version": "3.1.0", "previous": "3.0.2" }`; `previous` is `null` for an app's first                                                                                             | `Registry.Publish` and `Access.Pair`, only when they store a new version. `MCP.Sync` as the hub, and `MCP.Pair` ([ADR-0025 §5](0025-mcp-servers-as-apps-lifecycles-tools-versions-and-pairing.md#5-versions))                                                                                                                                                                                                           |
| `app.paired`             | app                  | the app                                                          | `{ "code": "pc_…", "token": "tok_…", "scopes": [ … ] }`. `token` is also the entry's `token`                                                                                       | `Access.Pair` and `MCP.Pair`, after its `contract.published`                                                                                                                                                                                                                                                                                                                                                            |
| `token.code_created`     | operator             | none: a code isn't tied to an app (ADR-0007 §4)                  | `{ "code": "pc_…", "scopes": [ … ], "expiresAt": "…" }`                                                                                                                            | `Access.CreatePairingCode`                                                                                                                                                                                                                                                                                                                                                                                              |
| `token.revoked`          | operator             | the token's app                                                  | `{ "token": "tok_…", "prefix": "kpl_live_3f9a" }`, with `"serverCredential": "bearer"` or `"oauth"` when it deleted one                                                            | `Access.RevokeToken`, only when it revokes: a repeat revoke writes nothing. `MCP.Pair` and `Consents.Callback`, for each older token a re-pairing supersedes ([ADR-0030 §5](0030-mcp-server-credentials-bearer-tokens-sealed-storage-and-revocation.md#5-revocation-re-pairing-and-rotation))                                                                                                                           |
| `token.credential_set`   | operator or app      | the token's app                                                  | `{ "token": "tok_…", "prefix": "kpl_live_3f9a", "kind": "bearer" \| "oauth", "origin": "https://…" }`, with `"issuer": "https://…"` for `oauth`                                    | `MCP.Pair` with a bearer, after `app.paired`, and `MCP.SetCredential` ([ADR-0030 §7](0030-mcp-server-credentials-bearer-tokens-sealed-storage-and-revocation.md#7-the-api)). `Consents.Callback` with a grant: a pairing's after `app.paired`, by the app, and one from Settings by the operator ([ADR-0034 §6, §7](0034-mcp-oauth-discovery-registration-callback-and-refresh.md#6-pairing-a-server-that-needs-oauth)) |
| `token.consent_lapsed`   | hub                  | the token's app                                                  | `{ "token": "tok_…", "prefix": "kpl_live_3f9a", "issuer": "https://…", "failure": "refused" \| "no_refresh_token", "error": "invalid_grant" }`; `error` is `null` unless `refused` | `Refresher`, when a grant needs someone to sign in again, once per lapse ([ADR-0034 §9](0034-mcp-oauth-discovery-registration-callback-and-refresh.md#9-the-refresher-and-needs-consent-again))                                                                                                                                                                                                                         |
| `token.operator_created` | hub                  | none                                                             | `{ "token": "tok_…", "reason": "first_start" \| "reset", "sessionsRevoked": 3 }`                                                                                                   | `Access.EnsureOperator` when it creates one, and `Access.ResetOperator`                                                                                                                                                                                                                                                                                                                                                 |
| `token.ci_created`       | operator             | the token's app                                                  | `{ "app": "budget", "token": "tok_…", "prefix": "kpl_ci_55f1" }`                                                                                                                   | `Access.CreateToken` ([ADR-0021 §3](0021-koopla-test-the-check-endpoint-ci-tokens-and-output.md#3-who-may-check-and-ci-tokens))                                                                                                                                                                                                                                                                                         |
| `settings.changed`       | operator             | none                                                             | `{ "setting": "audit.webhook", "before": { … }, "after": { … } }`, URLs shortened (§8)                                                                                             | `Audit.SetWebhook`                                                                                                                                                                                                                                                                                                                                                                                                      |
| `rule.paused` and others | hub, operator        | the rules' apps                                                  | [ADR-0022 §9](0022-auto-pause-paused-queue-and-pinning.md#9-the-api-the-audit-entries-and-the-cli)                                                                                 | ADR-0022 §9: `rule.paused`, `rule.resumed`, `rule.pinned`, `rule.unpinned`. `contract.published` gains `breaking` and `findings`                                                                                                                                                                                                                                                                                        |
| `replay.*`               | operator             | the called apps                                                  | `replay.started`: [ADR-0024 §6](0024-replay-runs-selection-rule-versions-and-audit.md)                                                                                             | BORG-410                                                                                                                                                                                                                                                                                                                                                                                                                |
| `member.*`               | operator, member     | none                                                             | [ADR-0038 §7](0038-members-roles-settings-notifications-and-audit.md#7-the-audit-log); the new `member` actor                                                                      | BORG-427: `Members` and `Settings` ([ADR-0038 §7](0038-members-roles-settings-notifications-and-audit.md#7-the-audit-log))                                                                                                                                                                                                                                                                                              |
| `hub.*`                  | hub                  |                                                                  |                                                                                                                                                                                    | later, such as `hub.upgraded`                                                                                                                                                                                                                                                                                                                                                                                           |

- **ADR-0017's `rules.applied` and `rules.rolled_back` become `rule.applied` and `rule.rolled_back`**, so the first segment is always the kind. Nothing outside the hub has read them yet.
- **The reset is the hub's.** `--reset-operator-token` runs on the hub's machine with no credential, so there is no principal to name. The entry's `reason` says it was a reset.
- **Only changes that commit are recorded.** A refused request, an unknown pairing code or a no-op writes nothing. Failed attempts are security events of their own and can be added later as an `access.*` kind.
- **Secrets never reach an entry.** Entries name tokens and codes by id, and webhook URLs only by origin (§8).
- **`domain` builds every entry.** A constructor per action takes the principal, ids and values, encodes `detail` once with `encoding/json`, and returns an unsealed `AuditEntry`. `NewRulesAuditEntry` already works this way. The bytes it writes are the bytes that are hashed, stored and served, and they are never encoded again.

> [ADR-0035 §12](0035-team-hub-link-linked-apps-link-credential-and-dropped-links.md#12-audit): `actor` also accepts `link`, for `link.created` and a link revoking itself (`link.revoked`). A link publishing one of its apps' contracts is that app.

### 3. The hash chain

An entry's `hash` is the lowercase hex SHA-256 of these lines, joined by `\n` (0x0A), with no newline after `detail`:

```text
koopla-audit/1
<prev>
<seq>                 decimal
<id>
<at>                  RFC 3339 in UTC with milliseconds: 2026-12-07T10:12:03.114Z
<actor>
<token>               empty for the hub
<app>                 empty unless the actor is an app
<apps>                the app ids separated by one space; empty for none
<action>
<detail>              the stored JSON text, byte for byte
```

- **Unambiguous without escaping.** Every field before `detail` follows a pattern with no line feed (`domain.SealAuditEntry` checks them), and `detail` is last, so it needs no delimiter. `koopla-audit/1` versions the format: a later format would get its own line and start from the head it inherits.
- **The input is what the API and the export show.** Anyone with an export (§7) can recompute a row's hash with `printf` and `sha256sum`, without a JSON canonicaliser.
- **`domain.AuditHash(e)` never fails,** so `verify` can hash whatever is stored, however it was changed.
- **`domain.SealAuditEntry(head, e)`** sets `Seq` to `head.Seq + 1`, `Prev` to `head.Hash`, and `Hash`. The empty log's head is seq 0 with 64 zeros.

A worked example, which becomes the domain's golden test. Entry 2's `prev` is entry 1's whole hash, shortened here:

| `seq` | input (`\n` shown as `⏎`)                                                                                                                                                                                                                                                                                                                  | `hash`                                                             |
| ----- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------ |
| 1     | `koopla-audit/1⏎0000000000000000000000000000000000000000000000000000000000000000⏎1⏎aud_01KBX8G7Q0R5T2V4W6Y8Z0A1B2⏎2026-12-07T09:00:00.000Z⏎hub⏎⏎⏎⏎token.operator_created⏎{"token":"tok_5be27a10c9d3e865","reason":"first_start","sessionsRevoked":0}`                                                                                      | `b5a553db83fedec5d921606fef7ac106de64b8e113fb761a8c4cf90b4f7bfa7f` |
| 2     | `koopla-audit/1⏎b5a553db…bfa7f⏎2⏎aud_01KBXC3M8N9P0Q1R2S3T4V5W6X⏎2026-12-07T10:12:03.114Z⏎operator⏎tok_9c1e4be27a10c9d3⏎⏎crm invoicer notes shop⏎rule.applied⏎{"revision":8,"basedOn":7,"commit":"main@4f2a91c","added":["notify-on-refund"],"changed":["invoice-on-order","notes-to-crm"],"removed":["old-weekly-digest"],"unchanged":10}` | `2be9d3edca8a20877b38b1abdf5c586903f42ff24528f5cf68728ccc8bdfe23a` |

**What the chain proves, and what it doesn't.**

| Someone with write access to the database …                      | Shows                                                             |
| ---------------------------------------------------------------- | ----------------------------------------------------------------- |
| changes a field of an entry                                      | `entry_changed` at that entry                                     |
| changes an entry and its `hash`                                  | `link_broken` at the next entry                                   |
| deletes entries in the middle or at the start                    | `entries_missing`, with the missing numbers                       |
| deletes the newest entries, or rewrites every hash after an edit | nothing inside the hub. A head kept elsewhere shows it: see below |

- A plain chain can't stop someone who recomputes it, and a key wouldn't help: an HMAC key or a signing key would sit in the same database (ADR-0009 §8 already accepts that for the call key). **The proof against a rewrite is a copy held outside the hub:** the webhook receiver has every entry's `seq` and `hash` as it happened (§8), and every `verify` prints the head (§5). The artboard's promise, "gaps are detectable", holds inside the hub; the rest holds against those copies.
- **Accepted risk:** cutting the newest entries is invisible to `verify` on its own. `verify --expect <seq>:<hash>` would close it from any kept head, and is additive (Options).

### 4. Where audit writes sit

```mermaid
flowchart LR
  t["transport/httpapi<br/>(or cmd, for --reset-operator-token)"] --> uc["core use case<br/>Access · Registry · Rules · Audit"]
  uc -- "Store.Update: the change,<br/>then appendAudit" --> s[("store/sqlite<br/>audit_log")]
  uc -. "builds and seals entries" .-> d["domain<br/>constructors · SealAuditEntry · AuditHash"]
  uc -- "after commit: Feed.Publish(audit)" --> f["core.Feed"]
  f -- "Notify(audit)" --> as["core.AuditStream"]
  as -- "AuditEntriesAfter" --> s
  as -- "AuditSender.Send" --> w["transport/webhook"]
```

**The use case that makes a change writes its entry, in the same `Update`.** Inside its transaction it builds the entry with the action's `domain` constructor and calls one `core` helper:

```go
// appendAudit seals e onto the head of the log and appends it. Call it
// inside the Update that makes the change, after the change's own writes.
func appendAudit(ctx context.Context, tx WriteTx, e domain.AuditEntry) error {
	head, err := tx.AuditHead(ctx)
	if err != nil {
		return err
	}
	sealed, err := domain.SealAuditEntry(head, e)
	if err != nil {
		return err
	}
	return tx.AddAuditEntry(ctx, sealed)
}
```

- **An entry exists exactly when its change committed.** A failed or rolled-back `Update` takes the entry with it, and no change commits without one.
- **The order is safe.** Writes go through one connection with `BEGIN IMMEDIATE`, and `--reset-operator-token`'s second process takes the same lock, so no two transactions read the same head. `seq` is the primary key as well, so a bug that did would fail the transaction, not fork the chain.
- **`Update` may be retried,** so ids and times are drawn before it, as ADR-0017 does. Sealing depends only on the head the transaction reads, so a retry seals again correctly.
- **After the commit,** the use case publishes `audit` on the `Feed` along with its own topic. Nothing else changes for the writers.
- **`domain` owns the rules** (the entry, the hash, sealing, verifying, filtering), **`core` owns when** (inside which transaction), and **the store only keeps rows.** It never computes a hash, so the verifier can never share a bug with the writer through the store.

**The store port.**

| Method                                           | On        | Does                                                                                                   |
| ------------------------------------------------ | --------- | ------------------------------------------------------------------------------------------------------ |
| `AuditHead(ctx) (domain.AuditHead, error)`       | `ReadTx`  | the newest entry's `seq` and `hash`; seq 0 and 64 zeros when the log is empty                          |
| `AuditEntriesBefore(ctx, before int64, n int)`   | `ReadTx`  | up to `n` entries with `seq < before`, newest first. `before` 0 starts at the newest                   |
| `AuditEntriesAfter(ctx, after int64, n int)`     | `ReadTx`  | up to `n` entries with `seq > after`, oldest first                                                     |
| `AuditCounts(ctx, since time.Time)`              | `ReadTx`  | the number of entries per actor with `at ≥ since`                                                      |
| `AuditWebhook(ctx) (domain.AuditWebhook, error)` | `ReadTx`  | the webhook's settings and progress; the zero value when never set                                     |
| `AddAuditEntry(ctx, e)`                          | `WriteTx` | as before, now with `seq`, `apps`, `prev` and `hash`                                                   |
| `PutAuditWebhook(ctx, w)`                        | `WriteTx` | replaces the webhook's row                                                                             |
| `MarkAuditSent`, `MarkAuditFailed`               | `WriteTx` | move the webhook's progress, only from the URL and `sent_seq` the sender read; `false` when they moved |

There is still no way to change or delete an entry through the port, and ADR-0017's store test that pins this stays.

**Migration `0011_audit_chain.sql`:**

```sql
-- The audit log's hash chain and its webhook (ADR-0019). Entries written
-- before this migration are dropped: they have no hash, SQL can't compute
-- one, and no hub has users yet (ADR-0019 §4).
DROP TABLE audit_log;

CREATE TABLE audit_log (
  seq    INTEGER PRIMARY KEY,                -- the chain's order: 1, 2, 3, … (§3)
  id     TEXT    NOT NULL UNIQUE,            -- aud_<ULID>
  at     INTEGER NOT NULL,                   -- Unix ms
  actor  TEXT    NOT NULL CHECK (actor IN ('operator', 'app', 'hub')),
  token  TEXT,                               -- the token id it acted with; NULL for the hub
  app    TEXT,                               -- the acting app
  apps   TEXT    NOT NULL,                   -- the apps it involves, sorted, separated by spaces
  action TEXT    NOT NULL,                   -- <kind>.<verb>
  detail TEXT    NOT NULL,                   -- a JSON object, as hashed
  prev   TEXT    NOT NULL,                   -- the hash of entry seq − 1
  hash   TEXT    NOT NULL,                   -- lowercase hex SHA-256
  CHECK ((actor = 'hub') = (token IS NULL)),
  CHECK ((actor = 'app') = (app IS NOT NULL))
) STRICT;
CREATE INDEX audit_log_by_at ON audit_log (at);

CREATE TABLE audit_webhook (
  id            INTEGER PRIMARY KEY CHECK (id = 1), -- one row at most
  url           TEXT,
  enabled       INTEGER NOT NULL CHECK (enabled IN (0, 1)),
  sent_seq      INTEGER NOT NULL,                    -- the newest entry the receiver took
  last_sent_at  INTEGER,                             -- Unix ms
  failing_since INTEGER,                             -- Unix ms of the first failure of entry sent_seq + 1
  last_error    TEXT,                                -- unreachable, timeout, http_status, url_not_allowed
  last_status   INTEGER,                             -- the HTTP status, for http_status
  CHECK (enabled = 0 OR url IS NOT NULL)
) STRICT;
```

- **Dropping the old rows** costs entries on development hubs only. Keeping them would need hashes that SQL can't compute, so either a Go step in the migration runner or a "not yet sealed" state that `verify` would carry forever. ADR-0017 accepted the same for the revisions before it.
- `rule_runs` from migration `0010` is untouched.

### 5. Verifying: `GET /api/v1/audit/verify` and `koopla audit verify`

**The hub verifies, the CLI reports.** `core.Audit.Verify(ctx, who)` (operator only) reads the whole log in one `View`, oldest first, in pages of 1,000, and feeds each entry to a `domain.ChainVerifier`. It is pure and keeps only the previous entry's `seq` and `hash`, so memory doesn't grow with the log.

For each entry, in this order:

| Check                                                                   | Problem           | Names                                                      |
| ----------------------------------------------------------------------- | ----------------- | ---------------------------------------------------------- |
| `seq` is one more than the previous entry's, or 1 for the first         | `entries_missing` | the entry after the gap, and the missing range `from`–`to` |
| `prev` equals the previous entry's stored `hash` (64 zeros for entry 1) | `link_broken`     | this entry. The previous one was rewritten with its hash   |
| `AuditHash` of the entry equals its stored `hash`                       | `entry_changed`   | this entry                                                 |

- **One change gives one break.** After any problem the verifier carries on from the entry's stored `hash`, and the next entry's `prev` also passes when it matches the changed entry's recomputed hash. Editing any one column of entry 42, `hash` included, reports `entry_changed` at 42 and nothing at 43. A gap isn't reported again as `link_broken`.
- **Every break is listed,** up to 100, and `more` counts the rest.
- **It takes well under a second** for a log of 100,000 entries: each entry is one SHA-256 of about 500 bytes.

The answer, `AuditVerification`:

```json
{
  "intact": false,
  "entries": 1204,
  "head": {
    "seq": 1204,
    "id": "aud_01KBY…",
    "at": "2026-12-07T11:21:40.002Z",
    "hash": "5e8848…"
  },
  "breaks": [
    {
      "problem": "entry_changed",
      "seq": 42,
      "id": "aud_01KBXC3M8N9P0Q1R2S3T4V5W6X",
      "at": "2026-12-07T10:12:03.114Z",
      "action": "rule.applied"
    },
    {
      "problem": "entries_missing",
      "seq": 97,
      "id": "aud_01KBXF…",
      "at": "2026-12-07T10:58:11.530Z",
      "action": "token.revoked",
      "missing": { "from": 95, "to": 96 }
    }
  ],
  "more": 0
}
```

`head` is `null` and `entries` 0 for an empty log, which is intact.

**`koopla audit verify`.**

```text
cli/src/
├── operator.ts          moved from commands/rules/operator.ts: the hub and the operator token (ADR-0017 §2)
├── hub/                 + auditVerify()
└── commands/audit/
    ├── verify.ts        defineCommand ["audit", "verify"]
    ├── copy.ts          what it says (the Designer's spec)
    └── errors.ts
```

- **The hub and the token** are found as ADR-0017 §2 finds them: `--hub`, `KOOPLA_HUB`, `.env.local`, then `http://localhost:7400`, and `KOOPLA_OPERATOR_TOKEN`. Its timeout is 60 s.
- **Intact:** one success line with the number of entries and the head's `seq` and first 12 hex characters of its `hash`, so the head can be noted elsewhere. Exit 0.
- **Broken:** `E-AUDIT-CHAIN-BROKEN`, exit 1. It lists every break with the entry's number, id, time and action, and says what happened in words: "changed after it was written", "the entry before it was rewritten", "entries 95–96 are missing". Then "and N more" when `more` isn't 0.
- **`--json`** gives the same `Result` either way: `{ hub, intact, entries, head, breaks, more }` in snake_case. A broken chain ends through `failed()` with the `CliError` beside it, as ADR-0006 §6 describes.
- Reused: `E-OPERATOR-TOKEN-MISSING`, `E-OPERATOR-TOKEN-INVALID`, `E-HUB-UNREACHABLE` (exit 3), `E-NOT-A-HUB`, `E-HUB-ERROR` and `W-PLAIN-HTTP`.

### 6. Reading the log: `GET /api/v1/audit` and `GET /api/v1/audit/stats`

**The list** answers an `AuditPage`, `{ "entries": [AuditEntry], "next": 1150 }`, newest first.

| Parameter | Value                                            | An entry matches when                                                                                                  |
| --------- | ------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------- |
| `actor`   | `operator`, `app` and `hub`, separated by commas | its actor is one of them                                                                                               |
| `kind`    | kinds, separated by commas                       | its action's kind is one of them                                                                                       |
| `app`     | an app id                                        | the app is in its `apps`: it acted, or the change involved it, as the Events feed's `app` means                        |
| `q`       | text, 1 to 100 characters                        | `q` in lower case is part of its action, one of its `apps`, or its `detail` text; or `q` is exactly its id or token id |
| `before`  | a `seq`                                          | only older entries                                                                                                     |
| `limit`   | 1 to 200, 50 by default                          |                                                                                                                        |

- **`domain.AuditFilter.Matches(AuditEntry)` is the one filter.** `core` reads candidates from `AuditEntriesBefore` in pages of 500 and stops at `limit` matches or 5,000 candidates, as ADR-0015 §3 does. A page can be short and still have a `next`. The log is small, written a few times a day and not 50 times a second, so it needs no index per filter.
- **`q` is not a full-text search.** The sentences on the page are the dashboard's, made from `action` and `detail`, so the hub can't search them. It finds rule ids, versions, commits, scopes and ids, which is what people paste.
- **Bad parameters** are `400 query_invalid`, checked against `AuditQuery` in the schema.
- **`AuditEntry`** is §2's fields in camelCase, plus `kind`. `detail` is the stored object. If a stored `detail` is no longer valid JSON, the list sends `null` rather than failing, and `verify` reports the entry.

**The stats,** `GET /api/v1/audit/stats?since=<RFC 3339>`, answer `{ "since": "…", "total": 41, "byActor": { "operator": 23, "app": 11, "hub": 7 } }` for the "This week" card. The client sends the start of its own week: only it knows the person's time zone and first day of the week.

### 7. The CSV export: `GET /api/v1/audit/export`

It takes the list's `actor`, `kind`, `app` and `q`, and answers every matching entry, **oldest first**, up to the head when the request began.

```http
HTTP/1.1 200 OK
Content-Type: text/csv; charset=utf-8; header=present
Content-Disposition: attachment; filename="audit-2026-12-06.csv"
Cache-Control: no-store

seq,id,at,actor,token,app,apps,action,kind,detail,prev,hash
1,aud_01KBX8G7Q0R5T2V4W6Y8Z0A1B2,2026-12-07T09:00:00.000Z,hub,,,,token.operator_created,token,"{""token"":""tok_5be27a10c9d3e865"",""reason"":""first_start"",""sessionsRevoked"":0}",0000…0000,b5a553db…bfa7f
```

- **RFC 4180:** UTF-8 without a BOM, CRLF line ends, a header row, and fields quoted only when they need it. The file is named after the date in UTC, and the hashes above are shortened.
- **Each cell holds exactly what §3 hashes,** so every row's `hash` can be recomputed from its own cells, and an export with no filter is a complete copy of the chain that anyone can verify. `kind` is the only derived column.
- **No cell can start a spreadsheet formula.** Every column begins with a digit, a lower-case letter, `{` or nothing, so no cell starts with `=`, `+`, `-`, `@`, a tab or a CR. A test pins that, because escaping a cell would change what is hashed.
- **Streamed.** `core.Audit.Export(ctx, who, filter, each func(domain.AuditEntry) error)` reads pages of 1,000 after a head it reads once. Entries never change, so separate `View`s give a consistent prefix without holding one transaction open while the client downloads.
- The dashboard downloads it with a plain link, which the session cookie authenticates. No JavaScript holds the file.

### 8. The webhook stream

**Settings.** `GET /api/v1/audit/webhook` and `PUT /api/v1/audit/webhook` (operator), with `{ "url": "https://logs.acme.io/koopla", "enabled": true }`. Both answer an `AuditWebhook`:

```json
{
  "url": "https://logs.acme.io/koopla",
  "enabled": true,
  "state": "failing",
  "sentSeq": 1201,
  "behind": 3,
  "lastSentAt": "2026-12-07T11:02:13.880Z",
  "failingSince": "2026-12-07T11:04:40.120Z",
  "lastError": { "code": "http_status", "httpStatus": 503 }
}
```

- `state` is `off`, `live` or `failing`. `behind` is the head's `seq` minus `sentSeq`.
- **`url`** is an absolute `http` or `https` URL of at most 2,048 characters, required when `enabled`. The schema checks it. Whether the hub may dial it is decided when it sends, by the same rules as calls (below), and a refusal shows as `lastError.code` `url_not_allowed`.
- **A `PUT` that changes something** writes `settings.changed` in the same `Update`. Its `before` and `after` hold `enabled` and the URL's origin only, such as `https://logs.acme.io/…`. A path, query or user info often carries a secret (Slack and many log services put the key in the path), and an entry is kept forever and sent to the receiver.
- **Enabling, or changing the URL while enabled,** sets `sent_seq` to the head before that `settings.changed`, so the first message the receiver gets is the entry that turned it on, with a `prev` that anchors it. Entries from before are in the export.
- **Disabling** stops sending. Enabling again starts from then, and the receiver sees the jump in `seq`.

**The message.** One entry per request, signed as the hub signs calls (ADR-0009 §8):

```http
POST /koopla HTTP/1.1
Host: logs.acme.io
Content-Type: application/json
User-Agent: koopla-hub/0.1.0
webhook-id: aud_01KBXC3M8N9P0Q1R2S3T4V5W6X
webhook-timestamp: 1796638323
webhook-signature: v2a,Zk9…==

{"type":"audit.entry","timestamp":"2026-12-07T10:12:03.114Z","data":{"seq":2,"id":"aud_01KBXC3M8N9P0Q1R2S3T4V5W6X",…}}
```

- **The body** is Standard Webhooks' payload shape, with an `AuditEntry` as `data`: `AuditWebhookMessage` in the schema.
- **The signature** is `callsig.Sign` with the call key and the endpoint id `koopla:audit`. App ids can't contain `:`, so a signed audit message can never pass as a call to an app. The receiver verifies with the key from `GET /api/v1/call-keys`.

**Delivery.**

- **In order, one at a time, at least once.** `core.AuditStream` sends entry `sent_seq + 1`, waits for its answer, and moves `sent_seq` with `MarkAuditSent` before it sends the next. A crash between the receiver's `2xx` and that write sends the entry again, so receivers deduplicate by `webhook-id`.
- **Success** is any `2xx` within 10 s. Redirects aren't followed, and the response body is read up to 64 KiB and dropped.
- **Failure** (`unreachable`, `timeout`, `http_status`, `url_not_allowed`) is recorded with `MarkAuditFailed`, and the same entry is retried after `domain.Backoff(n)`: 30 s doubling to 1 h, with no limit, while the webhook is enabled. Nothing after it is sent first. Entries are kept (§9), so a receiver that is down for a week gets the week when it comes back.
- **A change of settings while sending** makes the sender's `MarkAuditSent` or `MarkAuditFailed` report `false`. The sender then reads the settings again and drops what it was doing.
- **Waking.** `Feed.Notify(topic) <-chan struct{}` is a one-slot signal for in-process workers that fires whenever `topic` is published. It doesn't count in `Feed.Watched`, so `Activity` doesn't start reading for it. The stream also wakes every 30 s, which covers entries written by `--reset-operator-token`'s process and retries that fall due.
- `cmd` starts `AuditStream.Run(ctx)` next to the dispatcher and stops it on shutdown. A request in flight is cancelled and its entry is sent again on the next start.

**The port and the adapters.**

```go
// AuditSender posts one entry to the audit webhook. transport/webhook
// implements it. It fails with a *domain.WebhookError, or with an error
// wrapping domain.ErrURLNotAllowed; core sets the deadline, so an error
// once ctx has ended is a timeout.
type AuditSender interface {
	Send(ctx context.Context, url string, e domain.AuditEntry) error
}
```

- **`transport/egress`** holds what `jsonrpc` uses today to dial: the `http.Client` that checks each resolved address as it dials, refuses link-local, multicast and unspecified addresses, allows `http://` only to loopback unless `--allow-http-apps` is set, sets no proxy and follows no redirects. `jsonrpc` and `webhook` both use it, so the two can't drift. It implements no port and imports only `domain`. The flag's help says it covers webhooks too.
- **`transport/webhook`** builds the body, signs it, posts it and maps the answer to the port's errors. It encodes `AuditEntry` itself rather than import `httpapi`'s body, as adapters never import each other, and its tests check every body against `AuditWebhookMessage`.
- ADR-0001 §2's layout and import table gain both packages, and depguard gets a rule for each: `egress` imports no other transport, and `webhook` imports neither `jsonrpc` nor `httpapi`.

### 9. Retention: entries are kept

The log is never pruned in v0.1.

- **It is small.** Entries record changes, not traffic: a busy hub writes tens a day at under 1 KB each, a few MB a year.
- **Deleting would break the promise.** "Entries can't be edited or deleted" would need an exception, the port a delete, and the chain an anchor for its new start. A stalled webhook would also lose what it hadn't sent.
- **The artboard's "kept for 90 days" is a canvas deviation.** The footer reads "Older entries load as you scroll", and `design/README.md`'s "Known issues in the canvas" gets the line in the same PR.
- **Retention can come later without breaking anything:** a stored anchor (the `seq` and `hash` of the last entry pruned) from which `verify` starts, written in the same transaction as the delete.

### 10. The API and `spec/`

| Method and path             | Who      | Answers                                            |
| --------------------------- | -------- | -------------------------------------------------- |
| `GET /api/v1/audit`         | operator | `AuditPage` (§6)                                   |
| `GET /api/v1/audit/stats`   | operator | `AuditStats` (§6)                                  |
| `GET /api/v1/audit/export`  | operator | `text/csv` (§7)                                    |
| `GET /api/v1/audit/verify`  | operator | `AuditVerification` (§5)                           |
| `GET /api/v1/audit/webhook` | operator | `AuditWebhook` (§8)                                |
| `PUT /api/v1/audit/webhook` | operator | `AuditWebhook`, from an `AuditWebhookRequest` (§8) |

- **One topic, `audit`,** published after every commit that appends an entry or changes the webhook's settings. The dashboard's audit queries all start with `"audit"`, so one invalidation refreshes the list, the stats and the webhook card. `MarkAuditSent` and `MarkAuditFailed` publish it too, at most once a second, so the card's status stays live.
- **A webhook request the schema refuses,** such as one that enables the webhook without a URL, is `422 webhook_invalid` with its `problems`, as `rules_invalid` is for rule sets.
- **Every body is a definition in `hub-api.schema.json`,** the README's §8 lists the endpoints and the CSV columns, and §8 gains §3's hash format and §8's message, so a receiver can verify without reading the hub's code. The TypeScript types are regenerated, and the `httpapi` golden tests check each body and the CSV. All of it is additive.

### 11. The dashboard

The Audit page replaces its placeholder. The Designer's spec (`design/specs/dashboard-audit.md`) covers its states (empty, loading, error, long or odd data, a failing webhook), keyboard use, WCAG 2.1 AA, and `koopla audit verify`'s copy. What it builds on:

- **Queries:** `["audit", "list", filters]` as an infinite query over `next`, `["audit", "stats", since]` and `["audit", "webhook"]`. The `audit` topic invalidates all three.
- **The chips** set `actor`: Everyone none, People `operator`, Apps `app`, Hub `hub`. Search sets `q`. The `app` and `kind` filters are in the API, and the spec decides how the page offers them, for example by clicking a tag.
- **Sentences and Details** are worded in `pages/audit/describe.ts`, one entry per action, from `action` and `detail`. An action it doesn't know gets a plain sentence from its name.
- **Who:** an app shows its id (spec 0.1's manifest has no name), the hub shows "Hub", and the operator shows "Operator" until members exist, as ADR-0017's "as Alex N." does.
- **Export CSV** is a link to `/api/v1/audit/export` with the page's filters, and **the webhook toggle and Endpoint** `PUT` the settings.

### 12. Tests

Tests come first.

| Test          | Covers                                                                                                                                                                                                                                                                                                                                                                                         |
| ------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| hub `domain`  | §3's two hashes. `SealAuditEntry` from an empty and a non-empty head, and refusing a field with a line feed. `ChainVerifier`: intact; one field changed in each column (the done-when case); an entry and its hash rewritten; a gap in the middle and at the start; one break per change; 100 breaks and `more`. Each constructor's `apps` and `detail`. `AuditFilter`                         |
| hub `core`    | Each writer appends exactly one entry in its `Update`, and `Pair` two; none on a refusal, a no-op, a repeat revoke or a failed transaction. `seq` has no gaps under concurrent writers (`-race`). `Verify`, `List` with its candidate limit, `Export`. `AuditStream` with a fake clock and sender: order, at least once, backoff, a settings change mid-send, starting from the enabling entry |
| hub `store`   | The round trip of every column, both reads' order and bounds, `AuditCounts`, the webhook row's conditional moves, migration `0011` on a database with `0010`'s rows. Still no way to change or delete an entry                                                                                                                                                                                 |
| hub `httpapi` | Goldens for every endpoint and the CSV, each body checked against the schema, `query_invalid`, the CSV's first characters. **The done-when test:** entries written through the API, one `detail` changed with SQL on the SQLite file, then `GET /api/v1/audit/verify` names that entry as `entry_changed`                                                                                      |
| hub `webhook` | A body verifies with `callsig.Verify` and `koopla:audit`, and fails for an app's endpoint id. Each error maps to its code. No redirects. `egress`'s address rules, moved with their tests                                                                                                                                                                                                      |
| `cli`         | `pretty`, `no-color` and `json` snapshots for an intact log, an empty one, each problem, `more`, and the reused errors                                                                                                                                                                                                                                                                         |
| `dashboard`   | The page's states from the Designer's spec, the chips and search as query parameters, the export link, the webhook card's states                                                                                                                                                                                                                                                               |
| `e2e`         | After the quickstart, `koopla audit verify` exits 0 and the log holds the pairings and the rule apply                                                                                                                                                                                                                                                                                          |

### 13. Delivery

One PR on this branch, in reviewable commits: this ADR; the Designer's spec; `spec/`; `domain`, the store and `core`; `httpapi`; `egress` and `webhook`; the CLI; the dashboard with screenshots beside the artboard; then the docs that follow (`hub/AGENTS.md`, `cli/AGENTS.md`, `dashboard/AGENTS.md`, ADR-0001 §2 and `design/README.md`'s known issue). This commit already adds the pointer in ADR-0017 §7.

## Options considered

**Where audit writes sit**

- **Use cases emit domain events, and an audit subscriber writes them.** It decouples writers from the log, but the entry would land in another transaction, or need an outbox, and could exist for a change that rolled back or be missing for one that committed. Rejected for the write inside the change's `Update`.
- **The store seals entries in `AddAuditEntry`.** The hash would then be a storage detail, and the verifier in `domain` would have a twin in the adapter. Rejected.
- **A decorator around the store that audits every write.** It sees rows, not intentions, so it can't say "deployed 2 rule changes". Rejected.

**The chain**

- **Hash JSON with RFC 8785 (JCS).** Every verifier would need a canonicaliser, and getting number formatting identical in Go and JavaScript is its own project. Rejected for the line format over stored text.
- **HMAC or a signature per entry.** The key would sit in the same database as the entries. Rejected (§3).
- **A Merkle tree with signed heads,** as Certificate Transparency does. It proves more, such as inclusion without the whole log, but nothing needs that from a self-hosted hub's change log. Rejected.
- **`verify --expect <seq>:<hash>`,** which checks the chain against a head kept elsewhere and so catches a cut or a rewrite. Cheap on top of §5. Deferred until someone keeps heads; it is additive.

**Verifying**

- **The CLI downloads the log and verifies it itself.** It wouldn't trust the hub's verifier, but a hub that lies can also serve a recomputed chain, so this adds a second implementation in TypeScript, kept equal by fixtures, and proves nothing more. Anyone who doesn't trust the hub can verify an export (§7). Rejected for one verifier in `domain`.

**Reading and keeping**

- **An index per filter, or an `audit_apps` table.** Worth it at the Events feed's rate, not at a few entries a day. Rejected for ADR-0015's candidate limit over one read.
- **Prune after 90 days, as the artboard says.** Rejected for v0.1 (§9).
- **Keep the old entries and seal them on the hub's first start.** A one-off state that `verify` would carry forever. Rejected for dropping them (§4).

**The webhook**

- **Batch entries per request.** Fewer requests, but Standard Webhooks sends one message per request and receivers deduplicate by message id. The rate doesn't need batches. Rejected.
- **Give up after N attempts, as deliveries do.** An audit stream that skips entries defeats its purpose, and the entries are kept, so waiting costs nothing. Rejected.
- **Send entries from the past when the webhook is first enabled.** A new receiver would get the whole history at once, and the export already gives it. Rejected.
- **A separate signing key for webhooks.** Endpoint ids already separate the messages, and receivers would need a second way to get a key. Rejected for the call key with `koopla:audit`.
- **Poll the head instead of `Feed.Notify`.** Simpler, but up to one poll interval late, and the artboard says "as it happens". Kept only as the 30 s fallback.

## Consequences

- **Every use case that changes something writes its entry,** and a new one that doesn't is a review finding. BORG-408 and BORG-410 add their actions with §2's pattern and §4's helper.
- **ADR-0017's actions are renamed** and its entries before migration `0011` are dropped. ADR-0017 §7 points here.
- **The hub gains two transport packages** (`egress`, `webhook`) and a background worker (`AuditStream`). ADR-0001 §2 and depguard are updated in the same PR.
- **`spec/`** gains the audit definitions, the `audit` topic, and §3 and §8 in the README. All additive.
- **The CLI gains `koopla audit`,** and `operator.ts` moves out of `commands/rules` to serve both.
- **Canvas deviations,** added to "Known issues in the canvas": "kept for 90 days" (§9); people's names, which show as "Operator" until members exist.
- **Accepted risks:**
  - Cutting the newest entries, or rewriting the whole chain, is visible only against a head kept elsewhere: the webhook receiver's, or a noted `verify` output (§3).
  - A webhook URL is stored as it is in the database, secret path included, like the call key.
  - Entries from before migration `0011` are gone.

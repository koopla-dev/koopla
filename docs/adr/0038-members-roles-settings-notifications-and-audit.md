# ADR-0038: Members and roles: invites, member tokens, one role check in `core`, hub settings, notifications and the audit entries

- **Status:** Accepted
- **Date:** 2026-12-13
- **Issue:** BORG-427

## Context

v0.1 is single-user. One operator token, or a dashboard session it created, can do everything ([ADR-0007 §1](0007-hub-authentication-pairing-tokens-and-scopes.md#1-principals-and-credentials)). BORG-427 makes a hub usable by a team:

- **Settings:** hub name, tokens and retention
- **Members:** invite by email, with the roles owner, editor and viewer. SSO comes later and is out of scope.
- **Notifications:** per channel (email, Slack, webhook) and per kind (breaking change, auto-pause, failures over a threshold)
- **Every change goes to the audit log**

It is done when the pages match the Settings, SettingsMembers and SettingsNotifications artboards (`design/artboards/dashboard/settings*.png`, `design/source/Settings*.dc.html`), and **when a viewer cannot change rules, in the dashboard or through the API.**

What the artboards show:

- **General:** Hub name, Public URL, "Keep events for" (7, 30 or 90 days), "Default retries", the "Pause rules automatically when a contract breaks" toggle, and Save changes with "✓ Saved".
- **Pairing and tokens:** already built (BORG-438, BORG-482, BORG-486, BORG-507).
- **Members:** an email field with "Invite as viewer", then rows with initials, name, email and a role badge (`Owner` in the accent colour, `Editor`, `Viewer · invited`).
- **Notifications:** "Sent by email to owners and editors, and to your webhook if one is set." Five toggles: a contract breaks, a rule keeps failing (more than 5 failed calls in 10 minutes), an app goes offline (no contact for 5 minutes), a weekly summary, and hub updates.
- **The sidebar footer** names the person and their role: "Alex N. · Owner".

**What is already fixed elsewhere:**

- **[ADR-0007](0007-hub-authentication-pairing-tokens-and-scopes.md):** `httpapi` authenticates and `core` authorises. Every use case takes `who domain.Principal` and checks it before it does anything else. Secrets are hashed at rest, each kind has its own prefix, every request authenticates against the store, and long-lived connections re-authenticate every 5 s. Passwords were rejected for v0.1, because they bring a password policy and a reset flow.
- **[ADR-0019](0019-audit-log-hash-chain-verify-export-and-webhook.md):** each use case writes its audit entry inside its own `Update`, through `appendAudit`. The hash covers `actor`, `token`, `app`, `apps`, `action` and `detail`. Webhook URLs reach an entry only as an origin. `member.*` was named and left to this issue.
- **[ADR-0022](0022-auto-pause-paused-queue-and-pinning.md):** the publish step pauses exactly the rules a breaking version breaks. Auto-pause is always on, and "Turning auto-pause off can come with Settings".
- **[ADR-0030 §3](0030-mcp-server-credentials-bearer-tokens-sealed-storage-and-revocation.md#3-sealing-the-hubs-sealing-key):** the sealing key, for secrets the hub has to present to someone else.
- **[ADR-0034 §3](0034-mcp-oauth-discovery-registration-callback-and-refresh.md):** `--public-url`, the address browsers reach the hub at.
- **[ADR-0036 §9](0036-koopla-dev-dev-hub-live-model-terminal-renderer-and-rules-on-save.md#9-o-a-one-time-sign-in-link):** a one-time secret may travel in a URL's fragment, which the dashboard removes before it uses the secret.
- **[ADR-0035](https://github.com/koopla-dev/koopla/pull/89) (open):** adds a `link` principal and a `link` audit actor. It rebuilds `tokens` and `audit_log` for them, as this ADR does for members (§9).

This ADR decides:

- who a member is and how a member signs in
- what each role may do, and the one place that checks it
- how the hub name and retention become settings
- the notification kinds and channels, and how notifications are delivered
- the audit entries, and the test that keeps "every change is audited" true

## Decision

### 1. What changes, by package

| Package                          | Gains                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `spec`                           | In `hub-api.schema.json`: `Member`, `MemberList`, `InviteRequest`, `InviteCreated`, `InviteAcceptRequest`, `InviteAccepted`, `RoleRequest`, `Settings`, `SettingsRequest`, `Notifications`, `NotificationChannelRequest`, `NotificationMessage` and `Hub.you`. `AuditActor` gains `member` and `AuditEntry` gains `member`. `Problem` gains `role`. New problem codes (§10), the `members`, `settings` and `notifications` topics, and README §8 |
| `hub/internal/domain`            | `Role`, `MemberID`, `Member`, `InviteID`, `Invite`; `PrincipalMember` and `Principal.RequireRole`; `HubSettings` and `Retention`; `NotificationKind`, `Channel`, `Notification` and `FailingWindow`; the audit constructors (§7); the errors (§10). `RequireOperator` is deleted                                                                                                                                                                 |
| `hub/internal/core`              | `Members` (§2, §3), `Settings` (§5) and `Notifications`, with its worker (§6). `Access.Authenticate` and `SignIn` learn member tokens. Every `RequireOperator` site becomes `RequireRole` (§4)                                                                                                                                                                                                                                                   |
| `hub/internal/store/sqlite`      | one migration (§9), with the reads and writes behind it                                                                                                                                                                                                                                                                                                                                                                                          |
| `hub/internal/transport/httpapi` | the routes in §8, the route table (§4), `Hub.you`                                                                                                                                                                                                                                                                                                                                                                                                |
| `hub/internal/transport/smtp`    | new: `core.Mailer` and the email `NotificationSender` (§6)                                                                                                                                                                                                                                                                                                                                                                                       |
| `hub/internal/transport/slack`   | new: the Slack `NotificationSender` (§6)                                                                                                                                                                                                                                                                                                                                                                                                         |
| `hub/internal/transport/webhook` | gains the signed webhook `NotificationSender` (§6)                                                                                                                                                                                                                                                                                                                                                                                               |
| `hub/cmd/koopla-hub`             | reads `KOOPLA_SMTP_URL` and `KOOPLA_SMTP_FROM`, wires the senders, and starts the notifications worker                                                                                                                                                                                                                                                                                                                                           |
| `dashboard`                      | Settings › General, Members and Notifications; the public invite page; controls that follow the role (§11)                                                                                                                                                                                                                                                                                                                                       |
| `e2e`                            | invite, accept, then a viewer and an editor applying rules (§12)                                                                                                                                                                                                                                                                                                                                                                                 |

The CLI changes in one line. It sends whatever token `KOOPLA_OPERATOR_TOKEN` holds, but it checked that the token starts with `kpl_op_` before it sent anything, so it now accepts `kpl_mem_` too. A member token then works there (§2).

### 2. People: the operator and members

**A member is a person with an email, a display name and one role.** Members are kept forever. Removing a member sets `removed_at`, so audit entries can still name them.

| Field                   | Holds                                                                                                              |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------ |
| `id`                    | `mem_` + 16 hex characters                                                                                         |
| `email`                 | lower-cased, 3 to 254 characters, exactly one `@`. Unique among members who haven't been removed                   |
| `name`                  | 1 to 80 characters with no control characters. Set when the invite is accepted; defaults to the email's local part |
| `role`                  | `owner`, `editor` or `viewer`                                                                                      |
| `joinedAt`, `removedAt` | times; `removedAt` is `null` while the person is a member                                                          |

**A member signs in with a member token: `kpl_mem_` + 64 hex characters.** It is one of ADR-0007's opaque tokens. It is hashed at rest, its prefix and first 4 hex characters are kept for display, and it lasts until it is revoked.

- **In the dashboard,** `POST /api/v1/session` accepts a member token as well as the operator token. The sign-in screen's paste box takes either one.
- **In the CLI and with `curl`,** a member token works as a bearer token wherever the operator token does, within the member's role. `koopla rules apply` with an editor's token applies rules. With a viewer's token it fails with `403 forbidden`.
- **The member sees the token once,** when they accept their invite (§3). Someone who loses it gets a new sign-in link from an owner (§3).

**Sessions remember who signed in.** A session row gains `parent`, the id of the token that created it: the operator token or a member token. `Authenticate` follows `parent` on every request, so these take effect on the next request without touching sessions:

- revoking the parent token
- removing the member
- changing the member's role

**The principal.** `domain.Principal` gains `PrincipalMember`, `Member MemberID` and `Role Role`.

- For a member, `Token` is the member token's id, also when the request came through a session. Everything that keeps a token id therefore names a credential that is never deleted and leads to one person: audit entries, a rule revision's `appliedBy` ([ADR-0010](0010-events-and-rules.md)) and replays. Sessions are deleted when they expire, so a session id would lose the person.
- The operator's principal is unchanged.

**The operator stays.** The operator token is the hub's bootstrap and break-glass credential. It acts as an owner, and the audit log still records it as `operator`.

- On a new hub, the operator invites the first owner, usually themselves (§3). From then on, people use their own tokens and the operator token stays in a drawer.
- Removing the operator token would leave a hub whose last owner left with no way back in. `--reset-operator-token` stays the way to recover from that.

**A single-user hub (`--home`, [ADR-0032](0032-local-daemon-single-user-hub-autostart-and-discovery.md)) has no members.** It serves loopback only, so an invite link could never reach anyone. `Members.Invite` refuses with `409 single_user_hub`, `GET /api/v1/settings` reports `singleUser: true`, and the dashboard hides the Members tab.

### 3. Invites, accepting and sign-in resets

```mermaid
sequenceDiagram
  participant O as Owner (dashboard)
  participant H as Hub
  participant M as Invitee (browser)
  O->>H: POST /api/v1/invites { email, role }
  H-->>O: 201 { invite, link, emailed }
  H--)M: email with the link (when SMTP is set up)
  M->>H: GET /invite#35;kpl_inv_… (dashboard page; the fragment never reaches the hub)
  M->>H: POST /api/v1/invites/accept, Bearer kpl_inv_…, { name }
  Note over H: one Update: spend the invite, add the member and their token, add a session, member.joined
  H-->>M: 201 { secret: kpl_mem_…, member } + Set-Cookie
```

**Inviting:** `POST /api/v1/invites` (owner) with `{ "email": "mira@acme.io", "role": "viewer" }`. `role` defaults to `viewer`, which is the artboard's button.

- **The invite** has id `inv_` + 16 hex characters and secret `kpl_inv_` + 64 hex characters, stored as its hash. It works once, within 7 days.
- **The answer** is `201` with `{ invite, link, emailed }`. `link` is `<public URL>/invite#kpl_inv_…`, using [ADR-0034 §3](0034-mcp-oauth-discovery-registration-callback-and-refresh.md)'s `--public-url`. This response is the only place the link appears, so the owner can copy it whether or not email works.
- **The email.** After the commit, when SMTP is configured (§6), the hub sends the link to the invitee in the request itself. `emailed` is `true` once the SMTP server accepts the message. Otherwise it is `false`, with `emailError`: `not_configured`, `refused` or `unreachable`. An invite email is never queued or retried, because a queue would have to store the secret. The owner copies the link instead.
- **The same email address again:**
  - a pending invite for it is revoked and replaced, so only the newest link works
  - an address that belongs to a current member fails with `409 member_exists`
  - a removed member can be invited again and becomes a new member, with a new id

**Accepting: `POST /api/v1/invites/accept`.** It is a public route: the invite secret in `Authorization: Bearer` is the credential, as with sign-in links. The body is `{ "name": "Mira K." }`, and `name` may be left out. In one `Update`, the hub:

- checks the invite: unknown gives `400 invite_invalid`; expired, used or revoked give `410 invite_expired`, `invite_used` or `invite_revoked`
- adds the member, or, for a sign-in reset, finds the existing one
- creates the member token
- creates a session whose `parent` is that token
- marks the invite as used
- appends `member.joined`, or `member.signed_in_again` for a reset

The answer is `201` with `{ "secret": "kpl_mem_…", "member": Member }` and the session cookie, so the person is signed in and is shown their token once.

- `Authenticate` never knows the `kpl_inv_` prefix, so an invite can't be used as a token anywhere else.
- Invite secrets carry 256 random bits, so accepting needs no attempt limit (ADR-0007 §4).
- `/invite` is a dashboard route that needs no session, like `/oauth/result`. It reads the fragment, removes it from the address bar with `history.replaceState`, and posts the secret.

**Revoking an invite:** `DELETE /api/v1/invites/{id}` (owner). `204`, and `204` again for an invite that's already used, expired or revoked. `404 invite_not_found` for an unknown id.

**A sign-in reset:** `POST /api/v1/members/{id}/sign-in-reset` (owner). In one `Update` it revokes the member's tokens, so their sessions end too, and creates an invite bound to that member, with the member's role. The answer is `InviteCreated`, as for a new invite. This is how someone who lost their token gets back in. There are no passwords to reset.

**Role changes and removal:**

- `PUT /api/v1/members/{id}/role` (owner) with `{ "role": "editor" }`. It answers the `Member`. Setting the role the member already has changes nothing and writes no entry.
- `DELETE /api/v1/members/{id}` (owner) sets `removed_at` and revokes the member's tokens. `204`.
- **Once a hub has an owner member, it keeps one.** Demoting or removing the last one fails with `409 last_owner`. The operator token is still there for recovery, but the dashboard shouldn't strand a team on it.

**The list:** `GET /api/v1/members` (viewer) answers `{ "members": [Member], "invites": [Invite] }`. `members` holds current members, owners first and then by name. `invites` holds pending invites, newest first: id, email, role, `createdAt`, `expiresAt` and `member` for a reset. It never holds a secret.

### 4. Roles, and the one check

**Roles are ordered: viewer < editor < owner.** Each role may do everything the role below it may.

| Role   | May                                                                                                                                                                                                                                                                                               |
| ------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| viewer | read everything a person reads: apps, manifests, comparisons, rules, revisions, rule states, drafts, events, traffic, replays, the audit log (with stats, export and verify), tokens (never secrets), members, settings and notification settings (never URLs), and the live stream               |
| editor | change how apps work together: plan and apply rules, pause, resume, pin and unpin them, save and discard drafts, plan and start replays, create pairing codes and CI tokens, revoke app and CI tokens, set MCP credentials and sign-ins, sync MCP apps, and publish manifests or events as an app |
| owner  | run the hub: invite people, revoke invites, reset sign-ins, change roles, remove members, change settings and notifications, and read and set the audit webhook                                                                                                                                   |

- **Dry runs count as changes,** with one exception. Rule plans and replay plans exist to prepare a change, so they need an editor: **every route except `GET` needs an editor or an owner**, apart from the public and personal routes listed below, and `POST /api/v1/rules/preview`. A preview checks and maps a rule against a sample or a recorded event, stores nothing and calls no app, and the Rules page's Mapping tab reads it for the sample, the type and the test run. Without it a viewer would see only the YAML (`design/specs/dashboard-settings.md` §6.6), so `Rules.Preview` is a viewer use case.
- **Pairing apps belongs to editors.** Pairing apps and keeping their tokens is part of building integrations day to day. People and hub-wide configuration belong to owners.
- **The audit webhook's URL is owner-only,** even to read, because it often carries a secret in its path (ADR-0019 §8). Notification URLs are never read back at all (§6).

**`core` checks the role, in the use case, as for scopes.** `domain.Principal` gains:

```go
// RequireRole fails with a *ForbiddenError naming least unless the principal
// is the operator, or a member whose role is at least least.
func (p Principal) RequireRole(least Role) error
```

- **`RequireOperator` is deleted.** Every one of its call sites becomes `RequireRole` with the role in the table below. A use case nobody classified then fails to compile, rather than becoming a finding in review.
- **`Allows` and `ActsFor` are true for an editor or an owner,** as they are for the operator today. People who may change the hub may act for any app, for example by publishing a manifest with `curl`. They are false for a viewer, so a viewer gets `403` on every app route.
- **`Access.CreateSignInLink` stays operator-only.** `koopla dev` uses it, and it already checks for the operator token itself (`requireOperatorToken`).
- **`SignIn` accepts the operator token or a member token,** never a session or an invite, so a session can't extend itself.

| Role   | Use cases                                                                                                                                                                                                                                                                                                                                                              |
| ------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| viewer | `Registry.Apps`, `App`, `Manifests`, `Manifest`, `Check`, `Compare`; `Rules.Active`, `Revision`, `Revisions`, `States`, `Preview`; `Drafts.List`; `EventLog.List`, `Read`, `Stats`; `Traffic.Read`; `Replays.Read`; `Audit.List`, `Stats`, `Export`, `Verify`; `Monitor.Health`; `Access.Tokens`, `PairingCode`; `Members.List`; `Settings.Read`; `Notifications.Read` |
| editor | `Rules.Plan`, `Apply`, `Pause`, `Resume`, `Pin`, `Unpin`; `Drafts.Save`, `Discard`; `Replays.Plan`, `Start`; `Access.CreatePairingCode`, `CreateToken`, `RevokeToken`; `MCP.SetCredential`, `Sync`; `Consents.Start`, `Consent`; app routes through `Allows` and `ActsFor`                                                                                             |
| owner  | `Members.Invite`, `RevokeInvite`, `ResetSignIn`, `SetRole`, `Remove`; `Settings.Update`; `Notifications.SetChannel`; `Audit.Webhook`, `SetWebhook`                                                                                                                                                                                                                     |

**The route table is the test's source.** `httpapi` declares its routes once, as a slice of `{ pattern, handler }` that `New` registers, in place of today's list of `mux.Handle` calls. The routes test iterates over the same slice, so a new route can't be left out of it (§12). The public and personal routes are listed in the table and nowhere else:

- `POST /api/v1/pairings`, `GET /api/v1/oauth/callback` and `POST /api/v1/invites/accept`, which are public
- `POST` and `DELETE /api/v1/session`, which sign the caller in and out

**The UI follows the role but doesn't enforce it.** `GET /api/v1/hub` gains `you` (§8), and the dashboard hides or disables what the role can't do. A forged request still gets `403` from `core`.

### 5. Settings: hub name and retention

`core.Settings` holds the hub-wide settings. It loads them once at start and replaces its copy after each committed change. The hub is the only process that writes them, so hot paths such as pruning on every event read memory and not the store.

| Setting              | Default                                                         | Values                                    | Used by                                                                                                                                                                                         |
| -------------------- | --------------------------------------------------------------- | ----------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `name`               | `--name`, then `$KOOPLA_HUB_NAME`, then the host name, as today | 1 to 64 characters, no control characters | `GET /api/v1/hub`, the pairing answer's `hub` ([ADR-0016 §4](0016-koopla-pair-finding-the-hub-contract-check-and-the-token.md#4-the-exchange-and-the-contract-check)), emails and notifications |
| `eventRetentionDays` | 7, today's `domain.EventRetention`                              | 7, 30 or 90, the artboard's choices       | pruning events and call records (`Events`, `Calls`), which keep one retention as they do today                                                                                                  |

- **`GET /api/v1/settings` (viewer)** answers `{ name, eventRetentionDays, publicUrl, singleUser, email: { configured, from } }`. `publicUrl` is read-only, because it comes from `--public-url`, and `email` reports the SMTP setup (§6).
- **`PUT /api/v1/settings` (owner)** takes `{ name?, eventRetentionDays? }` and answers `Settings`. It writes one `settings.changed` per setting it changes, in the same `Update`, and publishes `settings`. A change of `name` also publishes `hub`, so the sidebar updates.
- **A stored name wins over `--name`.** Once someone names the hub in Settings, the flag is only the default for a hub that has no stored name. `GET /api/v1/settings` doesn't say where the name came from. The docs say this.
- **Lowering retention** prunes the older rows gradually, through the existing `pruneLimit` on each write, not in one long transaction.
- **Not built here:** "Default retries", because a rule's retries live in its YAML and the hub has no default to change, and the auto-pause toggle, which ADR-0022 keeps always on. Both are canvas deviations (§11). Each can follow later as an additive setting.

### 6. Notifications

**Kinds.** The issue names three triggers. Two of them happen together, so there are two kinds:

| Kind             | Artboard row         | Fires when                                                                                                                                                                                                                                                                                    | Data                                                                                      |
| ---------------- | -------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| `contract_broke` | A contract breaks    | the shared publish step stores a version that breaks at least one active rule (ADR-0022 §3), whoever published it: an app, a person, or the hub syncing an MCP server. **It covers "breaking change" and "auto-pause" together**, because the same publish pauses exactly the rules it breaks | `app`, `version`, `previous`, `paused` (the rule ids it paused), `findings` (a count)     |
| `rule_failing`   | A rule keeps failing | recording a failed call attempt for a rule's delivery takes that rule above 5 failed attempts in the trailing 10 minutes, and the rule has had no `rule_failing` in the last hour                                                                                                             | `rule`, `failures`, `window` (`"10m"`), `app`, `action`, and the last attempt's `outcome` |

- **The threshold is fixed** at the artboard's "more than 5 failed calls in 10 minutes", as `domain.FailingWindow`. Making it configurable is additive.
- **Not built:** "An app goes offline", "Weekly summary" and "Hub updates". They aren't in the issue, and "Hub updates" would make the hub contact a server of ours, which needs its own decision. They are canvas deviations (§11). Each is a new kind, which is an additive change.

**Channels.** A channel has `enabled` and the list of kinds it sends, which gives the issue's matrix of channels and kinds.

| Channel   | Target                                                                                      | Configured by                                                                                                                                                                                           |
| --------- | ------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `email`   | every current owner and editor, read when the message is sent, as the artboard says         | the hub's environment: `KOOPLA_SMTP_URL` (`smtp://user:pass@host:587` with STARTTLS, or `smtps://…:465`) and `KOOPLA_SMTP_FROM`. Without them the channel can't be enabled (`409 email_not_configured`) |
| `slack`   | a Slack incoming webhook URL. Compatible services, such as Mattermost, accept the same body | Settings: an `https` URL                                                                                                                                                                                |
| `webhook` | any `http` or `https` URL                                                                   | Settings. Signed like the audit webhook (below)                                                                                                                                                         |

- **Why the environment for SMTP.** Its password is a secret of the hub's environment, like the TLS setup in front of it. ADR-0007 rejected secrets in flags, because `ps` shows them. It belongs to the self-hoster's own mail server, so it adds no infrastructure of ours.
- **URLs are write-only and sealed.** `PUT` takes a `url`, and the hub seals it with the sealing key (ADR-0030 §3), because Slack and most webhook services keep their key in the path. `GET` shows only `origin`, and audit entries carry only the origin, as in ADR-0019 §8.
- **`GET /api/v1/notifications` (viewer)** answers `{ "channels": [ { channel, enabled, kinds, configured, origin, state, lastError } ] }`, always with all three channels in that order. `state` is `off`, `live` or `failing`, from that channel's newest delivery.
- **`PUT /api/v1/notifications/{channel}` (owner)** takes `{ enabled, kinds, url? }`. A `url` is required to enable `slack` or `webhook` the first time. It answers the channel and writes `settings.changed` with `setting` `notifications.<channel>`.
- **Who gets email** is hub-wide, as on the artboard. Letting each person opt out is per-person notifications, a later and additive change.

**Delivery is an outbox, written with the change.**

```mermaid
flowchart LR
  pub["publish step / Calls.record"] -- "same Update: notifications + a delivery row per enabled channel" --> s[("store")]
  pub -- "after commit: Feed.Publish(notifications)" --> f["core.Feed"]
  f -- "Notify" --> w["core.Notifications.Run"]
  w -- "due deliveries" --> s
  w -- "NotificationSender.Send" --> a["smtp · slack · webhook"]
```

- **The trigger writes the notification in its own `Update`,** with one delivery row for each channel that is enabled for that kind at that moment. As with ADR-0019 §4, a notification exists exactly when its cause committed. Changing a channel later doesn't send old notifications again.
- **The worker** wakes on `Feed.Notify(notifications)` and every 30 s. It runs one sender loop per channel, so a slow mail server never holds up the webhook. Each loop sends its due deliveries oldest first.
  - A failure is retried after `domain.Backoff(n)`, 30 s doubling.
  - A delivery is given up after 24 hours as `failed`, keeping its last error. A notification that late is no longer useful. The audit stream never gives up, because it is a record; a notification is an alert.
- **Rows are pruned after 30 days** by the worker.
- **The ports.** Each adapter writes its own medium from a typed `domain.Notification`, the hub's name and the public URL, which it uses for links such as `/rules/<id>`. The Designer's spec decides the copy.

```go
// NotificationSender delivers one notification on one channel.
// transport/smtp, transport/slack and transport/webhook implement it.
// It fails with a *domain.WebhookError, or with an error wrapping
// domain.ErrURLNotAllowed or domain.ErrMailRefused.
type NotificationSender interface {
	Send(ctx context.Context, to domain.NotificationTarget, n domain.Notification) error
}

// Mailer sends the one email that isn't a notification: an invite.
type Mailer interface {
	Configured() bool
	SendInvite(ctx context.Context, to string, invite domain.InviteMail) error
}
```

- **`transport/smtp`** implements both, with `net/smtp` and STARTTLS, or TLS for `smtps`. It sends one message per notification, with every recipient as `Bcc`, so members don't see each other's addresses.
- **`transport/slack`** posts `{ text, blocks }` through `transport/egress`, so it follows the same address rules as calls and the audit webhook, `--allow-http-apps` included.
- **`transport/webhook`** gains a notification sender: a Standard Webhooks message `{ type: "notification.<kind>", timestamp, data }` (`NotificationMessage` in the spec), signed with `callsig` and the endpoint id `koopla:notifications`. Like `koopla:audit`, it can't pass as a call to an app.
- `cmd` wires a `map[domain.Channel]core.NotificationSender`. A channel whose sender isn't configured has no entry, and its deliveries are recorded as `failed` with `not_configured`.

### 7. The audit log

**A new actor, `member`.** An entry made by a member has `actor` `member`, `token` the member token's id (§2), and no `app`. The hash format doesn't change (`koopla-audit/1`): it already covers `actor` and `token`, and the token leads to the member. The operator keeps `operator`, and apps and the hub are unchanged.

- **`AuditEntry` gains `member`:** `{ id, name, email }`, or `null`. It is looked up when the entry is read and is not hashed, like `kind`. The CSV export gains a last column, `member`, with the email, so an export names people. Every other cell is unchanged, so each row's hash can still be recomputed from its own cells.
- **The People chip** asks for `actor=operator,member`, and `AuditStats.byActor` gains `member`. The page names a member by their name and the operator as "Operator", as it does today.

**New actions.** `apps` is empty for all of them.

| Action                   | Actor                | `detail`                                                                                                                                                                      | Written by                                                |
| ------------------------ | -------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------- |
| `member.invited`         | operator or owner    | `{ "invite": "inv_…", "email": "…", "role": "viewer", "expiresAt": "…" }`                                                                                                     | `Members.Invite`                                          |
| `member.invite_revoked`  | operator or owner    | `{ "invite": "inv_…", "email": "…", "replacedBy": "inv_…" \| null }`                                                                                                          | `Members.RevokeInvite`, and `Invite` when it replaces one |
| `member.joined`          | member (the new one) | `{ "member": "mem_…", "email": "…", "name": "…", "role": "…", "invite": "inv_…" }`                                                                                            | `Members.Accept`                                          |
| `member.signed_in_again` | member               | `{ "member": "mem_…", "invite": "inv_…" }`                                                                                                                                    | `Members.Accept`, for a reset                             |
| `member.sign_in_reset`   | operator or owner    | `{ "member": "mem_…", "email": "…", "invite": "inv_…", "revoked": ["tok_…"] }`                                                                                                | `Members.ResetSignIn`                                     |
| `member.role_changed`    | operator or owner    | `{ "member": "mem_…", "email": "…", "before": "viewer", "after": "editor" }`                                                                                                  | `Members.SetRole`                                         |
| `member.removed`         | operator or owner    | `{ "member": "mem_…", "email": "…", "role": "…", "revoked": ["tok_…"] }`                                                                                                      | `Members.Remove`                                          |
| `settings.changed`       | operator or owner    | ADR-0019's shape. `setting` is `hub.name`, `events.retention` (`before` and `after` in days), or `notifications.email`, `.slack` or `.webhook` (`{ enabled, kinds, origin }`) | `Settings.Update`, `Notifications.SetChannel`             |

- **Every action that exists today** now records `member` as its actor when a member makes it. Nothing else about it changes.
- **Not recorded, as before:** sign-in and sign-out (ADR-0007 and ADR-0036 keep sessions out of the log), and notifications being sent. Sending one is a message, not a change, and the change that caused it is already in the log.
- **Emails in entries.** An entry is kept forever and sent to the audit webhook, so it holds the member's email but no name. The name can change; the email identifies the person.

**Keeping "every change is audited" true.** The route table (§4) marks each route that isn't a `GET` as either `audited` or `notAudited` with a reason: dry runs, sign-in and sign-out, heartbeats, event intake, which is traffic, and sign-in links. A test performs every route as an owner and checks that the audit head moved exactly when the route is `audited`. A new route that changes something without an entry fails that test.

### 8. The API

ADR-0005 §7's conventions apply: camelCase, RFC 3339 times with milliseconds, lists wrapped in an object, RFC 9457 problems, and the 1 MiB limit.

| Method and path                           | Who              | Does                             | Success                                |
| ----------------------------------------- | ---------------- | -------------------------------- | -------------------------------------- |
| `GET /api/v1/members`                     | viewer           | members and pending invites (§3) | 200 `MemberList`                       |
| `POST /api/v1/invites`                    | owner            | invite (§3)                      | 201 `InviteCreated` with `Location`    |
| `DELETE /api/v1/invites/{id}`             | owner            | revoke an invite                 | 204                                    |
| `POST /api/v1/invites/accept`             | invite as bearer | accept (§3)                      | 201 `InviteAccepted` with `Set-Cookie` |
| `PUT /api/v1/members/{id}/role`           | owner            | change a role                    | 200 `Member`                           |
| `DELETE /api/v1/members/{id}`             | owner            | remove a member                  | 204                                    |
| `POST /api/v1/members/{id}/sign-in-reset` | owner            | a new sign-in link               | 201 `InviteCreated`                    |
| `GET /api/v1/settings`                    | viewer           | settings (§5)                    | 200 `Settings`                         |
| `PUT /api/v1/settings`                    | owner            | change settings                  | 200 `Settings`                         |
| `GET /api/v1/notifications`               | viewer           | channels (§6)                    | 200 `Notifications`                    |
| `PUT /api/v1/notifications/{channel}`     | owner            | set a channel                    | 200 the channel                        |

- **`GET /api/v1/hub` gains `you`:** `{ "kind": "operator" | "member", "role": "owner" | "editor" | "viewer", "member": Member | null }`. The operator's `role` is `owner`. The sidebar footer and the role-aware controls read it.
- **Every existing route** follows §4's table. For the operator nothing changes.
- **Topics:** `members` after every member or invite change, `settings` after a settings change, and `notifications` after a channel changes or a delivery changes state (at most once a second, as for `audit`). The dashboard's queries start with those words.
- **`spec/`:** every body is a definition in `hub-api.schema.json`, and README §8 lists the routes and the notification message, so a webhook receiver can verify one without reading the hub's code. The TypeScript types are regenerated, and the `httpapi` golden tests check every body against the schema. All of it is additive.

### 9. Storage

One migration, `NNNN_members.sql`, taking the next free number when it lands. `0019` is `sign_in_links` on `main`, and ADR-0035's links are claiming the next number. **`tokens` and `audit_log` are rebuilt with SQLite's table-rebuild steps, as `0013` did, keeping every row.** Whichever of this migration and ADR-0035's lands second rebuilds them with both changes.

```sql
CREATE TABLE members (
  id         TEXT    PRIMARY KEY,                 -- mem_<16 hex>
  email      TEXT    NOT NULL,                    -- lower-cased
  name       TEXT    NOT NULL,
  role       TEXT    NOT NULL CHECK (role IN ('owner', 'editor', 'viewer')),
  joined_at  INTEGER NOT NULL,
  removed_at INTEGER
) STRICT;
CREATE UNIQUE INDEX members_current_email ON members (email) WHERE removed_at IS NULL;

CREATE TABLE invites (
  id         TEXT    PRIMARY KEY,                 -- inv_<16 hex>
  hash       TEXT    NOT NULL UNIQUE,             -- sha256:<hex> of the kpl_inv_ secret
  email      TEXT    NOT NULL,
  role       TEXT    NOT NULL CHECK (role IN ('owner', 'editor', 'viewer')),
  member     TEXT    REFERENCES members (id),     -- set for a sign-in reset
  created_by TEXT    NOT NULL REFERENCES tokens (id),
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  used_at    INTEGER,
  revoked_at INTEGER
) STRICT;

CREATE TABLE hub_settings (
  id                    INTEGER PRIMARY KEY CHECK (id = 1),
  name                  TEXT,                     -- NULL: the flag's name
  event_retention_days  INTEGER NOT NULL DEFAULT 7 CHECK (event_retention_days IN (7, 30, 90))
) STRICT;

CREATE TABLE notification_channels (
  channel TEXT    PRIMARY KEY CHECK (channel IN ('email', 'slack', 'webhook')),
  enabled INTEGER NOT NULL CHECK (enabled IN (0, 1)),
  kinds   TEXT    NOT NULL,                       -- sorted, space-separated
  origin  TEXT,                                   -- shown in place of the URL
  key_id  TEXT,                                   -- ADR-0030 §3
  sealed  BLOB,                                   -- the sealed URL; NULL for email
  CHECK ((key_id IS NULL) = (sealed IS NULL))
) STRICT;

CREATE TABLE notifications (
  id   TEXT    PRIMARY KEY,                       -- ntf_<ULID>
  kind TEXT    NOT NULL,
  at   INTEGER NOT NULL,
  rule TEXT,                                      -- rule_failing: for the one-hour quiet period
  data TEXT    NOT NULL                           -- JSON, as sent
) STRICT;
CREATE INDEX notifications_by_rule ON notifications (rule, at) WHERE rule IS NOT NULL;

CREATE TABLE notification_deliveries (
  notification TEXT    NOT NULL REFERENCES notifications (id) ON DELETE CASCADE,
  channel      TEXT    NOT NULL,
  state        TEXT    NOT NULL CHECK (state IN ('pending', 'sent', 'failed')),
  attempts     INTEGER NOT NULL,
  next_at      INTEGER,                           -- pending only
  last_error   TEXT,
  sent_at      INTEGER,
  PRIMARY KEY (notification, channel)
) STRICT;
CREATE INDEX notification_deliveries_due ON notification_deliveries (channel, next_at) WHERE state = 'pending';
```

- **`tokens`:** `kind` also accepts `member`. A new `member TEXT REFERENCES members (id)` is set exactly for that kind, and a new `parent TEXT REFERENCES tokens (id)` is set exactly for `session`. **Sessions that exist before the migration are deleted,** because they have no `parent`, so everyone signs in to the dashboard once more. Tokens of other kinds are kept.
- **`audit_log`:** `actor` also accepts `member`. Every row is copied as it is, so the chain still verifies.
- **The store port** gains the reads and writes behind §2 to §6. There is still no way to change or delete an audit entry, or to read a sealed URL except through `Unseal` in `core`.

### 10. Errors

They extend ADR-0007 §8. Callers branch on them with `errors.Is` or `errors.As`.

| Go error (package `domain`)         | HTTP | API `code`                                                                                              |
| ----------------------------------- | ---- | ------------------------------------------------------------------------------------------------------- |
| `*ForbiddenError{Role}` (new field) | 403  | `forbidden`, with `role`: the role it needs                                                             |
| `ErrInviteInvalid`                  | 400  | `invite_invalid`                                                                                        |
| `ErrInviteExpired`                  | 410  | `invite_expired`                                                                                        |
| `ErrInviteUsed`                     | 410  | `invite_used`                                                                                           |
| `ErrInviteRevoked`                  | 410  | `invite_revoked`                                                                                        |
| `*InviteNotFoundError{ID}`          | 404  | `invite_not_found`                                                                                      |
| `*MemberNotFoundError{ID}`          | 404  | `member_not_found`                                                                                      |
| `*MemberExistsError{Email}`         | 409  | `member_exists`                                                                                         |
| `ErrLastOwner`                      | 409  | `last_owner`                                                                                            |
| `ErrSingleUserHub`                  | 409  | `single_user_hub`                                                                                       |
| `ErrEmailNotConfigured`             | 409  | `email_not_configured`                                                                                  |
| a body the schema refuses           | 422  | `members_invalid`, `settings_invalid` or `notifications_invalid`, with `problems`, as `webhook_invalid` |

A removed member's token and sessions get `401 unauthenticated`, like any revoked credential.

### 11. The dashboard

The Designer's spec, `design/specs/dashboard-settings.md`, comes before the build. It covers:

- **General, Members and Notifications:** states (empty, loading, error, saving, saved, long or odd data such as long names, many members and IDN emails), keyboard use, WCAG 2.1 AA, and the copy
- **the invite result:** the link with a copy button, and whether it was emailed
- **the member row:** role changes, Remove, Reset sign-in, `last_owner`, and the "invited" and "expired" states
- **the notifications matrix:** how a channel's URL is set and shown by origin, and the `failing` state
- **the public `/invite` page:** no artboard has one. It covers the name field, showing the member token once, and its error states
- **the sign-in screen's copy,** which now takes either kind of token
- **role-aware controls on every page:** what a viewer sees in place of Apply, Pause, Replay, Create pairing code, Revoke and Save, whether hidden or disabled with a reason, and how a `403` reads
- **the audit page's sentences** for §7's actions, in `dashboard-audit.md`
- **the copy of the email, Slack and webhook messages**

The client:

- reads `you` from `["hub"]` and offers one helper, `can(role)`
- adds the queries `["members"]`, `["settings"]` and `["notifications"]`, which their topics invalidate
- makes the sidebar footer show the member's name and role, or "Operator · Owner"

**Canvas deviations,** added to `design/README.md`'s "Known issues in the canvas" in the build PR:

- General: "Default retries" and the auto-pause toggle aren't built (§5), and Public URL is read-only
- Notifications: the offline, weekly summary and hub update rows aren't built (§6), the single list of toggles becomes a matrix of channels and kinds, and "A contract breaks" covers auto-pause
- the `/invite` page and the role-aware states, which have no boards

### 12. Tests and the "done when"

Tests come first.

| Test          | Covers                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| ------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| hub `domain`  | `RequireRole` for every principal kind and role against every minimum. `Allows` and `ActsFor` for each role. Email normalising, names, roles. Each audit constructor's `detail`. `FailingWindow` at 5 and 6 failures and at the window's edge                                                                                                                                                                                                                                                                                                              |
| hub `core`    | For each use case in §4's table, the minimum role passes and the role below gets `ForbiddenError{Role}`. Invite, replace, accept (each failure), reset, role change, remove, `last_owner`, `single_user_hub`. A role change and a removal take effect on the next `Authenticate`, through a session too. `contract_broke` written in the publish's `Update` with the rules it paused. `rule_failing` written at the 6th failure and not again within the hour. The worker: per-channel order, backoff, giving up after 24 h, a channel's snapshot, pruning |
| hub `store`   | The migration from the previous schema keeps every token and audit row, deletes sessions, and the chain still verifies. Round trips, the unique email among current members, the `CHECK`s                                                                                                                                                                                                                                                                                                                                                                  |
| hub `httpapi` | Goldens for every new body, checked against the schema. **The routes test:** for every route in the route table, as a viewer, an editor, an owner, the operator, an app token and a CI token: the status is what §4's table says. **The audit test** (§7). The invite fragment never appears in a log                                                                                                                                                                                                                                                      |
| adapters      | `smtp` against an in-process fake SMTP server: STARTTLS, `Bcc`, refusal. `slack`'s body golden. `webhook`: a notification verifies with `koopla:notifications` and fails with `koopla:audit`                                                                                                                                                                                                                                                                                                                                                               |
| `dashboard`   | Each page's states from the spec. A viewer's Rules page has no Apply, Edit or Pause control. A `403` reads as the spec says                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `e2e`         | The operator invites an editor and a viewer, and both accept through the API. `koopla rules apply` with the viewer's token exits non-zero and the active revision doesn't move. With the editor's token it applies, and the audit entry's actor is that member                                                                                                                                                                                                                                                                                             |

**"A viewer cannot change rules, in the dashboard or through the API"** is the routes test and the e2e case for the API, and the dashboard test for the UI.

### 13. Delivery

One PR, with this ADR as its first commit. The same commit adds the index row and the pointer lines in ADR-0007 (§1, §3, §6) and ADR-0019 (§2). Then:

1. the Designer's `design/specs/dashboard-settings.md` and the additions to `dashboard-audit.md`
2. `spec/`
3. **roles first, on their own:** `RequireRole` replaces `RequireOperator` with every site classified, plus the route table and the routes test. For the operator this changes nothing, which keeps the riskiest diff small and easy to review.
4. members and invites: `domain`, the migration, the store, `core`, `httpapi`
5. settings
6. notifications: the outbox, the worker, `smtp`, `slack` and `webhook`
7. the dashboard, with screenshots beside the three artboards
8. e2e
9. the docs: `hub/AGENTS.md`, `dashboard/AGENTS.md`, ADR-0001 §2's package table and depguard rules for `smtp` and `slack` (no other transport imports them, and they import none but `egress`), the operator docs on `KOOPLA_SMTP_URL` and `--public-url` for teams, and `design/README.md`'s known issues

The Designer reviews the pages against the artboards before QA merges.

## Changes made while building

The build followed the decisions above, with these changes, which the code and its tests now hold:

- **Previews are a viewer's** (§4), as the Designer's spec asked: `Rules.Preview` needs a viewer, and plans stay with editors.
- **The CLI accepts `kpl_mem_`** (§1): its check of `KOOPLA_OPERATOR_TOKEN` took only `kpl_op_`. Its closing lines still say "the operator", as §Consequences notes.
- **A request's session is on the principal.** `Principal.Session` is the session a request came through, since for a member `Token` is the member token's id and sign-out needs the session. A session made by a sign-in link has the active operator token as its `parent`.
- **The route table's classes are `Access` values** (`httpapi.Routes()`), not `audited` and `notAudited` flags. The routes test runs every route as every kind of caller against them. The audit test (§7) lists each route that isn't a `GET` and changes something, and names the rest with the reason they write no entry.
- **The migration** rebuilds `tokens`, `audit_log` and `replays` (which `deliveries` names) with the foreign-key violations of dropping a table deferred to the commit, and the rows kept in a temporary table. `invites.created_by` has no foreign key, because it can name a session, and sessions expire.
- **A role change reaches an open dashboard** because the stream re-authenticates every 5 seconds, and sends a `hub` message when the role it finds differs from the one it sent (§8's `you`).
- **`transport/smtp` imports no other package of the hub** but `domain`, since the mail server is the operator's own and not an address the hub's calls may reach. `transport/slack` imports `egress`. Only `cmd` imports either (depguard).
- **A failed call** for `rule_failing` is any attempt that didn't end `ok` or `interrupted`.
- **Email with no owner or editor to send to** counts as sent: there is no one to tell.
- **The audit webhook's messages** carry `member`, as the API's entries do.

## Options considered

**How members sign in**

- **Email and password.** Rejected. It needs a hashing policy (argon2id parameters), an attempt limit per account, a reset flow, and email for that flow. ADR-0007 already rejected passwords for the same reasons. The CLI would still need a token.
- **Magic links by email for every sign-in.** Rejected. A hub without SMTP could never sign anyone in, and every sign-in would depend on mail delivery.
- **Member tokens, as chosen.** One credential for the dashboard and the CLI, the same machinery as the operator token, and no password storage. The cost is that people keep a token, in a password manager or the session's 30 days, and an owner resets a lost one. SSO, when it comes, is a second way to create a session for a member, and nothing here blocks it.

**Where roles are checked**

- **A route table in `httpapi` with a role per route.** Rejected for ADR-0007 §6's reasons: a second place next to `core`'s checks, and the WebSocket and JSON-RPC transports would need copies. The route table here only feeds the test.
- **Fine-grained permissions (`rules:write`, `members:admin` and so on) mapped to roles.** It allows custom roles later, but three ordered roles need none of that, and every check would name a permission nobody can grant on its own. Rejected for `RequireRole(least)`. Splitting a role into permissions later only changes `domain`.
- **Keeping `RequireOperator` and adding role checks beside it.** Any site that was missed would silently stay owner-only, or be forgotten. Rejected for deleting it.
- **Viewers may run every dry run (plan and preview).** A plan names the rules a change would add, change or remove and the findings against them, which is how an editor prepares an apply, so it stays with editors. Only the preview, which shows what one rule maps a sample to, is open to viewers. Rejected for plans.

**Who is the operator now**

- **Retire the operator token once an owner exists.** Rejected. It is the only way back in for a hub whose owners all left or lost their tokens, and `koopla dev` and the daemon depend on it.
- **Make the operator a member automatically.** It needs an email the hub doesn't have, and it would blur the line between the bootstrap credential and a person. Rejected.

**The audit actor**

- **Keep `operator` for people and add the member's id to `detail`.** Every action's `detail` would carry a person, and the People chip couldn't tell the operator from members. Rejected.
- **A new hash format, `koopla-audit/2`, with a member line.** The verifier would need a format per row, and `actor` plus `token` already identify the person. Rejected.
- **Use the session's id as `token`.** Sessions are deleted when they expire, which would lose the person. Rejected for the member token's id (§2).

**Notifications**

- **Send in the request, or from an in-memory queue.** A crash or a slow SMTP server would lose a notification or slow down a publish. Rejected for the outbox written in the trigger's `Update`.
- **Reuse the audit stream, so receivers filter entries.** It doesn't cover email or Slack, and `rule_failing` isn't an audit entry. Rejected.
- **Separate kinds for "breaking change" and "auto-pause".** The same publish causes both, so every break would send two messages. Rejected for one kind that lists the paused rules.
- **Store webhook and Slack URLs in plain text, as the audit webhook does.** They carry secrets in their paths, and the sealing key exists. Rejected. The audit webhook can move to sealing in its own change.
- **SMTP settings in the Settings page.** It needs an artboard, a sealed password, a test-send flow and more audit entries, for something set once per deployment. Rejected for the environment.

## Consequences

- **Every `core` use case's check changes** from `RequireOperator` to `RequireRole`. The operator passes every check as before, so existing tests keep passing, and the routes test pins the new matrix.
- **People get their own credentials** and the audit log names them. Rule revisions, replays and entries made by a member keep the member token's id, which leads to the person forever.
- **Existing dashboard sessions end once,** at the migration. Every other token is kept.
- **A team hub needs `--public-url`** for invite links that work off the machine, and `KOOPLA_SMTP_URL` and `KOOPLA_SMTP_FROM` for email. Without SMTP, owners copy invite links and email notifications can't be turned on. The docs say so.
- **`spec/`** gains the member, settings and notification definitions, the topics and the problem codes. All of it is additive.
- **The hub gains two transport packages** (`smtp`, `slack`), a third background worker (`Notifications.Run`) and six tables.
- **Three Settings controls and three notification kinds on the artboards aren't built.** They are recorded as canvas deviations and can follow as additive changes.
- **Drafts are shared by all editors,** as they are per rule today ([ADR-0026](0026-rules-page-drafts-preview-and-read-model.md)). The last save wins.
- **The CLI still says "the operator"** in `rules apply`'s and `replay`'s closing lines, even when a member's token was used, and still reads the token from `KOOPLA_OPERATOR_TOKEN`. Both are copy changes for a follow-up issue.
- **Accepted risks:**
  - An owner can read a member's email from the list and the audit log, and the log keeps it forever.
  - An invite email is sent once and never retried. The link in the owner's response is the fallback.
  - The operator token remains an all-powerful credential. Anyone who holds it outranks every owner.

# Dashboard: Settings › General, Members and Notifications, the `/invite` page, and role-aware controls (BORG-427)

The targets are the three Settings artboards: `source/Settings.dc.html` (General), `source/SettingsMembers.dc.html` and `source/SettingsNotifications.dc.html`, drawn in `artboards/dashboard/settings.png`, `settings-members.png` and `settings-notifications.png`. They set the layout, spacing, type and colour. This spec covers what the boards leave open, the list in [ADR-0038 §11](../../docs/adr/0038-members-roles-settings-notifications-and-audit.md#11-the-dashboard):

- the states of every section
- the invite result, the member row and the notifications matrix
- the public `/invite` page and the sign-in copy, which have no board
- what each role sees on every page, and how a `403` reads
- the copy of the email, Slack and webhook messages
- the audit sentences, which go in [`dashboard-audit.md`](dashboard-audit.md) §3.15 and §3.16

**Contract:** ADR-0038. Routes in §8, roles in §4, settings in §5, notifications in §6, audit actions in §7 and errors in §10.

**Reused, unchanged:** the Settings page frame and sub-nav (BORG-438), `PageHeader`, `CopyButton` and its copy fallback, `ConfirmRow`, the section's polite live region (`announce`), `LoadingRows` and `LoadError`, `focus-ring`, the 300 ms loading delay, the audit webhook's switch and URL field ([`dashboard-audit.md`](dashboard-audit.md) §6), and the primary, secondary and danger-outline buttons from [`dashboard-settings-ci-token.md`](dashboard-settings-ci-token.md). Token names are `tokens.json` paths, used through `@koopla/design/tailwind.css`. **No new design tokens.** The two new sizes below go in `dashboard/src/styles/theme.css`, each naming this spec.

Sample data is made up: the hub `hub.local`, the owner Alex N., the editor Mira K. and the invitee jonas@acme.io.

---

## 1. Settings: the frame

### 1.1 The sub-nav

The board's four items, in its order: **General**, **Pairing and tokens**, **Members**, **Notifications**. Each is a route: `/settings/general`, `/settings/pairing`, `/settings/members` and `/settings/notifications`. `/settings` still redirects to `/settings/pairing`, so links from before this change keep working.

- **Members is left out on a single-user hub** (`settings.singleUser`, ADR-0038 §2). `/settings/members` on such a hub redirects to `/settings/general`.
- **Every role sees all four items.** A viewer can read everything in Settings, so nothing is hidden from the nav. What changes is the controls inside (§6).

### 1.2 The sidebar footer

The board's footer names the person: a 28px avatar, then the name in 13px `text.primary` and the role under it in 12px `text.subtle`. Today's build has "Docs and spec" and the licence line there instead.

```text
├──────────────────────────────┤
│ (AN)  Alex N.     [Sign out] │
│       Owner                  │
│ Docs and spec · AGPL-3.0     │
└──────────────────────────────┘
```

| Part           | Spec                                                                                                                                                                                                                       |
| -------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Avatar**     | 28px circle, `border.control` fill (the board's `#262A33`), initials (§3.4) in 11px weight 600 `text.primary`. `aria-hidden`. The operator gets "OP", as the audit log draws it                                            |
| **Name**       | `you.member.name`, or "Operator". One line, `truncate`, the full name in `title`                                                                                                                                           |
| **Role**       | "Owner", "Editor" or "Viewer", from `you.role`. The operator's reads "Owner"                                                                                                                                               |
| **Sign out**   | a text button at the row's right: 12px `text.muted`, `text.primary` on hover, at least 24px tall. `DELETE /api/v1/session`, then the shell shows sign-in without the "session ended" notice. Named "Sign out of hub.local" |
| **Docs line**  | under the row, `mt-10`: the existing "Docs and spec" link and the licence, joined on one line with " · ", 12px. Kept because it is the dashboard's only link to the docs                                                   |
| **The group**  | the row is a `<div role="group" aria-label="Signed in as Alex N., owner">`. The words are in the label because the avatar is hidden                                                                                        |
| **Signed out** | no row, only the docs line                                                                                                                                                                                                 |

The board has no sign-out. Once several people share a hub, someone at a shared computer needs one, and the route already exists (ADR-0007 §3). It is a canvas deviation (§10).

## 2. Settings › General

### 2.1 Layout

As on the board: the section (1px `border.default`, radius `16`, `bg.surface`, padding `22`, gap `18`), the h2 "General", a two-column grid (gap `16`, one column below `wide`), and the Save row on the right. Fields use the board's label (13px `text.muted`, gap `6`) and input (`h-field`, padding `0 12`, 1px `border.field`, radius `9`, `bg.canvas`).

```text
┌ General ────────────────────────────────────────────────────────────┐
│ Hub name                          Public URL                        │
│ [ hub.local                  ]    https://hub.acme.internal    [⧉]  │
│                                   Set with --public-url when the    │
│                                   hub starts. Invite links use it.  │
│ Keep events for                                                     │
│ [ 30 days               ▾ ]                                         │
│ Events and call records older than this are deleted.                │
│                                              ✓ Saved [Save changes] │
└─────────────────────────────────────────────────────────────────────┘
```

| Field               | Spec                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Hub name**        | `type="text"`, `maxlength="64"`, `spellcheck="false"`, `autocomplete="off"`. Trimmed before it is checked. Empty: "Give the hub a name." A control character: "Use letters, digits and punctuation only."                                                                                                                                                                                                                                                                                               |
| **Public URL**      | **Read-only** (ADR-0038 §5): not an input. The value in mono 13px `text.primary` in a box shaped like the field but with 1px `border.row` and no `bg.canvas`, so it doesn't look editable, with `CopyButton` "Copy public URL". Under it, 12.5px `text.subtle`: "Set with --public-url when the hub starts. Invite links use it." When it is a loopback address (`localhost`, `127.0.0.0/8`, `[::1]`), a second line in `status.warning`: "Invite links point at this machine, so they only work here." |
| **Keep events for** | the board's native select: 7 days, 30 days, 90 days. Help under it in 12.5px `text.subtle`: "Events and call records older than this are deleted."                                                                                                                                                                                                                                                                                                                                                      |
| **Lowering it**     | while the chosen value is lower than the saved one, the help line becomes, in `status.warning`: "Events older than 7 days will be deleted when you save. This can't be undone." It isn't a dialog: the person is already pressing Save                                                                                                                                                                                                                                                                  |

- **Not built:** the board's "Default retries" select and the "Pause rules automatically" checkbox (ADR-0038 §5). Leave no gap where they were: the grid has three fields, so Keep events for sits alone in the second row's first column.
- **Long names:** a 64-character name fits the field and scrolls inside it. Everywhere the name shows elsewhere (the hub card, page subtitles), those places already truncate.

### 2.2 Saving

`PUT /api/v1/settings` with only the fields that changed.

| State                        | What shows                                                                                                                                                                                                 |
| ---------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Nothing changed**          | Save changes is enabled. Pressing it sends nothing and shows "No changes to save." in 12.5px `text.muted` where "✓ Saved" goes, for 1.8 s                                                                  |
| **A field fails its check**  | its error under it in 12.5px `status.danger`, `aria-invalid` and `aria-describedby` on the field, focus to the first bad field. Nothing is sent                                                            |
| **Saving**                   | the button reads "Saving…" with `aria-disabled="true"`, and the fields become `readOnly`                                                                                                                   |
| **Saved**                    | "✓ Saved" in `accent.fg`, fading in over `.3s` as on the board, gone after 1.8 s. The live region says "Settings saved". Focus stays on the button. The sidebar's hub card updates through the `hub` topic |
| **`422 settings_invalid`**   | each problem under its field, matched by its pointer (`/name`, `/eventRetentionDays`). One that matches no field goes in the Save row's error line                                                         |
| **Network or other error**   | the Save row's error line, left of the button, `role="alert"`, 12.5px `status.danger`: "Couldn't save. {the problem's title}" or "Couldn't reach the hub. Try again." The fields keep the person's values  |
| **Someone else saved first** | the `settings` topic refetches. Fields the person hasn't touched take the new values; fields they have edited keep their values. Save sends what they changed, so the last save wins, field by field       |

### 2.3 Loading and errors

- **Loading:** the section's frame and h2 at once, then after 300 ms three 38px skeleton fields (`bg.control`, radius `9`). `aria-busy` on the section.
- **Error:** `LoadError` in place of the section: "Couldn't load the settings." with the message and Retry.

## 3. Settings › Members

### 3.1 Layout

As on the board: the section with `overflow: hidden`, the header (padding `18 20`, a 1px `border.row` bottom edge) holding the h2 "Members" and the invite row, then one row per person.

```text
┌ Members ────────────────────────────────────────────────────────────┐
│ [ name@company.com                 ] [ Viewer ▾ ] [Invite as viewer]│
├─────────────────────────────────────────────────────────────────────┤
│ the invite result (§3.3), only after an invite                      │
├─────────────────────────────────────────────────────────────────────┤
│ (AN) Alex N. · you                                  (Owner) Manage  │
│      alex@acme.io                                                   │
│ (MK) Mira K.                                       (Editor) Manage  │
│      mira@acme.io                                                   │
│ (J)  jonas@acme.io                       (Viewer · invited) Manage  │
│      Invited Dec 13 · expires Dec 20                                │
└─────────────────────────────────────────────────────────────────────┘
```

### 3.2 Inviting

| Part         | Spec                                                                                                                                                                                                                                                                                                       |
| ------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Email**    | the board's field: `type="email"`, placeholder "name@company.com", visually hidden label "Email address to invite", `autocomplete="off"`, `spellcheck="false"`, `maxlength="254"`                                                                                                                          |
| **Role**     | **new:** a native `<select>` between the field and the button: Viewer (default), Editor, Owner. `h-field`, padding `0 10`, radius `9`, 1px `border.field`, `bg.canvas`, 14px, width `--width-invite-role: 112px`. Visible label? No: its accessible name is "Role for the invite", and the button reads it |
| **Button**   | the board's primary button. Its label follows the select: "Invite as viewer", "Invite as editor", "Invite as owner"                                                                                                                                                                                        |
| **Wrapping** | `flex-wrap`, gap `8`, the field `min-width: 220px` as on the board. Below 480px the field takes the row and the select and button share the next one                                                                                                                                                       |

The board has only "Invite as viewer". With no role choice, the only way to bring in an editor would be to invite a viewer and promote them after they join, and a pending invite's role can't be changed (ADR-0038 §3). The select keeps the board's default and its button, and is a canvas deviation (§10).

- **Checked before sending:** trimmed and lower-cased. Empty: "Enter an email address." No `@`, or more than one: "Enter an email address like name@company.com." Under the row in 12.5px `status.danger`, linked to the field. No other format check: the hub decides (ADR-0038 §2), so IDN addresses such as `jürgen@bücher.de` pass.
- **Sending:** the button reads "Inviting…", `aria-disabled`, and the field is `readOnly`.
- **Enter** in the field invites.

### 3.3 The invite result

A panel between the header and the rows, as the CI token panel sits in its card: padding `16 20`, a 1px `border.row` bottom edge, `bg.canvas`, `rise` on open.

```text
  ✓ Invite for jonas@acme.io created
  We emailed the link to jonas@acme.io. You can also copy it and send it yourself.

  ┌──────────────────────────────────────────────────────────────┐
  │ https://hub.acme.internal/invite#kpl_inv_9c1e…          [⧉]  │
  └──────────────────────────────────────────────────────────────┘
  It works once, until Dec 20. Anyone who has it can join as a viewer.

                                                         [ Done ]
```

| Part           | Spec                                                                                                                                                                          |
| -------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Heading**    | `h3` "Invite for **jonas@acme.io** created", 14px weight 600, the email in `<bdi>`. ✓ in `accent.fg`, `aria-hidden`. `tabIndex={-1}`, takes focus                             |
| **Email line** | 13px `text.secondary`, `mt-4`. The copy depends on `emailed` and `emailError` (below)                                                                                         |
| **Link box**   | the CI token panel's secret box: mono 12.5px, `break-all`, `select-all`, never shortened. `CopyButton` "Copy invite link". Copying shows ✓ and announces "Invite link copied" |
| **Note**       | 12.5px `text.muted`, `mt-10`: "It works once, until Dec 20. Anyone who has it can join as a viewer." The date is `expiresAt`, with the year outside the current one           |
| **Done**       | secondary, right-aligned, `mt-14`. Closes the panel and focuses the email field                                                                                               |

| `emailed`, `emailError`   | Email line                                                                                                  | Tone             |
| ------------------------- | ----------------------------------------------------------------------------------------------------------- | ---------------- |
| `true`                    | "We emailed the link to jonas@acme.io. You can also copy it and send it yourself."                          | `text.secondary` |
| `false`, `not_configured` | "Email isn't set up on this hub, so nothing was sent. Copy the link and send it to jonas@acme.io yourself." | `text.secondary` |
| `false`, `refused`        | "The mail server refused the message. Copy the link and send it to jonas@acme.io yourself."                 | `status.warning` |
| `false`, `unreachable`    | "Couldn't reach the mail server. Copy the link and send it to jonas@acme.io yourself."                      | `status.warning` |

- **The link is a secret shown once,** as a CI token is ([`dashboard-settings-ci-token.md`](dashboard-settings-ci-token.md) §2.3): only in the panel's React state, never in the query cache, a URL, storage or a log. Esc does nothing; Done is the only way to close it. Leaving the page drops it. If it's lost, the owner invites the same address again, which replaces the old invite.
- **A second invite while the panel is open** replaces the panel with the new result.
- **The pending row** for the invite appears in the list at once, from the `members` topic.
- **A sign-in reset** (§3.5) opens the same panel with: heading "New sign-in link for **Mira K.**", the same email line, and the note "It works once, until Dec 20. Mira's old token and sessions have stopped working."

**Errors,** under the invite row, `role="alert"`, the field keeping its value:

| Cause                  | Message                                                                                                    |
| ---------------------- | ---------------------------------------------------------------------------------------------------------- |
| `409 member_exists`    | "mira@acme.io is already a member." Focus stays in the field                                               |
| `422 members_invalid`  | the problem's message for `/email`, else "The hub didn't accept this address."                             |
| `409 single_user_hub`  | can't happen from this page (§1.1). If it does: "This hub runs for one person, so it can't invite anyone." |
| `403 forbidden`        | §6.4                                                                                                       |
| network, anything else | "Couldn't reach the hub. Try again." / "Couldn't invite: {message}"                                        |

### 3.4 Rows

The board's row: padding `12 20`, a 1px `border.divider` top edge, gap `12`, the 32px avatar (`border.control` fill, 12px weight 600), the name over the email (14px `text.primary`, 12.5px `text.subtle`), and the role badge on the right.

| Part           | Spec                                                                                                                                                                                                                                |
| -------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Initials**   | the name split on spaces and dots, the first letter of the first two parts, upper-cased ("Mira K." → "MK", "mira" → "M"). The first character must be a letter (`\p{L}`), else "#". Shared with the sidebar footer, in one function |
| **Name**       | `<bdi>`, `overflow-wrap: anywhere`. Up to 80 characters wrap to a second line rather than truncate: names are how people find each other. Your own row adds " · you" in `text.subtle`                                               |
| **Email**      | `<bdi>`, `overflow-wrap: anywhere`, as stored (lower-case, Unicode for IDN)                                                                                                                                                         |
| **Role badge** | as on the board: 12.5px, padding `3 10`, radius `pill`, 1px border. Owner: `accent.fg` text, `accent.default` at `opacity.55` border. Editor and Viewer: `text.secondary`, `border.tag`. Text "Owner", "Editor", "Viewer"           |
| **Manage**     | owners only (§6): a text button after the badge, gap `12`, 12px `text.muted`, `text.primary` on hover, `aria-expanded`, `aria-controls` the manage row. Named "Manage Mira K."                                                      |

**Pending invites** follow the members, newest first:

- **Avatar:** the email's first letter, by the same rule.
- **First line:** the email, in 14px `text.primary`. An invite has no name yet.
- **Second line:** "Invited Dec 13 · expires Dec 20" in 12.5px `text.subtle`.
- **Badge:** "Viewer · invited", as on the board, in `text.muted` with a dashed `border.tag`, so it reads as not yet a member.
- **Expired while the page is open** (`expiresAt` has passed by the page's clock): the badge reads "Viewer · expired" in `text.subtle`, and the second line "Invite expired Dec 20". The next refetch drops it, since the hub lists pending invites only (ADR-0038 §3). Manage offers Invite again.
- **A sign-in reset in progress** shows on the member's own row, not as an invite: the second line becomes "mira@acme.io · new sign-in link sent, expires Dec 20".

**Order:** as the API sends it: owners first, then by name; then the invites.

### 3.5 The manage row

Opens under its row, as the token table's `ConfirmRow` does: padding `12 20 16 64` (lined up with the name), `bg.canvas`, a 1px `border.divider` top edge. One open at a time; opening another closes it.

**For a member:**

```text
  Role [ Editor ▾ ] [Change role]
  ─────────────────────────────────────────────────────────────────
  [Reset sign-in]  Ends their sessions and makes a new sign-in link.
                   Use it when they've lost their token.
  [Remove]         They lose access at once. The audit log keeps their entries.
```

| Control           | Spec                                                                                                                                                                                                                                                           |
| ----------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Role**          | a visible `<label>` "Role" and the invite row's select, set to the current role. Change role is secondary. With the current role chosen, pressing it shows "Mira K. is already an editor." in `text.muted` and sends nothing                                   |
| **Reset sign-in** | secondary. Asks first, in the row: "Reset Mira K.'s sign-in? Their token and sessions stop working now, and you'll get a new link to send them." [Cancel] [Reset sign-in]. Then §3.3's panel                                                                   |
| **Remove**        | the danger-outline button (Revoke's). Asks first: "Remove Mira K. from hub.local? Their token and sessions stop working now. The audit log keeps what they did." [Cancel] [Remove]. Removing yourself: "Remove yourself from hub.local? You'll be signed out." |

- **Changing your own role** below owner asks first: "Make yourself an editor? You won't be able to manage members or settings any more." [Cancel] [Change role]. Afterwards the page's controls follow the new role at once (§6.5).
- **Done:** the row closes, focus goes to the member's Manage button (or, after Remove, to the next row's Manage, else the email field). The live region says "Mira K. is now an editor", "Mira K.'s sign-in was reset" or "Mira K. was removed".
- **`409 last_owner`:** in the row, `role="alert"`: "Alex N. is the only owner. Make someone else an owner first." The select goes back to Owner.
- **`404 member_not_found`:** "Mira K. isn't a member any more." The list refetches and the row closes.
- **Busy:** the pressed button reads "Changing…", "Resetting…" or "Removing…", `aria-disabled`; the row's other controls are `aria-disabled` too.
- **Esc** closes the row (or its question) when nothing is in flight, and focus goes back to Manage.

**For an invite:** "Invite again" (secondary: sends `POST /api/v1/invites` with the same email and role, which replaces it, then §3.3) and "Withdraw invite" (danger-outline, asks: "Withdraw the invite for jonas@acme.io? The link stops working now." [Cancel] [Withdraw]). `204` is success even when the invite was already used or expired; the list refetches.

### 3.6 States

| State                      | What shows                                                                                                                                                                                                                                                         |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Loading**                | the header with its invite row at once; `LoadingRows` with 3 rows in place of the list after 300 ms                                                                                                                                                                |
| **Error**                  | the header, then in place of the rows: "Couldn't load the members." in 13px `text.primary`, the message in 12.5px `text.muted`, and Retry                                                                                                                          |
| **No members, no invites** | one row, padding `20`, 13px `text.muted`: "No one has joined yet. Invite the first owner, usually yourself: you'll sign in with your own token from then on, and keep the operator token for emergencies." Only the operator sees it, since any member is a member |
| **Only invites**           | the invites, and above them the line above in `text.subtle`, shortened to "No one has joined yet."                                                                                                                                                                 |
| **Many members**           | the list grows with the page. No paging or search: a team hub has tens of people, not thousands                                                                                                                                                                    |

## 4. Settings › Notifications

### 4.1 Layout

The board is one list of five switches. ADR-0038 §6 has two kinds and three channels, so the card becomes a channel list and a small matrix. The header, the row style and the switch are the board's.

```text
┌ Notifications ──────────────────────────────────────────────────────┐
│ Choose where alerts go and what each channel sends. Email goes to   │
│ every owner and editor.                                             │
├─────────────────────────────────────────────────────────────────────┤
│ Email                                                         [●  ] │
│ To 3 owners and editors, from koopla@acme.io                        │
├─────────────────────────────────────────────────────────────────────┤
│ Slack                                                         [  ●] │
│ ● Sending to https://hooks.slack.com/… · Change URL                 │
├─────────────────────────────────────────────────────────────────────┤
│ Webhook                                                       [●  ] │
│ Off. Signed like the audit webhook, with koopla:notifications.      │
├─────────────────────────────────────────────────────────────────────┤
│ WHAT TO SEND                          EMAIL    SLACK    WEBHOOK     │
│ A contract breaks                      [✓]      [✓]      [ ]        │
│ An app publishes a contract that                                    │
│ breaks a rule. The hub pauses it.                                   │
│ A rule keeps failing                   [✓]      [ ]      [ ]        │
│ More than 5 failed calls in 10 minutes                              │
└─────────────────────────────────────────────────────────────────────┘
```

- **Header line** (13px `text.muted`, as on the board): "Choose where alerts go and what each channel sends. Email goes to every owner and editor." The board's line ("…and to your webhook if one is set") describes one list with one destination, which no longer holds.
- **Channel rows:** the board's row (padding `14 20`, `border.divider` top edge, gap `16`): the channel's name in 14px, the status line under it in 12.5px `text.subtle`, the switch on the right.
- **The switch** is the audit webhook's: `role="switch"`, `aria-checked`, named "Send notifications by email", "…to Slack", "…to a webhook".
- **The matrix:** a `<table>` with a caption "What each channel sends", visually hidden. Its header row uses the board's column-label style (mono 11.5px, `text.subtle`, capitals by `text-transform`). Each kind's row has the board's title and subline, then one native checkbox per channel (`accent-color: accent.default`, 16px, in a 24px target). Each checkbox is named "Email: a contract breaks" and so on.

| Kind             | Title (board)        | Subline                                                              |
| ---------------- | -------------------- | -------------------------------------------------------------------- |
| `contract_broke` | A contract breaks    | "An app publishes a contract that breaks a rule. The hub pauses it." |
| `rule_failing`   | A rule keeps failing | "More than 5 failed calls in 10 minutes", as on the board            |

- **Not built:** the board's "An app goes offline", "Weekly summary" and "Hub updates" rows (ADR-0038 §6).
- **Below `wide`,** the matrix keeps its table: three 64px columns fit at 320px beside a wrapping title. Nothing scrolls sideways.

### 4.2 Each channel's status line

| Channel, state                                    | Line                                                                                                                                                         |
| ------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Email, SMTP not set up (`email.configured` false) | "Not set up. Start koopla-hub with KOOPLA_SMTP_URL and KOOPLA_SMTP_FROM to send email." The variables in mono. **The switch is not shown**: it can't turn on |
| Email, off                                        | "Off. Would go to 3 owners and editors, from koopla@acme.io."                                                                                                |
| Email, on                                         | "To 3 owners and editors, from koopla@acme.io." The count is current members with those roles. With none: "On, but no owner or editor has joined yet."       |
| Slack or webhook, never set                       | "Off. Turn it on to add a Slack incoming webhook URL." / "…to add a URL."                                                                                    |
| Slack or webhook, off, a URL saved                | "Off. Sends to https://hooks.slack.com/… when on." · Change URL                                                                                              |
| any, on, `live` or no delivery yet                | a still `accent.fg` dot, then "Sending to https://hooks.slack.com/…" · Change URL. Email: the email line above                                               |
| any, on, `failing`                                | a `status.danger` dot and "Last alert couldn't be delivered: {why}", in `status.danger`. The hub keeps retrying for 24 hours                                 |
| Webhook, any                                      | a second line: "Signed like the audit webhook, with the endpoint id koopla:notifications." The id in mono                                                    |

- **{why}** for `lastError` reuses [`dashboard-audit.md`](dashboard-audit.md) §6's table (`unreachable`, `timeout`, `http_status`, `url_not_allowed`), plus `not_configured` "this hub can't send by this channel any more" and `mail_refused` "the mail server refused it".
- **The origin** is shown as the API sends it, ending "/…", so it's clear the path was left out. The URL itself is never read back (ADR-0038 §6).
- **Colour is never alone:** the dot always has words beside it.

### 4.3 Turning a channel on, and its URL

Slack and the webhook follow the audit webhook's flow ([`dashboard-audit.md`](dashboard-audit.md) §6, "Turning it on and off"), with these differences:

- **The field** appears under the channel row: label "Slack incoming webhook URL" or "Webhook URL", placeholder "https://hooks.slack.com/services/…" or "https://alerts.example.com/koopla". The start button reads "Start sending".
- **Saved URLs are never shown.** Change URL opens the field empty, with "Paste a new URL. The current one stays until you save." under it. Save and Cancel as in the audit flow.
- **Checked before sending:** Slack needs `https://` ("Slack URLs start with https://."); the webhook takes `http://` or `https://`, with the audit flow's plain-http note.
- **Email** has no field. Its switch sends `{ enabled, kinds }` at once.

### 4.4 Saving

There is no Save button, as on the board. Every switch and checkbox sends `PUT /api/v1/notifications/{channel}` with that channel's full `{ enabled, kinds }` at once.

- **While a channel's save is in flight,** its switch and its column's checkboxes are `aria-disabled` and keep their new look. Another channel stays usable.
- **Saved:** the live region says "Slack: on, sends contract breaks". No visual "✓ Saved": the control shows its new state.
- **Failed:** the control goes back, and under the channel's row, `role="alert"`: "Couldn't save Slack. {the problem's title}". `409 email_not_configured` reads "Email isn't set up on this hub." and turns the row into the "Not set up" line.
- **A channel on with no kinds** is allowed and sends nothing. Its status line adds " · sends nothing: tick a kind below" in `status.warning`.

### 4.5 Loading and errors

- **Loading:** the header at once, then after 300 ms three skeleton rows and the matrix's frame with empty cells.
- **Error:** in place of the rows, "Couldn't load the notifications." with the message and Retry, as in §3.6.

## 5. The `/invite` page

No board draws this. It is the page an invite link opens (ADR-0038 §3). It follows [`dashboard-oauth-result.md`](dashboard-oauth-result.md)'s frame: outside the shell and the sign-in gate, the `Logo` in a `<header>`, one column `--width-sign-in` (480px) wide, centred, padding `120 24 48`, `bg.canvas`, the stored or system theme.

### 5.1 What it reads

- **Only the fragment.** On load it reads `#kpl_inv_…`, removes the fragment with `history.replaceState`, and keeps the secret in memory. It never puts it in storage, a URL or a log.
- **It calls nothing until the person presses Join.** It can't know the hub's name or the role: `/api/v1/hub` needs a session.
- **A fragment that isn't `kpl_inv_` followed by 64 lowercase hex characters,** or none, goes straight to the "incomplete link" state.
- **A reload after the fragment was removed** also lands on "incomplete link". The invite hasn't been used, so opening the link from the email again works.

### 5.2 Joining

```text
  ◎◎ koopla

  You're invited to a Koopla hub                         (h1, 24px)
  Koopla connects apps by rules kept in git. Join to see this hub's
  apps, rules and events.

  Your name
  [ Jonas B.                                        ]
  Shown to the other people on this hub. You can leave it empty.

                                                  [ Join the hub ]
```

| Part        | Spec                                                                                                                                                                                                                                                                          |
| ----------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Heading** | `h1`, 24px weight 600, `tracking--25`                                                                                                                                                                                                                                         |
| **Body**    | 14px `text.secondary`, `mt-12`                                                                                                                                                                                                                                                |
| **Form**    | the sign-in section (`dashboard-sign-in.md` §3): 1px `border.default`, radius `16`, `bg.surface`, padding `22`, gap `18`, `mt-24`                                                                                                                                             |
| **Name**    | a visible label "Your name", the Settings field, `maxlength="80"`, `autocomplete="name"`, `autoFocus`. Help in 12.5px `text.subtle`. Trimmed; empty sends no `name` and the hub uses the email's local part. A control character: "Use letters, digits and punctuation only." |
| **Join**    | the primary button, "Join the hub"; "Joining…" with `aria-disabled` while in flight. Enter in the field joins                                                                                                                                                                 |

- **A sign-in reset** uses the same link, and the hub keeps the member's name. The page can't tell the two apart before Join, so the name field is there for both, and the help line covers it: "You can leave it empty."

### 5.3 Joined: the token, once

```text
  ✓ You're in, Jonas B.                                  (h1, 24px)
  You're a viewer on this hub. You're signed in to the dashboard in
  this browser.

  Your token
  ┌──────────────────────────────────────────────────────────────┐
  │ kpl_mem_3a7f…  (all 72 characters)                      [⧉]  │
  └──────────────────────────────────────────────────────────────┘
  Copy it now and keep it in your password manager. It's shown only
  this once. Sign in with it in another browser, or use it with the
  koopla CLI as KOOPLA_OPERATOR_TOKEN.

                                            [ Open the dashboard ]
```

- **Heading:** "You're in, {name}". ✓ in `accent.fg`, `aria-hidden`. The h1 takes focus, so a screen reader reads it.
- **Role line:** "You're a viewer on this hub." / "an editor" / "an owner", from `member.role`, then "You're signed in to the dashboard in this browser."
- **The token box:** the CI token panel's secret box, `CopyButton` "Copy token", described by the warning. The live region says "Token copied".
- **The warning:** 13px `text.secondary`. `KOOPLA_OPERATOR_TOKEN` in mono: the CLI reads that variable for any token (ADR-0038 §1), and the CLI's wording is a follow-up there.
- **Open the dashboard:** a primary-styled link to `/`. It's a link, not a button, so it can open in a new tab while the token is still on screen.
- **The token lives only in this page's state.** Esc does nothing. There is no "leave the page?" prompt: a lost token is one reset away, and the warning says it's shown once.

### 5.4 Errors

The form stays for errors a retry can fix; the others replace it with a heading and a line.

| Cause                    | Document title              | Shows                                                                                                                                                       |
| ------------------------ | --------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| no or malformed fragment | "Invite · Koopla"           | h1 "This invite link is incomplete". "Open the link from your invite again, and check you copied all of it. It ends with a long run of letters and digits." |
| `400 invite_invalid`     | "Invite · Koopla"           | h1 "This invite link doesn't work". "Check you copied all of it, or ask an owner of the hub for a new one."                                                 |
| `410 invite_expired`     | "Invite expired · Koopla"   | h1 "This invite has expired". "Invites last 7 days. Ask an owner of the hub to invite you again."                                                           |
| `410 invite_used`        | "Invite used · Koopla"      | h1 "This invite has already been used". "If you joined with it, sign in with your token. If you didn't, tell an owner of the hub." "sign in" links to `/`   |
| `410 invite_revoked`     | "Invite withdrawn · Koopla" | h1 "This invite was withdrawn". "Ask an owner of the hub for a new one."                                                                                    |
| `422 members_invalid`    | unchanged                   | under the name field, `role="alert"`: the problem's message for `/name`, else "The hub didn't accept this name."                                            |
| network                  | unchanged                   | under the button, `role="alert"`: "Couldn't reach the hub. Try again."                                                                                      |
| anything else            | unchanged                   | "Couldn't join: {message}. Try again."                                                                                                                      |

- **Document titles:** "Join a hub · Koopla" while joining, "Joined · Koopla" after.
- **Nothing on the page names the hub, the inviter or the email.** Anyone can craft a link to this page, so it says only what the hub's answer says.

### 5.5 Keyboard and WCAG

- Tab order: name, Join; then, after joining, Copy token, Open the dashboard.
- Errors use `role="alert"` and `aria-describedby`; the field gets `aria-invalid`.
- Contrast pairs are those `design/test/themes.test.ts` already checks. Reflow at 320px: one column, the token wraps with `break-all`.

## 6. Role-aware controls on every page

`you` comes from `["hub"]` (ADR-0038 §8), and `can(role)` says whether the person has at least that role. The hub checks every change; the dashboard only keeps people from pressing what will fail.

### 6.1 The rule: hide what changes, show what reads

- **Controls that start a change are not rendered** for a role that can't make it. No disabled buttons with tooltips: they can't be focused, a screen reader skips or half-reads them, and the ADR's test asks that a viewer's Rules page has _no_ change controls.
- **Everything a role can read stays,** in the same layout. Hiding a control never moves the content around it; the space it took closes up.
- **One note per page says why,** so no one hunts for a missing button (§6.3).
- **A form whose values are the content** (General, Notifications) shows its values read-only instead of hiding them (§6.2).

### 6.2 What each role sees

| Page                              | Viewer sees in place of the controls                                                                                                                                                                                                                                 | Editor               |
| --------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------- |
| **Overview**                      | no Replay on failed lines                                                                                                                                                                                                                                            | everything           |
| **Apps**                          | no "Pair an app" button. The empty-hub state reads "No apps yet. An editor or owner can pair one in Settings." with no panel                                                                                                                                         | everything           |
| **Rules**                         | no "+ New rule", "✎ Edit rule", "✎ Edit draft", "❚❚ Pause rule", "▶ Resume rule", pin picker or Unpin, and no draft bar's Discard. "Deploy from git" stays: it only explains how rules get to the hub. The Mapping and Test run tabs still show their preview (§6.6) | everything           |
| **Events**                        | no "↻ Replay now" or "↻ Replay with the current rule", no replay bar or dialog                                                                                                                                                                                       | everything           |
| **Contracts**                     | no pin picker, Undo or Unpin in the rules section. The rest of the page reads as before                                                                                                                                                                              | everything           |
| **Audit log**                     | no "Stream to a webhook" card: its URL is owner-only, even to read (ADR-0038 §4). "This week" stays                                                                                                                                                                  | the same as a viewer |
| **Settings › General**            | the values as text: the name in 14px `text.primary`, the retention as "30 days". No Save row                                                                                                                                                                         | the same as a viewer |
| **Settings › Pairing and tokens** | no "Create pairing code" (the code field shows "KPL-•••-•••" as on the board), no "Create CI token", no Revoke, no "Set bearer token" or "Sign in with OAuth". The token table and credential lines stay                                                             | everything           |
| **Settings › Members**            | no invite row (the header is the h2 alone), no Manage                                                                                                                                                                                                                | the same as a viewer |
| **Settings › Notifications**      | each switch becomes "On" or "Off" in 12.5px `text.secondary` at the row's right; each checkbox becomes ✓ (`accent.fg`, with the sr-only word "sends") or – (`text.subtle`, "doesn't send"). No Change URL                                                            | the same as a viewer |

The operator sees everything, as an owner.

### 6.3 The note

One line under the page header's subtitle, on each page where something is hidden, and at the top of each Settings section where the role can't change anything:

| Where                                                 | Copy                                                                                        |
| ----------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| any page, viewer                                      | "You're a viewer: you can see everything but not change it. An owner can change your role." |
| Settings › General, Members, Notifications, non-owner | "Only owners can change these. You're an editor." (or "a viewer")                           |
| Audit log, non-owner                                  | none: the webhook card is simply absent, and the log doesn't depend on it                   |

- **Style:** 12.5px `text.subtle`, `mt-6`, with the `info` icon (14px, `aria-hidden`) before it, gap `6`. Not a banner: it's a fact about the person, not a problem.
- **It's in the page's first heading's region,** so a screen reader user meets it before the content. Not a live region: it doesn't announce on load.

### 6.4 How a `403` reads

A `403 forbidden` means the role changed since the page last looked (the hub's check is the truth). Every mutation's error handling gets one case for it, before its generic one:

- **The message,** where that control shows its errors: "Only editors and owners can do this. Your role is now viewer." or "Only owners can do this. Your role is now editor." The needed role comes from the problem's `role`; the current one from a refetch of `["hub"]`.
- **Then `["hub"]` is invalidated,** so the page re-renders for the new role (§6.5) and the control goes away. The message stays in the live region, so the person learns why.
- **A `403` on a read** (only the audit webhook, for a non-owner who got there before `you` loaded): the card is hidden, as in §6.2.

### 6.5 When the role changes during a visit

- The `members` topic also invalidates `["hub"]`, so a role change reaches the person's open dashboard within a second.
- **A control the person is using** (an open manage row, an edit in progress on Rules, an open replay dialog) disappears with the rest. Rules' edit mode keeps nothing unsaved: an editor demoted mid-edit loses the edit. That's acceptable: it's rare, and the alternative is a form that can't be saved. The live region says "Your role is now viewer. Editing was closed."
- **Removal** ends the session: the next request gets `401`, and the shell shows sign-in with the "session ended" notice (§7).

### 6.6 The rule preview for viewers

The Rules page's Mapping tab (SAMPLE, TYPE) and Test run tab are rule previews (`POST /api/v1/rules/preview`, ADR-0026 §4). They are how anyone reads what a rule does with a real event. A preview stores nothing and calls no app.

ADR-0038 §4 puts previews with the editor's routes, as "dry runs". **This spec asks for `Rules.Preview` to be a viewer route,** listed with the public and personal routes as the one named exception to "every route except `GET` needs an editor". Without it, a viewer's Mapping tab loses SAMPLE and TYPE and Test run has nothing to show, which leaves them a rule's YAML and little else. Rule plans and replay plans stay editor-only: they prepare a change. The build amends ADR-0038 §4's table and its "Dry runs" bullet in the same PR as the role swap (ADR-0038 §13, step 3).

## 7. The sign-in screen's copy

[`dashboard-sign-in.md`](dashboard-sign-in.md) §3 and §4 stay as they are, except for these strings. The field accepts a member token (`kpl_mem_` and 64 lowercase hex characters) or the operator token.

| Where                | Was                                                                          | Now                                                                                                                                                                                           |
| -------------------- | ---------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Subtitle             | "Paste the operator token to open this hub's dashboard."                     | "Paste your token to open this hub's dashboard."                                                                                                                                              |
| Label                | "Operator token"                                                             | "Token"                                                                                                                                                                                       |
| Placeholder          | "kpl_op_…"                                                                   | "kpl_mem_…"                                                                                                                                                                                   |
| Help line            | "koopla-hub printed it in its terminal the first time it started."           | "Your invite showed your token once. On a hub without members, use the operator token koopla-hub printed when it first started."                                                              |
| Lost-token note      | "Lost it? Run `koopla-hub --reset-operator-token` …"                         | "Lost your token? Ask an owner of this hub for a new sign-in link. Lost the operator token? Run `koopla-hub --reset-operator-token` on the hub's machine, with the same `--db` the hub uses." |
| Empty                | "Paste the operator token first."                                            | "Paste your token first."                                                                                                                                                                     |
| App token            | "That's an app token. Sign in with the operator token, …"                    | "That's an app token. Sign in with your own token, which starts with kpl_mem_."                                                                                                               |
| Invite (`kpl_inv_`)  | —                                                                            | "That's an invite, not a token. Open the invite link to join the hub."                                                                                                                        |
| Malformed            | "That isn't an operator token. …"                                            | "That isn't a sign-in token. Yours starts with kpl_mem_, the operator's with kpl_op_, then 64 letters and digits."                                                                            |
| `401`                | "The hub didn't accept this token. If the token was reset, use the new one." | "The hub didn't accept this token. If an owner reset your sign-in, open the new link they sent you."                                                                                          |
| Session-ended notice | "Your session ended or the operator token was reset."                        | "Your session ended, or your sign-in was reset or removed."                                                                                                                                   |

- The input keeps `autocomplete="current-password"`. A password manager is the right home for a member token too.
- Only a well-formed `kpl_mem_` or `kpl_op_` token is sent.

## 8. Notification messages

Every message says what happened, what the hub already did, and where to look. Links use the hub's public URL; without one they are left out and the message still reads. Plain text only in email: no HTML, no images, no tracking. Ids sit as they are, never shortened.

### 8.1 `contract_broke`

**Email subject:** `[hub.local] budget v3.1.0 breaks 2 rules`

**Email body:**

```text
budget published contract v3.1.0 (it was v3.0.2). It breaks 2 rules,
so the hub paused them:

  invoice-to-budget
  sync-rows

Calls to these rules wait until budget's contract works with them
again, or someone pins them to v3.0.2. Nothing is lost.

4 breaking changes:
https://hub.acme.internal/contracts/budget?from=3.0.2&only=breaking

--
Koopla on hub.local. You get this because you're an owner or editor.
Owners choose what's sent in Settings › Notifications:
https://hub.acme.internal/settings/notifications
```

- Up to 10 paused rules, then "and 3 more". "1 rule" / "it" in the singular: "It breaks 1 rule, so the hub paused it:".
- A first contract has no "(it was …)" and no pin sentence.
- Every rule id is on its own line so it can be copied whole.

**Slack:** `text` (also the notification preview) is "budget v3.1.0 breaks 2 rules. The hub paused them." `blocks`: one section, `*budget* published contract *v3.1.0* (it was v3.0.2). It breaks 2 rules, so the hub paused them: \`invoice-to-budget\`, \`sync-rows\`.`, then a context line "hub.local · <link|4 breaking changes>". No buttons: they need a Slack app.

### 8.2 `rule_failing`

**Email subject:** `[hub.local] invoice-to-budget keeps failing: 6 failed calls in 10 minutes`

**Email body:**

```text
The rule invoice-to-budget failed 6 calls to budget.add_row in the
last 10 minutes. The last one: schema mismatch.

The hub keeps retrying each call as its rule says. You won't get
another alert for this rule for an hour.

See the failed calls:
https://hub.acme.internal/events?rule=invoice-to-budget&status=problems

--
(the same footer)
```

- **The last one's words** come from `outcome`, as Events writes them ([`dashboard-events.md`](dashboard-events.md) §1): "schema mismatch", "timeout", "unreachable" and the rest.

**Slack:** `text` "invoice-to-budget keeps failing: 6 failed calls in 10 minutes." Section: `*invoice-to-budget* failed 6 calls to \`budget.add_row\` in the last 10 minutes. The last one: schema mismatch.` Context: "hub.local · <link|See the failed calls>".

### 8.3 Webhook

The webhook gets data, not prose: the `NotificationMessage` in `spec/` with `type` `notification.contract_broke` or `notification.rule_failing`. Its `data` carries the fields in ADR-0038 §6, plus `hub` (the name) and `url` (the same link as the email's, or `null`). No copy to write.

### 8.4 The invite email

**Subject:** `You're invited to hub.local on Koopla`

```text
Alex N. invited you to hub.local as a viewer.

Koopla connects apps by rules kept in git. Open this link to join.
It works once, until Dec 20:

https://hub.acme.internal/invite#kpl_inv_…

If you didn't expect this, you can ignore it.

--
Koopla on hub.local
```

- The inviter is the member's name, or "The operator of hub.local".
- A sign-in reset: subject `Your new sign-in link for hub.local`, body "Alex N. reset your sign-in to hub.local. Your old token has stopped working. Open this link to get a new one. It works once, until Dec 20:".

## 9. Keyboard and WCAG 2.1 AA, across the sections

- **Tab order** follows the DOM, which follows the board top to bottom. Panels that open (the invite result, a manage row) sit right after the control that opened them.
- **Focus:** §3.3, §3.5 and §5 name where it goes. A panel's heading takes focus when it opens; closing returns focus to what opened it.
- **Nothing is modal,** so nothing traps focus.
- **Labels:** every field has a visible label except the board's invite field and role select, which have accessible names (1.3.1, 3.3.2). Checkboxes in the matrix are named by channel and kind.
- **Errors** are words, linked with `aria-describedby`, with `aria-invalid` on the field (3.3.1), and say how to fix them (3.3.3).
- **Status messages** (4.1.3): saves, copies and role changes go through the section's polite region; errors use `role="alert"`.
- **Contrast:** every pair here is one `design/test/themes.test.ts` already checks in both themes: `text.primary`, `text.secondary`, `text.muted` and `text.subtle` on `bg.surface` and `bg.canvas`; `accent.fg`, `status.danger` and `status.warning` on both; `text.on-accent` on `accent.default`. The switch follows the audit webhook's off-state ring for 1.4.11. The dashed invited badge's `border.tag` is decoration: its words carry the state.
- **Targets:** at least 24×24 for every control, as the rest of Settings.
- **Reflow** (1.4.10) at 320px: Settings' columns stack, the invite row wraps (§3.2), the matrix fits (§4.1), and nothing scrolls sideways.
- **Motion:** `rise` and the switch's spring are off under `prefers-reduced-motion`.

## 10. Canvas deviations

The build adds these to "Known issues in the canvas" in `design/README.md`, beside ADR-0038 §11's list:

- **General:** "Default retries" and the auto-pause toggle aren't built. Public URL is read-only, with its help line. The retention select warns when lowered.
- **Members:** a role select beside "Invite as viewer", whose label follows it; the invite result panel; Manage and its row; the pending invite's second line and dashed badge; " · you"; the empty state.
- **Notifications:** the offline, weekly summary and hub updates rows aren't built. The five switches become three channel rows and a two-kind matrix, the header line changes, and "A contract breaks" says the hub pauses the rule.
- **Sidebar footer:** a Sign out button, and the docs line kept under the person.
- **No boards:** the `/invite` page, role-aware states and the note, and the read-only views of General and Notifications.

## 11. For the PR

- **Screenshots** at 1440×900 beside each artboard: General; Members with the invite result open and a manage row open; Notifications with Slack on and the webhook failing. Then at 375px wide: Members and Notifications.
- **Without a board:** `/invite` (joining, joined, expired) and a viewer's Rules page with its note, in both themes.
- **Tests:**
  - each state in §2.2, §3.3, §3.5, §3.6, §4.2 and §5.4, with its copy
  - the invite link and the member token are never in the query cache, storage or a URL
  - the `/invite` fragment is removed before any request
  - a viewer's Rules page has no New rule, Edit, Pause, Resume, pin or Discard control (ADR-0038 §12)
  - §6.2's table for each role
  - a `403` reads as §6.4 and refetches `["hub"]`
  - the sign-in copy in §7
  - an axe pass on each section's states and on `/invite`
- **Hub side:** goldens for §8's email and Slack bodies, singular and plural, with and without a public URL.

# CLI: linking the local hub to a team hub (BORG-524)

`koopla daemon link`, `koopla daemon unlink`, the link in `koopla daemon status`, and the team operator's `koopla links code | list | revoke` have no artboard. This spec is their target: the words, the three link states, the prompts, every error and warning, and the JSON. [ADR-0035 §8 and §9](../../docs/adr/0035-team-hub-link-linked-apps-link-credential-and-dropped-links.md#9-the-cli) decide the commands, flags, states and codes. Everything follows [`cli/OUTPUT.md`](../../cli/OUTPUT.md), and reuses the shapes of `koopla pair` ([`cli-pair.md`](cli-pair.md)) and `koopla daemon start | stop | status` (`cli/src/commands/daemon/copy.ts`), so someone who has paired an app already knows how it reads.

Samples are pretty mode shown without ANSI. Styles are named by role: **bold** subject, _dim_ (bright black) detail, green commands, blue URLs. Every sample fits 80 columns except where a URL or a command is printed whole (OUTPUT.md §8). Sample data is made up. `cli/src/commands/daemon/copy.ts` and `cli/src/commands/links/copy.ts` hold every string here.

---

## 1. Words

One name per thing, everywhere: CLI, docs page and audit log.

| Thing                                       | Say                                                       | Never                                   |
| ------------------------------------------- | --------------------------------------------------------- | --------------------------------------- |
| the daemon                                  | **the local hub**, as `daemon start` already does         | daemon, local daemon, laptop hub        |
| the hub it links to                         | **the team hub**; in a sentence, its host: `hub.team.dev` | upstream, remote, parent, server        |
| the connection                              | **the link**; the verb is **link** / **unlink**           | federation, bridge, tunnel, upstream    |
| `ada` in `ada-notes`                        | **the link's name**, or "as ada"                          | prefix, namespace, user                 |
| a local app on the link                     | **shared**; "share notes with hub.team.dev"               | exported, published, exposed, forwarded |
| `ada-notes`                                 | **its name on the team hub**; in a line: `as ada-notes`   | linked id, alias                        |
| the code from `links code`                  | **link code**                                             | invite, pairing code, token             |
| events waiting in the outbox                | **waiting to send**                                       | outbox, queued, buffered                |
| outbox rows the team hub refused (`failed`) | **refused by the team hub**                               | failed, dropped                         |

- **The host** in sentences is the URL's host, with its port when it isn't the scheme's default: `hub.team.dev`, `localhost:7401`. Fields, commands and error titles about the address show the whole URL in blue: `https://hub.team.dev`. Untrusted text rules apply (OUTPUT.md §8).
- **"The local hub"** in prose, never "the daemon", though the commands are `koopla daemon …`. It matches `daemon start`'s "Started the local hub".
- **Relative times** use [`cli-rules.md`](cli-rules.md) §2's words (`just now`, `4 minutes ago`, `3 hours ago`, `41 days ago`). A duration counts the same way: `for 4 minutes`, `for 3 hours`. JSON has the timestamp.

## 2. The three states

The daemon's `GET /api/v1/upstream` gives `state` and `reason` (ADR-0035 §8). The CLI shows each as one status line, then facts. The state's word always appears in the line, so meaning never rests on the glyph or its colour.

| `state`, `reason`     | Glyph (plain word)       | Status line                                                                  |
| --------------------- | ------------------------ | ---------------------------------------------------------------------------- |
| `linked`              | `●` green (`live`)       | `● Linked to hub.team.dev as ada  for 2 hours`                               |
| `reconnecting`        | `○` bright black (`off`) | `○ Reconnecting to hub.team.dev as ada  down for 3 minutes · next try in 8s` |
| `unlinked`, `null`    | `○` bright black (`off`) | `○ Not linked to a team hub`                                                 |
| `unlinked`, `revoked` | `!` yellow (`warn`)      | `! hub.team.dev revoked this link  as ada · 2 hours ago`                     |

- **`reconnecting` is `○`, not `↻`:** `↻` is progress on stderr (OUTPUT.md §1), and this is a state on stdout. The link is down, so it takes the offline glyph; the word "Reconnecting" says it retries on its own.
- **`revoked` is the one state that needs the person:** the local hub won't retry a refused credential. It is a warning, `W-LINK-REVOKED` (§6.1), with a fix line. This code is added to ADR-0035 §9's table in this PR.
- **"for 2 hours"** is now minus `since`. **"down for 3 minutes"** is also from `since`, which the daemon sets when the state became `reconnecting`. **"next try in 8s"** is `retryAt` minus now, in OUTPUT.md §8's durations; `trying now` when it's in the past.
- **`reconnecting` with the team hub reachable but a session down** reads the same: from the developer's side the link is down for that app. §3's app rows say which.
- **The revoked state needs `hub`, `link` and `since` after the secret is deleted.** The daemon keeps them in the state it reports (not the secret), until the next link or unlink. If they're missing, the line reads `! The team hub revoked this link`.

### 2.1 What the daemon writes in `error`

`reconnecting`'s `error` is shown under the status line as the `why` field (§3). The daemon writes it in these words, so every client says the same thing. Its `code` is for machines.

| Cause                                    | `error.detail`                                                        |
| ---------------------------------------- | --------------------------------------------------------------------- |
| nothing answers, DNS, refused            | `Can't reach hub.team.dev: connection refused` (or `no such host`)    |
| TLS                                      | `Can't reach hub.team.dev: its certificate isn't valid for this name` |
| no answer in time                        | `Can't reach hub.team.dev: no answer in 10s`                          |
| a `5xx`                                  | `hub.team.dev answered 503`                                           |
| the team hub closed sessions with `1001` | `hub.team.dev is restarting`                                          |
| a session missed its pong (ADR-0031)     | `The session for notes stopped answering`                             |

## 3. `koopla daemon status`: the link block

The link block goes after the local hub's facts and before the Next block, separated by a blank line. It is printed only while the local hub runs: a stopped hub can't be asked, so `daemon status` stays as it is, and JSON's `link` is `null`. A local hub too old to have `/api/v1/upstream` (`404`) also gives no block and `link: null`.

### 3.1 Linked

```text
● The local hub is running · koopla-hub 0.2.0 · pid 4242

    url     http://localhost:7400
    login   starts it · LaunchAgent dev.koopla.hub
    home    ~/Library/Application Support/Koopla
    log     ~/Library/Application Support/Koopla/hub.log
    token   ~/Library/Application Support/Koopla/operator-token

● Linked to hub.team.dev as ada  for 2 hours

    team hub   https://hub.team.dev
    outbox     nothing waiting to send

  Shared apps
    ● notes          as ada-notes
    ○ budget-sync    as ada-budget-sync · closed here, calls held

┃ Next
┃ 1  Pair an app                     koopla pair
┃ 2  Sign in with the token file     http://localhost:7400
```

- **The status line** at column 0, as the local hub's. The key-value block (OUTPUT.md §9.6) at indent 4, keys dim, padded to `team hub`.
- **`team hub`** is the whole URL, blue.
- **`outbox`** (the key stays the short word; its value says it in plain words):

  | `outbox`            | Value                                                             |
  | ------------------- | ----------------------------------------------------------------- |
  | 0 waiting, 0 failed | `nothing waiting to send`, dim                                    |
  | 3 waiting           | `3 events waiting to send`                                        |
  | 1 failed            | `1 event refused by hub.team.dev · koopla.dev/docs/team-hub-link` |
  | both                | `3 events waiting to send · 1 refused by hub.team.dev`            |

  Refused events never send: the docs page says why and how to see them in the local dashboard. The count is in default fg, never only dim: it can need action.

- **Shared apps** is a section (OUTPUT.md §9.4): `Shared apps` bold at indent 2, rows at indent 4. Each row: the glyph, the local id in default fg padded to the longest plus 4 (capped at 32), then `as` and the name on the team hub **bold** (it's what shared rules use), then the detail, dim:

  | `online`, `session` | Row                                               |
  | ------------------- | ------------------------------------------------- |
  | true, true          | `● notes  as ada-notes`                           |
  | true, false         | `○ notes  as ada-notes · reconnecting`            |
  | false, —            | `○ notes  as ada-notes · closed here, calls held` |

  Sorted by local id. All 32 are listed: it's the list the person shares.

- **No new Next step.** The block says what's needed; the revoked state has its own fix line.

### 3.2 Reconnecting

```text
○ Reconnecting to hub.team.dev as ada  down for 3 minutes · next try in 8s

    team hub   https://hub.team.dev
    why        Can't reach hub.team.dev: connection refused
    outbox     2 events waiting to send

  Shared apps
    ○ notes          as ada-notes · reconnecting
    ○ budget-sync    as ada-budget-sync · closed here, calls held
```

- **`why`** is `error.detail` (§2.1), in default fg: it's what someone acts on. Left out when `error` is `null`.
- No warning and no fix line: the local hub reconnects on its own, and calls held on the team hub are safe (ADR-0035 §7). The docs page covers what to check when it stays down.

### 3.3 Not linked

```text
○ Not linked to a team hub  koopla daemon link shares local apps with one
```

One line, no fields. The detail is advice (`t.advice`), so it's default fg, with the command green. It's shown so the feature can be found from `status`.

### 3.4 Revoked

```text
! hub.team.dev revoked this link  as ada · 2 hours ago
    Ask its operator for a new link code, then run
    koopla daemon link https://hub.team.dev --code <code>
```

- `W-LINK-REVOKED`, with its fix line at indent 4 (OUTPUT.md §9.3). `<code>` stays a literal placeholder: the command can't be run as is, and says so by its shape.
- The local hub is still running, so the local block above and the Next block are unchanged.

### 3.5 JSON

`daemon status --json` gains `link`: the `Upstream` state in snake_case (ADR-0035 §9), or `null` when the local hub isn't running or has no link routes.

```json
{
  "ok": true,
  "running": true,
  "…": "the fields ADR-0032 §6 already has",
  "link": {
    "state": "linked",
    "since": "2026-12-12T09:14:03.120Z",
    "hub": "https://hub.team.dev",
    "link": "ada",
    "apps": [
      {
        "app": "budget-sync",
        "as": "ada-budget-sync",
        "online": false,
        "session": false
      },
      { "app": "notes", "as": "ada-notes", "online": true, "session": true }
    ],
    "outbox": { "waiting": 0, "failed": 0 },
    "reason": null,
    "error": null,
    "retry_at": null
  },
  "warnings": [],
  "next": ["koopla pair", "http://localhost:7400"]
}
```

`W-LINK-REVOKED` is in `warnings` when it shows, with `details: { hub, link }`.

## 4. `koopla daemon link`

```text
koopla daemon link <team-hub-url> [--code <code>] [--app <id>]…
```

### 4.1 The checks, in order

Each stops before anything is asked or sent, so a mistake never costs a typed answer or a code:

1. **The URL** parses as `http(s)://host[:port]` → else `E-BAD-ARGUMENT` (`<team-hub-url> must be an http:// or https:// address`).
2. **`http://` off loopback** → `E-LINK-INSECURE-URL`.
3. **The local hub runs** (`hub.json`, ADR-0032 §7) → else `E-DAEMON-NOT-RUNNING`.
4. **Linked to another team hub** (`GET /api/v1/upstream`) → `E-LINK-OTHER-HUB`.
5. **`--app` ids exist** on the local hub → else `E-LINK-APP-UNKNOWN`. Longer than 42 characters → `E-LINK-APP-ID-TOO-LONG`. More than 32 → `E-BAD-ARGUMENT` (`A link shares up to 32 apps`).
6. **No apps on the local hub at all** → `E-LINK-APP-UNKNOWN` with its "no apps" words (§6).
7. **The questions** (§4.2), then the request.

### 4.2 The questions

Asked only in a TTY, on stderr (OUTPUT.md §7).

```text
$ koopla daemon link https://hub.team.dev

› Link code (from hub.team.dev's operator) KPL-7Q4-M2X

Which local apps should join hub.team.dev's shared rules?
  ◯ budget-sync    1.2.0 · closed
  ◉ notes          0.3.0 · running
  space to toggle · a for all · enter to confirm
› 1 of 2 selected ✓
```

- **The code** is asked when the local hub isn't linked to this team hub and `--code` is missing. A text prompt, as `pair`'s "Pairing code", answered line with the code bold. Not a secret prompt: a code is single use and shown on the operator's screen. Without a TTY it's `E-NEEDS-ANSWER` (exit 2), whose try names `--code`.
- **The apps** are asked when `--app` is missing. The question says what sharing does: the app's events reach shared rules, and shared rules can call it.
  - Rows: the local id, then dim: its version and `running` or `closed` (`App.Online`). Sorted by id.
  - **Nothing is selected the first time.** Sharing lets another hub call the app, so it is chosen, never defaulted (OUTPUT.md §7's "changes a hub defaults to No").
  - **When already linked,** the shared apps start selected, so the prompt is how to change them.
  - **Enter with nothing selected** keeps the prompt open and adds a line under the hint: `! Choose at least one app · use koopla daemon unlink to share none`. To share nothing is to unlink.
  - **Ids longer than 42 characters** aren't rows. Under the hint, dim at indent 2: `Not listed: a-very-long-app-id-that-goes-on… · ids over 42 characters can't be shared`, ids whole, `… and 3 more` after 3.
  - Without a TTY, `--app` is required: `E-NEEDS-ANSWER`, whose try is `--app <id>` and the ids it could take (up to 5).
- **`--yes`** doesn't answer either question: the code has no default, and choosing apps by default is what this prompt avoids. `--yes` with neither flag is `E-NEEDS-ANSWER`.

### 4.3 Linked

The spinner reads `Linking to hub.team.dev` while the request runs and the CLI waits for `linked`, up to 15 s.

```text
✓ Linked to hub.team.dev as ada  in 1.4s

  Shared apps
    ● notes          as ada-notes

Shared rules call these apps ada-<app> · koopla.dev/docs/team-hub-link
```

- **The result line:** `Linked to` default fg, the host bold, `as`, the link's name bold, then the time dim. The name comes from the answer: the operator chose it with the code.
- **Shared apps** is §3.1's section, the same rows.
- **The closing hint** says what the team writes in rules, and links the docs page. With one app it names it: `Shared rules call this app ada-notes · koopla.dev/docs/team-hub-link`.
- **A new code while already linked to this hub** (a new token for the same link) reads `✓ Linked to hub.team.dev as ada again  in 0.9s · with a new link code`.
- **Exit 0.**

### 4.4 Not linked in 15 s: `W-LINK-RECONNECTING`

The code was exchanged, so the link exists, but a session isn't up yet:

```text
✓ Linked to hub.team.dev as ada
! Not connected yet  hub.team.dev is restarting
    The local hub keeps trying on its own. koopla daemon status shows when
    it's connected.

  Shared apps
    ○ notes          as ada-notes · reconnecting
```

- The detail is `error.detail` (§2.1), or nothing when `error` is `null`.
- **Exit 0:** the link is made, and nothing needs doing. JSON's `link.state` is `reconnecting`.

### 4.5 Changing the shared apps

Run again without `--code` while linked to the same hub:

```text
$ koopla daemon link https://hub.team.dev --app notes --app budget-sync

✓ Updated the apps shared with hub.team.dev  2 shared · 1 added · 1 removed

  Shared apps
    ● notes          as ada-notes
    ○ budget-sync    as ada-budget-sync · closed here, calls held

  No longer shared: scanner. hub.team.dev holds calls for ada-scanner
  until you share it again.
```

- The result's detail counts what changed, leaving out parts at 0.
- **The removed apps** are an aside at indent 2 in default fg, because rules on the team hub may still call them. Left out when none was removed.
- **No change:** `✓ No changes · hub.team.dev already has these 2 apps`, then the section. Exit 0, as `rules apply`'s "No changes".

### 4.6 JSON

```json
{
  "ok": true,
  "change": "linked",
  "added": ["notes"],
  "removed": [],
  "link": { "…": "the state, as in §3.5" },
  "warnings": [],
  "next": []
}
```

`change` is `linked` (a first link or a new link code), `apps_changed` or `null` (nothing changed).

## 5. `koopla daemon unlink [--force]`

```text
$ koopla daemon unlink

› Unlink from hub.team.dev? Linking again takes a new link code (y/N) yes

✓ Unlinked from hub.team.dev  ada · sent 3 waiting events · revoked the link

  hub.team.dev holds calls for ada-notes and ada-budget-sync until this
  local hub links again.
```

- **The confirm** defaults to No: it stops shared rules reaching these apps, and coming back takes the operator. `--yes` answers it; without a TTY and without `--yes` it's `E-NEEDS-ANSWER`. (The e2e test passes `--yes`.)
- **The spinner** reads `Sending 3 waiting events to hub.team.dev`, then `Unlinking from hub.team.dev` (ADR-0035 §7's steps 2 to 4). With nothing waiting, only the second.
- **The result's detail:** the link's name, `sent 3 waiting events` when there were any, and `revoked the link`.
- **The aside** names up to 3 apps by their names on the team hub, then `and 4 more apps`. It's the "no lost calls" promise, in words.
- **Not linked:** `✓ Not linked to a team hub · nothing to unlink`, no question. Exit 0.
- **Revoked already:** `✓ Unlinked · hub.team.dev had already revoked this link`, no question. It clears the revoked state.

### 5.1 `--force`: `W-LINK-FORCED`

Only offered by `E-LINK-UNREACHABLE` (§6), but it works any time.

```text
✓ Unlinked from hub.team.dev here  ada · dropped 3 waiting events
! The link still works on hub.team.dev
    Its token stays valid there until the team hub's operator revokes it.
    Ask them to run: koopla links revoke ada
```

- The confirm is the same, with `--force`'s cost in its hint: `› Unlink from hub.team.dev without telling it? 3 waiting events are dropped (y/N)`. With nothing waiting, the hint is left out.
- **Exit 0.** The warning's fix is for someone else, so it is a command to pass on.

### 5.2 JSON

`{ "ok": true, "change": "unlinked" | null, "forced": false, "hub": "https://hub.team.dev", "link": "ada", "sent": 3, "dropped": 0, "warnings": [], "next": [] }`. `change` is `null` when there was no link.

## 6. Errors

Every error follows OUTPUT.md §5. `why` explains, `Try` gives a command. Every code below is new in ADR-0035 §9 and exits 1, except the reused ones in §6.2.

### `E-DAEMON-NOT-RUNNING`

```text
  ✕ The local hub isn't running
    It makes the link to the team hub, so it has to run first.

    Try
    · start it: koopla daemon start
    · then run: koopla daemon link https://hub.team.dev --code KPL-7Q4-M2X

  E-DAEMON-NOT-RUNNING · koopla.dev/docs/errors/daemon-not-running
```

For `unlink`, the why is `It holds the link, so it has to run to unlink.` and the second try is `koopla daemon unlink`. The repeated command is the one the person ran, flags kept, shell-quoted. Catalogue summary: `The local hub isn't running, and the command needs it.`

### `E-LINK-CODE`

One code, with `details.reason` and the head chosen by it. The code is the one typed, bold. Tries always end with getting a new code from the operator, because the developer can't make one.

| `reason` (team hub's problem)                 | Head                                       | Why                                                                             |
| --------------------------------------------- | ------------------------------------------ | ------------------------------------------------------------------------------- |
| `invalid` (`pairing_code_invalid`, not found) | `hub.team.dev doesn't know KPL-7Q4-M2X`    | `It may be mistyped, or from another hub. The code isn't spent.`                |
| `expired` (`pairing_code_expired`)            | `KPL-7Q4-M2X has expired`                  | `A link code lasts 10 minutes.`                                                 |
| `used` (`pairing_code_used`)                  | `KPL-7Q4-M2X was already used`             | `A link code links one local hub, once.`                                        |
| `wrong_kind` (an app's pairing code)          | `KPL-7Q4-M2X is a pairing code for an app` | `Linking takes a link code, made with koopla links code. The code isn't spent.` |

Try: `· ask hub.team.dev's operator for a new link code, then: koopla daemon link https://hub.team.dev --code <code>`. For `invalid`, the label starts `check it, or ask …`. JSON: `details: { reason, hub }`. Catalogue summary: `The team hub refused the link code: unknown, expired, used, or not a link code.`

The team hub's attempt limit (`too_many_attempts`) is `E-TOO-MANY-ATTEMPTS`, reused with pair's words and `koopla daemon link …` as the command (§6.2).

### `E-LINK-UNREACHABLE`

```text
  ✕ The local hub can't reach https://hub.team.dev
    Can't reach hub.team.dev: no such host. The code isn't spent.

    Try
    · check the address, then run: koopla daemon link https://hub.team.dev --code KPL-7Q4-M2X

  E-LINK-UNREACHABLE · koopla.dev/docs/errors/link-unreachable
```

- **"The local hub can't reach"**, not "Can't reach": the connection is the local hub's, so a VPN or proxy that only the shell has won't help. The docs page says so.
- **The why** starts with the cause in §2.1's words, from the problem's `detail`.
- **On unlink:**

  ```text
    ✕ Can't unlink: the local hub can't reach https://hub.team.dev
      Can't reach hub.team.dev: connection refused. The link is as it was,
      and 3 events are still waiting to send.

      Try
      · run it again when hub.team.dev is back: koopla daemon unlink
      · or unlink here only, leaving the link valid there: koopla daemon unlink --force
  ```

- Exit 1, not 3: the CLI reached its own hub, which answered (OUTPUT.md §5's exit codes). Catalogue summary: `The local hub couldn't reach the team hub to link or unlink.`

### `E-LINK-UNSUPPORTED`

```text
  ✕ hub.team.dev can't take links
    It answers as a Koopla hub, but its koopla-hub is from before links.

    Try
    · ask its operator to upgrade koopla-hub, then: koopla daemon link https://hub.team.dev --code KPL-7Q4-M2X
```

From `koopla links …`, the try is `· upgrade koopla-hub on it, then: koopla links code ada`. Catalogue summary: `The team hub's koopla-hub is older than links.`

### `E-LINK-OTHER-HUB`

```text
  ✕ The local hub is already linked to https://hub.acme.dev
    It links to one team hub at a time. The code isn't spent.

    Try
    · unlink it: koopla daemon unlink
    · then run: koopla daemon link https://hub.team.dev --code KPL-7Q4-M2X
```

Catalogue summary: `The local hub is linked to another team hub.`

### `E-LINK-INSECURE-URL`

```text
  ✕ http://hub.team.dev isn't encrypted
    The link's token would cross the network in the clear. Only a team hub
    on this machine may use http://.

    Try
    · use its https:// address: koopla daemon link https://hub.team.dev --code KPL-7Q4-M2X
```

The suggested command swaps the scheme and keeps the rest. Catalogue summary: `The team hub's address is http:// and not on this machine.`

### `E-LINK-APP-UNKNOWN`

```text
  ✕ The local hub has no app named notse
    Did you mean notes? It has these apps:

    · budget-sync
    · notes

    Try
    · pair it first, from its folder: koopla pair
```

- **Did you mean** follows OUTPUT.md §5's rule (edit distance 2 or less). Without a close match, the why is `It has these apps:`. Up to 10 apps, then `… and 6 more`.
- **No apps at all** (`details.reason: "none"`): head `The local hub has no apps to share`, why `Pair an app with it, then link.`, the same try.
- Catalogue summary: `--app names an app the local hub doesn't have, or it has none.`

### `E-LINK-APP-ID-TOO-LONG`

```text
  ✕ a-very-long-app-id-that-goes-on-and-on-past-42 can't be shared
    Its id is 46 characters. On the team hub it gets a link name of up to
    21 in front, and an id can be 63 at most, so shared ids stop at 42.

    Try
    · share the others: koopla daemon link https://hub.team.dev --code KPL-7Q4-M2X --app notes
```

The try keeps the other `--app` flags; with none left, it is left out. Catalogue summary: `An app id is longer than 42 characters, so its name on the team hub would pass 63.`

### `E-LINK-NOT-FOUND` (`links revoke`)

```text
  ✕ hub.team.dev has no link named adda
    Did you mean ada?

    Try
    · see its links: koopla links list
```

Without a close name, the why is left out. Catalogue summary: `The team hub never had a link with that name.`

### 6.1 Warnings

| Code                  | Line                                      | Fix line                                                                                 | Where |
| --------------------- | ----------------------------------------- | ---------------------------------------------------------------------------------------- | ----- |
| `W-LINK-RECONNECTING` | `Not connected yet` + §2.1's detail       | `The local hub keeps trying on its own. koopla daemon status shows when it's connected.` | §4.4  |
| `W-LINK-FORCED`       | `The link still works on hub.team.dev`    | `… Ask them to run: koopla links revoke ada`                                             | §5.1  |
| `W-LINK-REVOKED`      | `hub.team.dev revoked this link` + detail | `Ask its operator for a new link code, then run koopla daemon link … --code <code>`      | §3.4  |

Catalogue summaries: `Linked, but the local hub hasn't connected within 15 seconds. It keeps trying.`; `Unlinked with --force: the link's token still works on the team hub until its operator revokes it.`; `The team hub revoked this local hub's link. Linking again takes a new link code.`

### 6.2 Reused

| Code                                                   | When                                                                                    |
| ------------------------------------------------------ | --------------------------------------------------------------------------------------- |
| `E-BAD-ARGUMENT` (exit 2)                              | a URL that doesn't parse, more than 32 apps, a link name that breaks the pattern (§7.1) |
| `E-NEEDS-ANSWER` (exit 2)                              | no TTY and no `--code`, `--app`, or `--yes` for a confirm                               |
| `E-TOO-MANY-ATTEMPTS`                                  | the team hub's attempt limit on link codes                                              |
| `E-HUB-UNREACHABLE` (exit 3)                           | `links …` can't reach the team hub: the CLI connects itself, so it's the kit's error    |
| `E-OPERATOR-TOKEN-MISSING`, `E-OPERATOR-TOKEN-INVALID` | `links …` without the team hub's operator token, or with a wrong one                    |
| `E-HUB-ERROR`                                          | any other problem the team hub or the local hub answers, with its `detail` as the why   |

## 7. The team operator: `koopla links`

`koopla links code | list | revoke` run against the team hub as its operator, as `rules apply` does (`--hub`, `KOOPLA_OPERATOR_TOKEN`). `hub.team.dev` below is the hub's `name`, as `rules apply` names it.

### 7.1 `koopla links code <name>`

```text
$ koopla links code ada

✓ Made a link code for ada on hub.team.dev  expires in 10 minutes · single use

    code   KPL-7Q4-M2X

┃ Next  Run on ada's machine
┃       koopla daemon link https://hub.team.dev --code KPL-7Q4-M2X
```

- **The code** is bold in a key-value block, so it can be read out or copied alone.
- **The Next block** has one step whose command is long: the label stays on the `Next` line and the command goes on its own line, whole (OUTPUT.md §8's atomic rule). In plain: `next  Run on ada's machine: koopla daemon link …` on one line.
- **The URL in the command** is the `--hub` the operator used. When that is a loopback address (`http://localhost:7400`, run on the team hub's own machine), the command can't work on ada's machine: it reads `koopla daemon link <team-hub-url> --code KPL-7Q4-M2X`, and an aside under the block says `Use the address ada's machine reaches this hub at.`
- **When `ada` is already linked:** an aside at indent 2, default fg, under the key-value block: `ada is linked now. Using this code replaces that link, and its local hub is unlinked.` It's the one thing about a new code that surprises.
- **The name** is checked locally first: lower-case letters and digits, starting with a letter, with no hyphen, at most 20 characters. Else `E-BAD-ARGUMENT`: `ada-x isn't a valid link name`, why `A link name is lower-case letters and digits, starting with a letter, up to 20 characters: ada, bo, ci2.` (the hub's `link_name_invalid` gets the same words).
- **JSON:** `{ "ok": true, "hub": "https://hub.team.dev", "link": "ada", "code": "KPL-7Q4-M2X", "expires_at": "…", "replaces": false, "next": ["koopla daemon link https://hub.team.dev --code KPL-7Q4-M2X"], "warnings": [] }`. The code is in JSON because it is the result; it is single use and expires, unlike a token (OUTPUT.md §4).

### 7.2 `koopla links list`

```text
$ koopla links list

  Links on hub.team.dev  2

  ● ada    1 of 2 apps connected · last used just now · kpl_hub_3f9a…
           ada-budget-sync · ada-notes
  ○ bo     0 of 1 app connected · last used 3 hours ago · kpl_hub_81c2…
           bo-notes

Revoke one with koopla links revoke <name>
```

- **A section:** the title bold at indent 2, the count dim. Rows at indent 2: `●` when any app is connected, else `○`; the name bold, padded to the longest plus 4; the detail dim. Under each, its apps' names on the team hub at the name's column, default fg (they're what rules use), joined by `·`, wrapping under themselves.
- **`last used`** is `lastUsedAt` in relative words; `never used` when `null`. The prefix ends in `…`, as a token's does on Settings, so it can be matched with the audit log.
- **A link with no apps yet:** `0 apps · last used just now`, and the apps line reads `no apps shared yet`, dim.
- **Sorted by name.** Every link is listed.
- **None:** `✓ No links on hub.team.dev`, then `┃ Next  koopla links code <name>`.
- **JSON:** `{ "ok": true, "hub": …, "links": [{ "name", "token_id", "prefix", "created_at", "last_used_at", "apps", "connected" }] }`.

### 7.3 `koopla links revoke <name>`

```text
$ koopla links revoke ada

› Revoke ada's link on hub.team.dev? Its 2 apps go offline (y/N) yes

✓ Revoked ada's link on hub.team.dev  2 apps offline

  hub.team.dev keeps ada-budget-sync and ada-notes, and holds their calls.
  To link ada again: koopla links code ada
```

- **The confirm** defaults to No (OUTPUT.md §7). The CLI reads `GET /api/v1/links` first, for the count and to know whether `ada` is linked. `--yes` answers it.
- **The aside** says calls are kept, with the command to bring the link back in green.
- **Not linked now** (no active token, but the name had one): `✓ ada isn't linked · nothing to revoke`, no question. A name the hub never had: `E-LINK-NOT-FOUND`.
- **JSON:** `{ "ok": true, "hub": …, "link": "ada", "revoked": true, "apps": ["ada-budget-sync", "ada-notes"], … }`. `revoked` is `false` when there was nothing to revoke.

## 9. Help

The Hub group gains these rows, after `daemon status`, in this order (OUTPUT.md §9.9):

```text
    daemon link      Share local apps with a team hub
    daemon unlink    Stop sharing local apps with the team hub
    links code       Make a code that links someone's local hub
    links list       Show the local hubs linked to this hub
    links revoke     Unlink someone's local hub from this hub
```

Per-command help uses the kit's parts. `daemon link`'s options: `--code <code>  The link code from the team hub's operator` and `--app <id>  A local app to share; repeat for more`. `daemon unlink`'s: `--force  Unlink here even if the team hub can't be reached`. Docs: `koopla.dev/docs/cli/daemon-link`, `…/daemon-unlink`, `…/links`.

## 10. Accessibility and plain mode

- **Every state is in words:** "Linked", "Reconnecting", "Not linked", "revoked". Plain mode's words are `live`, `off` and `warn` (OUTPUT.md §1), so `grep` finds them and screen readers read words, not glyph names.
- **Plain sample:**

  ```text
  live  Linked to hub.team.dev as ada, for 2 hours
        team hub  https://hub.team.dev
        outbox    nothing waiting to send
  Shared apps
  live  notes        as ada-notes
  off   budget-sync  as ada-budget-sync, closed here, calls held
  ```

- **Prompts** follow OUTPUT.md §7: keys, `Ctrl-C` exits 130, no time limit. The apps prompt's "at least one" line is text, not only colour.
- **Nothing you need is dim:** the `why` of a reconnect, the outbox counts, and the names on the team hub are default fg or bold.

## 11. Snapshots for my review

Pretty, NO_COLOR and JSON for each (ADR-0035 §13), compared against this spec's samples:

- `daemon status`: linked; reconnecting (unreachable, and a session down); not linked; revoked; linked with 3 waiting and 1 refused; a 32-app link; the local hub stopped (no block).
- `daemon link`: both prompts answered; the "at least one" line; an id over 42 hidden from the list; linked; linked again with a new code; `W-LINK-RECONNECTING`; changed apps; no changes; each error in §6, and `E-LINK-CODE` with each `reason`.
- `daemon unlink`: unlinked with events sent; nothing to unlink; already revoked; unreachable; `--force` with `W-LINK-FORCED`.
- `links code` (plain, loopback `--hub`, a name already linked, a bad name), `links list` (two links, one with no apps, none), `links revoke` (revoked, nothing to revoke, not found).
- The odd data of OUTPUT.md §10: a 63-character name on the team hub, an ANSI-injection app id, width 60 and 200.

## 12. Changes from the build (ADR-0035 §15)

The build moved linked ids from `<link>--<app>` to `<link>-<app>`, link names to letters and digits only, and the longest shared id to 42 characters. This spec's samples follow it. The closed row's detail is `closed here, calls held`: the longer sentence didn't fit 80 columns, and OUTPUT.md §8 then dropped it whole, leaving a bare `· …`.

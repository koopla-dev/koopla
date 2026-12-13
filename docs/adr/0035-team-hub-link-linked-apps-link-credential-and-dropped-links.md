# ADR-0035: Linking the local daemon to a team hub: who runs shared rules, linked apps, the link credential, loops and dropped links

- **Status:** Accepted
- **Date:** 2026-12-12
- **Issue:** BORG-524

## Context

BORG-524 lets apps on a developer's local daemon take part in a team hub's shared rules:

- link the daemon to a team hub with one command, and unlink it
- a local app's events can trigger shared rules, and shared rules can call its actions
- the link is a connection the daemon opens; the team hub never opens one to a laptop

**The PM confirmed the "done when" on the issue:**

1. An ADR decides the five questions below, and the build follows it.
2. After a one-time `koopla` link command, a local app's event triggers a shared rule on the team hub, and a shared rule's call reaches a local app. An end-to-end test with two hubs covers it.
3. The team hub never dials the laptop: the daemon still binds loopback only, and the link is the daemon's outbound connection.
4. Two developers who link apps with the same id both work, and neither can call or impersonate the other's app.
5. An event never loops between the two hubs (test: a rule on each hub that would re-emit it).
6. Dropping the link mid-call ends held and in-flight calls with a typed error as ADR-0031 §4 defines. The daemon reconnects on its own and resumes.
7. Unlinking revokes the link credential and leaves both hubs working on their own, with no lost calls. A later link works again.
8. The CLI shows the link's state (linked, reconnecting, unlinked). The Designer reviews its words and states.

**Non-goals:** team hub to team hub federation, more than one team hub per daemon, and dashboard pages for linked daemons.

**The five questions:** which hub runs a shared rule (§2); how local apps show up on the team hub, including two developers whose apps have the same id (§3); the credential the link uses (§4); how events are kept from looping between the two hubs (§6); and what a dropped link does to held and in-flight calls (§7).

**What is already fixed elsewhere:**

- **[ADR-0032](0032-local-daemon-single-user-hub-autostart-and-discovery.md):** the daemon is `koopla-hub --home <dir>`, an ordinary hub in single-user mode. It serves loopback only, keeps `hub.db`, the sealing key and `operator-token` in its home, and the CLI finds it through `hub.json` (§7). §8 split this link out, and said it may rely on the home, loopback-only serving and ADR-0031's binding.
- **[ADR-0031](0031-websocket-transport-sessions-offline-hold-and-sdk.md):** an app opens `GET /api/v1/apps/{app}/socket` with its token and takes calls on it. A `websocket` app with no session gets no attempt at all (the session hold), and a call in flight when its session closes ends `interrupted` (`ErrSessionClosed`). Up to 8 sessions per app; the newest takes calls.
- **[ADR-0007](0007-hub-authentication-pairing-tokens-and-scopes.md):** three principals (operator, app, CI), pairing codes, hashed tokens with a prefix per kind, scopes checked in `core`, revocation that ends long-lived connections within 5 s. One public route, `POST /api/v1/pairings`.
- **[ADR-0009](0009-hub-calls-to-apps.md), [ADR-0013](0013-delivery-retries-idempotency-and-the-offline-queue.md):** the call outcomes, which of them are retried, the call id as idempotency key, and expiry 72 h after the event.
- **[ADR-0010](0010-events-and-rules.md):** one active rule set per hub, applied by its operator; rules name apps by id; events are matched against one revision.
- **[ADR-0030](0030-mcp-server-credentials-bearer-tokens-sealed-storage-and-revocation.md):** secrets a hub must present are sealed under the hub's sealing key, and outbound requests go through egress.
- **[ADR-0019](0019-audit-log-hash-chain-verify-export-and-webhook.md):** every change that commits writes one audit entry in its `Update`, with an actor of `operator`, `app` or `hub`.
- **[ADR-0036](0036-koopla-dev-dev-hub-live-model-terminal-renderer-and-rules-on-save.md) §9:** `kpl_link_` is the dashboard's one-time sign-in link, on its own table (migration `0019`). [ADR-0034](0034-mcp-oauth-discovery-registration-callback-and-refresh.md) took migration `0018`, so links take `0020`.

## Decision

### 1. What changes, by package

```text
spec/
├── hub-api.schema.json     + Link, LinkRequest, LinkCreated, LinkList, Upstream, UpstreamRequest;
│                             PairingCodeRequest and PairingCode gain link; AuditActor gains link (§10, §12)
├── problem-codes.json      + app_id_reserved, link_name_invalid, link_not_found, idempotency_key_reused,
│                             upstream_request_invalid, upstream_exists, upstream_unreachable (§10)
└── README.md               §8: the link and upstream routes, Idempotency-Key on events (§10)

hub/internal/
├── domain/                 LinkName, LinkedApp, LinkOf, LinkedManifest; PrincipalLink; the link token kind;
│                             CanReceiveCalls for linked apps; UpstreamState, OutboxItem, RelayAnswer; the errors
├── core/                   Access: link codes, Link, Links, RevokeLink. Registry, Access.Pair, MCP.Pair: the
│                             reservation. Events: Idempotency-Key and the outbox row. Sessions.Admit: links.
│                             + Upstream, the daemon's side (§5, §7, §8), and the UpstreamClient port
├── store/sqlite/           + migrations/NNNN_links.sql (§11)
└── transport/
    ├── httpapi/            the routes in §10; Idempotency-Key
    └── upstream/           new: the client to the team hub: HTTPS through egress, and the app side of
                              ADR-0031's binding
hub/cmd/koopla-hub/         wires Upstream only with --home; its place in the shutdown order (§7)

cli/src/
├── commands/daemon/        + link, unlink; status gains the link (§9)
├── commands/links/         new: code, list, revoke (§9)
└── kit/codes.ts            the new codes (§9)

dashboard/                  the audit log names a `link` actor (§12)
e2e/                        test/link.test.ts and fixtures/link/ (§13)
site/                       docs/team-hub-link.md (§14)
```

`transport/upstream` is the second package allowed to import `github.com/coder/websocket` (depguard), beside `transport/websocket`. It takes an `*egress.Client` from `cmd`, as `transport/mcp` and `transport/webhook` do.

### 2. Which hub runs a shared rule

**A rule runs on the hub it was applied to, and names only that hub's apps.** Shared rules live in the team's git, its operator applies them to the team hub, and the team hub runs them. The daemon runs the rules its own operator applied. Neither hub copies the other's rules.

- **Each hub matches the events it records, once each.** A shared app's event is recorded on the daemon, where local rules match it, and forwarded once to the team hub, where shared rules match it (§5).
- **Team apps never appear on the daemon.** A local rule can't call a team app. Someone who wants that writes a shared rule.
- **Why the team hub:** it already holds everything a shared rule needs: the team's rule set, every app's contract, the apply-time check, auto-pause, replay and the Events page. Running shared rules on laptops would copy the team's contracts and rules to every daemon, give each hub two rule sets, and run one shared rule once per linked laptop.

### 3. How local apps show up on the team hub

**A shared app appears on the team hub as an app of its own, `<link>-<app>`.** Ada's `notes` is `ada-notes`, and Bo's is `bo-notes`. Each is an ordinary `websocket` app there: the registry, contract versions, the compatibility check, auto-pause, presence, held calls, the Events page and replay all work as they do for any app, with no change.

- **The link name** comes from the team's operator, who names it when creating the link code (§4). It is lowercase letters and digits, starting with a letter, with no hyphen, at most 20 characters: `^[a-z][a-z0-9]*$`. So `<link>-<app>` splits at its first hyphen into exactly one link and one app.
  - _Changed in the build (§15):_ this ADR first joined them with `--`, which spec 0.1's app id pattern, `^[a-z][a-z0-9]*(-[a-z0-9]+)*$`, doesn't allow, and v0.1.0 has shipped it.
- **Length.** A linked id must fit the spec's 63 characters. With a 20-character name and its hyphen, local ids of up to 42 characters can be shared (`domain.MaxSharedAppIDLength`). The daemon refuses to share a longer one (`E-LINK-APP-ID-TOO-LONG`).
- **A link's prefix is reserved for it.** `Access.Pair` and `MCP.Pair` refuse a manifest whose app id starts with the name of a link this hub has had and a hyphen, with `422 app_id_reserved`, also after the link is revoked. Only a link creates such an app, and only under its own name (§4). The operator still passes every check, as everywhere. The other way round, a link code for a name is `409 link_name_taken` while the hub has an app under that prefix that no link of that name made. The spec doesn't change: the reservation is the hub's policy.
- **Shared rules name a linked app by its linked id:** `on: ada-notes.saved`, `call: bo-notes.create_note`. A rule always names whose app it means. A team that wants each developer's copy writes one rule per developer. A rule can be applied once the link has published the app, because the apply-time check needs its contract.
- **The contract is the local one, rewritten.** `domain.LinkedManifest(doc, link)` sets `app` to the linked id and `transport` to `{ "kind": "websocket" }`, and keeps everything else, members in their order. The same local document always gives the same linked document. So a republish is idempotent (ADR-0007 §4), and a changed local contract is a changed linked contract, which ADR-0020's check and ADR-0022's pauses treat as for any app.
- **The team hub reaches a linked app only through a session the daemon opened.** It refuses a link's manifest whose transport isn't `websocket`, with `403 forbidden`, so a link can't make the team hub call a URL. Together with the daemon's loopback-only listener (ADR-0032 §2), that is the third "done when".
- **At most 32 apps per link.** Creating a 33rd is `403 forbidden`. An app token can only ever create its own app, but a link can create several, so it gets a bound.
- **The fourth "done when", two developers,** follows from ownership: `ada-notes` and `bo-notes` are different apps, and each link acts only for its own (§4).

### 4. The link credential: a new principal with its own token

**A link is a new principal, `link`, with a token of its own kind.** It acts for the apps under its name and for nothing else.

| Principal `link` | Holds                                                                                                                                                                                      |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Fields           | `Link`, the name. `Token`, the token's id. `Scopes`: `actions:serve`, `contracts:publish` and `events:publish`, fixed                                                                      |
| `ActsFor(app)`   | true exactly when `app` starts with `<name>-`. Pure, in `domain`, like the other kinds                                                                                                     |
| May              | publish its apps' contracts (creating the app on first publish), publish their events, open their sessions, send their heartbeats, and revoke itself                                       |
| May not          | call any app, apply rules, create codes, or read the registry, events, calls or audit log. Every operator route answers `403 forbidden`, and `Sessions.Admit` refuses it for any other app |

- **The token** is `kpl_hub_` and 64 lowercase hex characters: a secret a hub holds to link to another. (`kpl_link_` is ADR-0036's sign-in link.) The team hub stores only its hash, as for every token (ADR-0007 §2), and lists its prefix, `kpl_hub_3f9a`.
- **Link codes are pairing codes that name a link.** `POST /api/v1/pairing-codes` (operator) takes `{ "link": "ada" }` in place of `scopes`. The code has the same format, 10 minutes, single use and attempt limit. A link code grants no scopes, so `link` with `scopes` is `422 scope_invalid`. A name that breaks the pattern is `422 link_name_invalid`.
- **The exchange** is `POST /api/v1/links` with `{ "code": "KPL-7Q4-M2X" }` and no credential: the code is one. It becomes the hub's third public route (ADR-0007 §6), after the OAuth callback (ADR-0034). `core.Access.Link` checks the code as `Pair` does, then in one `Update` adds the link token, revokes every older token of the same link, marks the code used and writes `link.created` (§12). It answers `201 { secret, link }`.
  - An app code at `/links`, or a link code at `/pairings`, is `pairing_code_invalid`, spends no code and counts against the attempt limit. Its `detail` says which kind of code the route takes.
- **One daemon per name.** Exchanging a new code for `ada` replaces Ada's link: her old token stops working, and her sessions close within 5 s (ADR-0007 §7). The team operator decides who `ada` is. Nobody can act for `ada-notes` without a code the operator made for that name, which is the fourth "done when" against impersonation.
- **Receiving calls.** `domain.CanReceiveCalls` gains a case: a linked app can receive calls while its link has an active token (ADR-0009 §5). `Sessions.Admit` admits a link principal for an app it acts for, and runs ADR-0031 §3's other checks unchanged. The 5-second recheck covers link tokens too.
- **Revoking.** `DELETE /api/v1/links/{name}`, by the operator or by the link itself (unlinking, §7), revokes the link's tokens in one `Update` and writes `link.revoked`. It answers `204`, also when they were already revoked, and `404 link_not_found` for a name that never had a token.
- **Listing.** `GET /api/v1/links` (operator) answers `{ "links": [Link] }`, each with an active token: `name`, `tokenId`, `prefix`, `createdAt`, `lastUsedAt`, its `apps` and how many of them are `connected`. Link tokens stay out of `GET /api/v1/tokens`, so the dashboard's Settings needs no change.
- **On the daemon, the secret is sealed** under its sealing key (ADR-0030 §3, `hub.db.key` in the home), with additional data naming the team hub's origin and the link. The CLI never holds it: the daemon makes the exchange itself (§8).

### 5. Events go up, calls come down

```mermaid
sequenceDiagram
  participant App as notes (on the laptop)
  participant D as daemon (127.0.0.1)
  participant T as team hub
  App->>D: POST /api/v1/apps/notes/events
  D->>D: record, match local rules, add an outbox row
  D->>T: POST /api/v1/apps/ada-notes/events, Idempotency-Key: evt_…
  T->>T: record, match shared rules
  T->>D: a call, on the ada-notes session the daemon opened
  D->>App: Calls.Call(notes.create_note)
  App-->>D: the answer
  D-->>T: the answer, as the app sent it
```

`core.Upstream` runs in the daemon while it has a link. It does four jobs through the `UpstreamClient` port, which `transport/upstream` implements. The port returns typed errors: `*domain.UpstreamUnreachableError`, and `*domain.UpstreamProblemError` with the team hub's status and problem.

1. **Contracts.** It publishes each shared app's linked manifest with `POST /api/v1/manifests` and the link token: when the link starts, after every reconnect, and after the local app publishes a new version, which the daemon's `Registry` wakes it for.
2. **Events, through an outbox.** When a shared app's event passes the daemon's contract check, `Events.Publish` adds an outbox row in the same `Update` that records it. The forwarder sends waiting rows oldest first, as `POST /api/v1/apps/<linked id>/events` with the message as recorded and `Idempotency-Key: <the daemon's event id>`, and deletes each row once the team hub answers `202`.
   - A network failure or a `5xx` stops the forwarder until the link is back (§7). The row waits.
   - `404 app_not_found`: publish the contract, then send again.
   - `401`: the link was revoked (§7).
   - Any other `4xx`, such as `422 event_invalid` during a contract change: the row is `failed` with the team hub's problem code. It would fail again.
   - A row still waiting 72 hours after its event fails with `expired`, as a delivery does (ADR-0013 §5). Retention keeps an event while its row waits.
3. **Sessions follow the local app.** While a shared app is online on the daemon (`App.Online`, ADR-0031 §5), the daemon holds one session for it on the team hub: `GET /api/v1/apps/<linked id>/socket` with the link token, speaking ADR-0031's binding as an app does (`koopla.v1`, a ping every 30 s, a reconnect after 10 s without its answer, its backoff and close codes). When the local app goes offline, the daemon closes the session with `1000`. The team hub then holds calls for a closed local app exactly as for a closed desktop app: no attempt, nothing failing, and attempt 1 when it returns. The daemon re-evaluates on its own `apps` topic and every 5 seconds. A `4003` makes it publish the contract again before it reopens.
4. **The relay.** A call frame on a session becomes `Calls.Call(ctx, operator, req)` on the daemon, for the local app, with the frame's `id`, `method`, `params` and `meta` as the team hub sent them. The daemon first checks that the app is still shared. Its answer, from `domain.RelayAnswer(record)`:

| The daemon's record (ADR-0009 §2)                                          | The frame it sends back                                                                        | The team hub records                                                                    |
| -------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| `ok`, `app_error`, `output_invalid`, or `bad_response` with a JSON body    | the app's response body, exactly as received                                                   | what it would have recorded calling the app itself, since it checks the same contract   |
| `refused`, `input_invalid`, or `unreachable`: the call wasn't taken        | a JSON-RPC error `-32001`, "Not delivered by the linked hub", with `data: { outcome, reason }` | `app_error`, which is retried (ADR-0013 §3): the action didn't run                      |
| `timeout`, `interrupted`, or `bad_response` without a JSON body: maybe ran | nothing                                                                                        | its own `timeout`, or `interrupted` when the session closes: retried only if idempotent |

- **The call id is the team hub's,** so every attempt and replay reaches the app with the same `id`, its idempotency key (ADR-0013 §6).
- **The relay calls as the daemon's operator,** as the daemon's dispatcher does for local rules (ADR-0010 §6). The daemon's operator chose to share the app, and the team hub already authorised the call by its rule.
- **Both hubs log the call:** the team hub its attempt, and the daemon the local call, so the daemon's dashboard shows the traffic.
- `-32001` is what the daemon answers as an app, not a spec code. The docs page names it.

### 6. No loops: events cross once, upward

**Events cross the link only upward, and at most once. Calls cross it only downward. Nothing is sent back.**

- **The daemon forwards only events its own apps published to it,** and only for shared apps. Only a hub started with `--home` forwards, and nothing links to a daemon, so an app that a link created on a hub is never shared onward.
- **The team hub sends no event anywhere.** Only a hub started with `--home` can have an upstream (§8), and a team hub has none.
- **A forwarded event is recorded once.** The team hub keeps `(app, Idempotency-Key)` unique for the event's retention. A repeat answers `202` with the first event's receipt and records nothing, so a forward retried after a lost answer doesn't run shared rules twice. The same key with another body is `409 idempotency_key_reused`.
- **So a rule on each hub can't make an event loop:** the daemon's rule on `notes.saved` and the team's rule on `ada-notes.saved` each run once for the one event, and neither hub sends the event back. That is the fifth "done when"'s test (§13).
- **What this doesn't stop:** an app that publishes an event from inside a call's handler, wired by rules into a cycle. It cycles on one hub too, with or without a link. Stopping it would need events to carry their cause, a member `event.schema.json` doesn't have. That is a spec 0.2 decision, not this one.

### 7. A dropped link, and unlinking

**A drop** is any loss of the daemon's connection: the network, the laptop sleeping, the team hub restarting or the daemon stopping.

| What                                                   | What happens                                                                                                                                                                                                                                                                          |
| ------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A call the team hub had sent on a session (in flight)  | ends `interrupted`, from `ErrSessionClosed` (ADR-0031 §4). If its action is idempotent, it is retried once the session is back. Otherwise it is a dead letter that replay can send again. On the daemon, the local call runs to its end, and its answer is dropped with a `Warn` line |
| Calls the team hub holds for a linked app (no session) | stay `pending` with no attempt spent (ADR-0031 §4's session hold), and go out as attempt 1 when the session is back. They expire 72 h after their event and can be replayed for the rest of its 7 days                                                                                |
| Events that shared apps publish during the drop        | are recorded on the daemon, matched by its rules, and kept in the outbox. Each is forwarded once when the link is back (§6)                                                                                                                                                           |
| Local apps and local rules                             | carry on: the daemon is a hub on its own                                                                                                                                                                                                                                              |
| Reconnecting                                           | the daemon retries on its own, with ADR-0031's backoff (1 s doubling to 60 s, times a random 0.5 to 1). Once the team hub answers, it publishes the contracts, opens the sessions and resumes the outbox, in that order                                                               |

- **When the daemon stops** (sign-out, `koopla daemon stop`): the outbox is on disk. `cmd` drains relayed calls with the dispatcher (ADR-0013 §7), then closes the upstream sessions with `1000`, then closes ADR-0031's sessions, then the store.
- **When the team hub stops,** it closes the sessions with `1001`, and the daemon reconnects.
- **Revoked by the team** (`koopla links revoke ada`, or a new code for `ada` exchanged elsewhere): the team hub closes the sessions with `4001` and answers `401`. The daemon doesn't retry a refused credential. It deletes the secret and its rows, and shows `unlinked` with the reason `revoked`.

**Unlinking** (`koopla daemon unlink`, which sends `DELETE /api/v1/upstream` to the daemon) leaves both hubs working on their own:

1. Stop adding outbox rows: from here, nothing is shared.
2. Send the waiting rows, for up to 30 seconds.
3. Close each session with `1000` once the calls relayed on it are answered. From then on the team hub holds the linked apps' calls.
4. `DELETE /api/v1/links/<name>` with the link's own token, so the team hub revokes it.
5. Delete the sealed secret, the shared apps and the outbox.

- **If the team hub can't be reached** at step 2 or 4, unlink stops with `E-LINK-UNREACHABLE`, and the link stays as it was. `--force` (`?force=true`) skips the team hub: it drops the waiting rows, deletes the secret, and warns that the token stays active on the team hub until its operator runs `koopla links revoke <name>`.
- **No lost calls.** The team hub keeps `ada-notes` and the rules that name it. Its calls are held, as for any closed desktop app. A later `koopla daemon link` with a new code for `ada` opens the sessions, and the held calls go out as attempt 1. After 72 hours they are dead letters that replay can send.
- **One window is left:** a call the team hub writes on a session after the daemon's last answer and before its close arrives ends `interrupted`. That is ADR-0031's rule for an app that closes its socket, and it lasts one round trip.

### 8. The daemon's side: `/api/v1/upstream` and the link's state

- **Only a hub with `--home` has an upstream.** `cmd` builds `core.Upstream` and its routes only then. On any other hub the routes answer `404 not_found`, as the socket route does without `Sockets` (ADR-0031 §6). A team hub never links anywhere.
- **At most one upstream.** A second team hub is a non-goal.
- **Its URL** is `https://`, or `http://` on a loopback host, for two hubs on one machine and the tests, so the link token never crosses a network in the clear. Requests go through egress (ADR-0030 §6).
- **A request the daemon can't act on** is `422 upstream_request_invalid`, with problems pointing into the body: it breaks `UpstreamRequest`, its URL is `http://` off loopback, it shares no app or an app the daemon doesn't have, or a linked id would be longer than 63 characters. Nothing is sent to the team hub, so the code isn't spent.

| Route (the daemon's operator)                 | Does                                                                                                                                                                                                                                                                                                                                                                                                                          |
| --------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /api/v1/upstream`                        | the state, below                                                                                                                                                                                                                                                                                                                                                                                                              |
| `PUT /api/v1/upstream` `{ hub, code?, apps }` | with `code`: exchange it with `hub`, then link, or give the same link a new token. Without: change which apps are shared. The answer is the state, and the same request again changes nothing. While linked to another hub: `409 upstream_exists`. The team hub unreachable: `502 upstream_unreachable`. The team hub's own problems, such as `pairing_code_used`, come back with their code, and `detail` names the team hub |
| `DELETE /api/v1/upstream`, `?force=true`      | unlink (§7)                                                                                                                                                                                                                                                                                                                                                                                                                   |

**The states.** The PM's three, with `revoked` as a reason rather than a fourth state:

| `state`        | Means                                                                                                                         |
| -------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| `unlinked`     | no link. `reason` is `null` when never linked or unlinked by the user, and `revoked` when the team hub refused the credential |
| `linked`       | the last request to the team hub succeeded, and every shared app that is online locally has its session                       |
| `reconnecting` | linked, but the team hub can't be reached or a session is down. `error` is the last failure, and `retryAt` the next try       |

```json
{
  "state": "linked",
  "since": "2026-12-12T09:14:03.120Z",
  "hub": "https://hub.team.dev",
  "link": "ada",
  "apps": [
    { "app": "notes", "as": "ada-notes", "online": true, "session": true }
  ],
  "outbox": { "waiting": 0, "failed": 0 },
  "reason": null,
  "error": null,
  "retryAt": null
}
```

`core.Upstream`'s use cases take `who` and require the operator, like every use case: `State`, `Set(req)` and `Unlink(force)`. `Run(ctx)` does §5's jobs until `ctx` ends, and `Notify()` wakes it on a local publish or event.

### 9. The CLI

**The developer's commands,** in the Hub group beside ADR-0032's:

- **`koopla daemon link <team-hub-url> --code <code> [--app <id>]…`** finds the daemon through `hub.json` and its operator token in the home (ADR-0032 §7). If the daemon isn't running, `E-DAEMON-NOT-RUNNING`, whose try is `koopla daemon start`. In a TTY without `--app`, it asks which apps to share with the multi-select prompt (`cli/OUTPUT.md` §1). Without a TTY, `--app` is required. It sends `PUT /api/v1/upstream`, waits up to 15 seconds for `linked`, and prints the team hub, the link's name and each shared app with its linked id. Run again without `--code`, it changes the shared apps.
- **`koopla daemon unlink [--force]`.**
- **`koopla daemon status`** gains the link: state, team hub, name, apps and outbox. `--json` gains `link`, the `Upstream` above in snake_case, as ADR-0032 §6's result is.

**The team operator's commands,** a new `links` group of commands in the Hub group, run against the team hub as its operator (`--hub`, `KOOPLA_OPERATOR_TOKEN`, ADR-0017 §2):

- **`koopla links code <name>`** creates a link code, and prints it with its expiry and the `koopla daemon link …` line to hand to the developer.
- **`koopla links list`** prints each link with its apps and how many are connected.
- **`koopla links revoke <name>`.**

| Code                     | Exit | When                                                                                       |
| ------------------------ | ---- | ------------------------------------------------------------------------------------------ |
| `E-DAEMON-NOT-RUNNING`   | 1    | `daemon link` or `unlink` with no daemon running                                           |
| `E-LINK-CODE`            | 1    | the team hub refused the code: invalid, expired, used or the wrong kind (`details.reason`) |
| `E-LINK-UNREACHABLE`     | 1    | the team hub didn't answer, on link or unlink                                              |
| `E-LINK-UNSUPPORTED`     | 1    | the team hub has no `/api/v1/links`: it is older than this ADR                             |
| `E-LINK-OTHER-HUB`       | 1    | already linked to another team hub                                                         |
| `E-LINK-INSECURE-URL`    | 1    | the team hub's URL is `http://` off loopback                                               |
| `E-LINK-APP-UNKNOWN`     | 1    | `--app` names an app the daemon doesn't have                                               |
| `E-LINK-APP-ID-TOO-LONG` | 1    | the linked id would be longer than 63 characters                                           |
| `E-LINK-NOT-FOUND`       | 1    | `links revoke` names a link the team hub doesn't have                                      |
| `W-LINK-RECONNECTING`    | n/a  | linked, but not `linked` within 15 s: the daemon keeps trying                              |
| `W-LINK-FORCED`          | n/a  | `unlink --force`: the token is still active on the team hub                                |
| `W-LINK-REVOKED`         | n/a  | `daemon status` after the team hub refused the link's credential: `unlinked`, `revoked`    |

Reused: `E-BAD-ARGUMENT`, `E-NEEDS-ANSWER`, `E-TOO-MANY-ATTEMPTS`, and for `links` `E-HUB-UNREACHABLE` and the operator-token errors ([`design/specs/cli-link.md`](../../design/specs/cli-link.md) §6.2). Each new code gets its catalogue row, its error page and its snapshots (ADR-0006 §5, ADR-0028 §6).

**The words are the Designer's.** No artboard shows linking. Before the build, the Designer writes `design/specs/cli-link.md`: the three states and their reasons, `daemon link`'s prompt and output, `daemon status`'s link block, the `links` commands and every code above. The words live in `commands/daemon/copy.ts` and `commands/links/copy.ts`, and the Designer reviews the snapshots on the PR.

### 10. The spec and the API

Every change is to the hub's API, none to a document schema, so it goes into spec 0.1 in place (ADR-0031 §8).

| Route                                   | Who                                     | Does                      |
| --------------------------------------- | --------------------------------------- | ------------------------- |
| `POST /api/v1/links`                    | no credential: the code is one          | exchange a link code (§4) |
| `GET /api/v1/links`                     | operator                                | list links (§4)           |
| `DELETE /api/v1/links/{name}`           | operator, or that link itself           | revoke a link (§4)        |
| `GET`, `PUT`, `DELETE /api/v1/upstream` | operator of a hub started with `--home` | the daemon's link (§8)    |

- **Existing routes that take a link principal** for its own apps: `POST /api/v1/manifests`, `POST /api/v1/apps/{app}/events`, `POST /api/v1/apps/{app}/heartbeat` and `GET /api/v1/apps/{app}/socket`.
- **`Idempotency-Key` on `POST /api/v1/apps/{app}/events`** is optional for every publisher: 1 to 128 visible ASCII characters, naming one event of that app for the event's retention (§6). The SDK can use it later to retry a publish safely.
- **`hub-api.schema.json`:** `PairingCodeRequest` and `PairingCode` gain `link`. New: `LinkRequest`, `LinkCreated`, `Link`, `LinkList`, `UpstreamRequest`, `Upstream`. `AuditActor` gains `link` (§12).
- **`problem-codes.json`:** `app_id_reserved` (422), `link_name_invalid` (422), `link_name_taken` (409), `link_not_found` (404), `idempotency_key_invalid` (400), `idempotency_key_reused` (409), `upstream_request_invalid` (422), `upstream_exists` (409), `upstream_unreachable` (502) and `upstream_unsupported` (502). `pairing_code_invalid` gains `reason: "wrong_kind"` for a code of the other kind.
- **README §8** lists the routes and the header.

### 11. Storage

One migration, `0020_links.sql` (0018 went to MCP OAuth, ADR-0034, and 0019 to sign-in links, ADR-0036):

- **`tokens`** is rebuilt with SQLite's table-rebuild steps, as `0013` did, keeping every row: `kind` also accepts `link`, a new `link TEXT` column is set exactly for that kind, and `app` stays set exactly for `app` and `ci`. `pairing_codes` is rebuilt in the same transaction, because it references `tokens`, and gains `link TEXT`, set for a link code.
- **`audit_log`** is rebuilt the same way so that `actor` accepts `link`. Rows are copied as they are, so the chain still verifies.
- **`events`** gains `idempotency_key TEXT`, with a unique index on `(app, idempotency_key)` where it isn't null.
- **The daemon's side**, empty on a team hub:

```sql
CREATE TABLE upstream (
  id         INTEGER PRIMARY KEY CHECK (id = 1),  -- at most one upstream
  hub        TEXT    NOT NULL,                     -- https://hub.team.dev
  link       TEXT    NOT NULL,                     -- the name the team hub gave
  token      TEXT    NOT NULL,                     -- the token's id on the team hub
  key_id     TEXT    NOT NULL,                     -- ADR-0030 §3
  sealed     BLOB    NOT NULL,                     -- the sealed kpl_hub_ secret
  created_at INTEGER NOT NULL
) STRICT;

CREATE TABLE upstream_apps (
  app TEXT PRIMARY KEY REFERENCES apps (app)       -- a shared local app
) STRICT;

CREATE TABLE upstream_outbox (
  event  TEXT PRIMARY KEY REFERENCES events (id),
  state  TEXT NOT NULL CHECK (state IN ('waiting', 'failed')),
  reason TEXT,                                     -- failed: expired, or the team hub's problem code
  CHECK ((state = 'failed') = (reason IS NOT NULL))
) STRICT;
```

The store port gains the reads and writes for these, and `AppTokens` returns a linked app's link tokens, so `CanReceiveCalls` reads them as it reads an app's own.

### 12. Audit

| Action               | Actor                        | `apps`          | `detail`                                                                                               | Written by                           |
| -------------------- | ---------------------------- | --------------- | ------------------------------------------------------------------------------------------------------ | ------------------------------------ |
| `token.code_created` | operator                     | none            | gains `link` for a link code                                                                           | `Access.CreatePairingCode`           |
| `link.created`       | link                         | none            | `{ "link": "ada", "code": "pc_…", "token": "tok_…", "prefix": "kpl_hub_3f9a", "replaced": ["tok_…"] }` | `Access.Link`                        |
| `link.revoked`       | operator, or the link itself | the link's apps | `{ "link": "ada", "tokens": ["tok_…"] }`                                                               | `Access.RevokeLink`, when it revokes |
| `contract.published` | app                          | the linked app  | unchanged                                                                                              | `Registry.Publish`                   |

- **A link acting as one of its apps is that app.** Its `contract.published` has actor `app`, `app` the linked id and `token` the link's token, as an app acts through its own token.
- **Only the link's own lifecycle has actor `link`.** The audit page names it with the link's name and adds no filter chip. The Designer adds its words to `design/specs/dashboard-audit.md`.

### 13. Tests and the "done when"

Tests come first.

| Where                | Tests                                                                                                                                                                                                                                                                                                                                                                                                          |
| -------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `domain`             | Link names: valid, a hyphen, 21 characters. `LinkName.App` and `LinkOf`. `ActsFor` for a link: its own prefix, another link's, a plain app, and `adam-notes` for link `ada`. `LinkedManifest`: golden files for an `http`, a `websocket` and an `mcp` app, members in their order. `RelayAnswer` for every outcome. `CanReceiveCalls` for a linked app with and without an active link token                   |
| `store/sqlite`       | Migrating from the previous schema keeps every token, code and audit row, and the chain verifies. The idempotency index. The upstream tables and the outbox, with retention keeping an event while its row waits                                                                                                                                                                                               |
| `core`, team side    | Link codes. The exchange: each kind of code at the wrong route, expired, used, and a second code replacing the first token. The reservation on `Pair` and MCP pairing. A link's publish: its own prefix only, `websocket` only, a 33rd app refused. `Idempotency-Key`: a repeat, and another body. `Admit` and `CanReceiveCalls` for links. Revoking by the operator and by the link itself. The audit entries |
| `core`, daemon side  | `Upstream` with a fake `UpstreamClient` and clock: outbox rows only for shared apps' valid events; forwarding order; a network failure stops it; `404` publishes then resends; `422` fails the row; `401` unlinks with `revoked`; expiry. Sessions follow local presence. The relay table. Unlink's steps, `--force`, and the team hub unreachable. Each state and its transitions                             |
| `transport/upstream` | Against an `httptest` team hub: the exchange, the publish, a forward with its header, the revoke. A session: the header and subprotocol, a ping every 30 s, a reconnect after 10 s without its answer, the backoff on a fake clock, and each close code to its result (`4001` unlinks)                                                                                                                         |
| `transport/httpapi`  | Golden files for every new route and problem. `POST /api/v1/links` is in the public list. A link token on every operator route is `403`. The header's parsing                                                                                                                                                                                                                                                  |
| `cmd/koopla-hub`     | `Upstream` and its routes exist only with `--home`. The shutdown order of §7                                                                                                                                                                                                                                                                                                                                   |
| `cli`                | `pretty`, `no-color` and `json` snapshots for `daemon link` (linked, reconnecting, each error), the prompt, `daemon unlink` (unlinked, forced, unreachable), `daemon status` in each state, and `links code`, `list` and `revoke`                                                                                                                                                                              |
| `dashboard`          | The audit log's `link` actor                                                                                                                                                                                                                                                                                                                                                                                   |

**The "done when": `e2e/test/link.test.ts`,** on real processes, in `make e2e`. A team hub `T`, and two daemons `A` (Ada) and `B` (Bo), each `koopla-hub --home <temp dir>` on its own loopback port, with `KOOPLA_HOME` set per daemon for the CLI. Each daemon reaches `T` through a TCP proxy the test controls.

1. On each daemon, pair the fixture app `echo` with `koopla pair --yes`: a `websocket` app in Node that serves `record` (slow when the test asks) and publishes `pinged`. On `T`, pair the fixture `sink`: an `http` app that serves `record` and publishes `tick`. Each appends its calls to an outbox file.
2. `koopla links code ada` and `koopla links code bo` on `T`. `koopla daemon link <proxy URL> --code … --app echo` on each daemon. `daemon status --json` says `linked`, with `echo` as `ada-echo` and `bo-echo`.
3. Rules. On `A`: `echo.pinged → echo.record`. On `T`: `ada-echo.pinged → sink.record`, `bo-echo.pinged → sink.record` and `sink.tick → ada-echo.record`.
4. **Done when 2.** Ada's `echo` publishes `pinged`: it gets the local rule's call, and `sink` gets one call whose `meta.event` is `T`'s event. `sink` publishes `tick`: Ada's `echo` gets the call.
5. **Done when 4.** Bo's `echo` got nothing in step 4. Bo's `echo` publishes `pinged`, and `sink` gets the call from Bo's rule. A third link, `mallory`, whose secret the test takes from `POST /api/v1/links`, gets `403` for publishing an event to `ada-echo`, opening `ada-echo`'s socket, publishing a manifest for `ada-x` and any operator route. Pairing an app `ada-echo` with an app code is `422 app_id_reserved`.
6. **Done when 5.** Once the calls settle, `A` has one `pinged` event and `T` one `ada-echo.pinged`. `A` recorded no event from `T`'s `tick`. Ada's `echo` got exactly one call from each rule. The test posts Ada's forward to `T` again as the operator, with the same `Idempotency-Key`: the same event id comes back, and `T` still has one.
7. **Done when 6.** With `record` slowed to 5 s, `sink` publishes `tick`. While the call runs, the test cuts the proxy's connections and refuses new ones. `T` records the call `interrupted`, and `daemon status` says `reconnecting`. Two more `tick`s: their deliveries are `pending` with no attempt, and `GET /api/v1/traffic` shows no failing call for `ada-echo`. Ada's `echo` publishes `pinged`, which waits in `A`'s outbox. The proxy accepts again. With no command run, the state becomes `linked`, both held calls reach Ada's `echo` as attempt 1, and `T` records the waiting `pinged` once.
8. **Done when 7.** `koopla daemon unlink` on `A`. `koopla links list` on `T` no longer lists `ada`. `A`'s local rule still runs, and a `bo-echo` round trip still works. A `tick` now is held for `ada-echo`: `pending`, no attempt. A new `koopla links code ada` and `koopla daemon link` on `A`, and the held call reaches Ada's `echo` as attempt 1.
9. **Done when 3.** The proxy sees only connections the daemons opened. Each daemon's `hub.json` URL is loopback. `T`'s `ada-echo` manifest has the `websocket` transport and no URL. A manifest from a link with the `http` transport is `403`.
10. **Done when 8.** `daemon status --json` is checked at each step: `linked`, `reconnecting`, `linked`, `unlinked`, `linked`.

### 14. Delivery

One PR, with this ADR as its first commit, together with the pointer lines in ADR-0007 §1, §2 and §6, ADR-0009 §5, ADR-0010 §2, ADR-0019 §2, ADR-0031 §3 and ADR-0032 §8, and the index row. Then the Designer's `design/specs/cli-link.md` and the audit page's words. The Engineer builds on the same branch, in this order:

1. **spec:** the schema definitions, the problem codes and README §8, and the types
2. **hub, the team's side:** `domain`, the migration and the store, `Access`, the reservation, `Events`' key, `Sessions.Admit`, `CanReceiveCalls`, the routes, the audit entries
3. **hub, the daemon's side:** `Upstream`, `transport/upstream`, the outbox in `Events.Publish`, `cmd`
4. **cli:** `daemon link`, `daemon unlink`, `daemon status`, the `links` commands, the codes and snapshots
5. **dashboard:** the audit log's `link` actor
6. **e2e:** the fixtures and `link.test.ts`
7. **docs:** `site/src/content/docs/team-hub-link.md` (linking, what the team sees, naming linked apps in shared rules, unlinking, revoking, `-32001`), a pointer from `local-daemon.md`, the CLI reference and error pages, and the `AGENTS.md` files of the root, `hub/`, `cli/` and `e2e/`

The Designer reviews the snapshots and the audit page before QA merges. The PR's `## Changelog` names `koopla daemon link` and `unlink`, the `links` commands, linked apps and the reservation of their ids, and `Idempotency-Key` on events.

### 15. What the build changed

The build kept to this ADR except where it found these. Each is in its section above too.

- **Linked ids are `<link>-<app>`, and link names have no hyphen** (§3). Spec 0.1's app id pattern allows no `--`, and v0.1.0 has shipped, so `ada--notes` could never be published. The reservation is by known link names instead of by `--`: pairing under a link's prefix is `app_id_reserved`, and a link code for a prefix an app already holds is `409 link_name_taken`. Shared ids are up to 42 characters. In rules, `on: ada-notes.note.saved`.
- **Errors the routes needed:** `idempotency_key_invalid` (400) for a malformed key; `upstream_unsupported` (502) for a team hub older than links; `pairing_code_invalid` with `reason: "wrong_kind"`. `PUT /api/v1/upstream` passes the team hub's `pairing_code_*` and `too_many_attempts` through with their status and code and a `detail` that names the team hub; any other refusal is `502 upstream_unreachable`. Without a link and without a code it is `422 upstream_request_invalid`.
- **`DELETE /api/v1/upstream` answers `200 UpstreamUnlinked`:** the link it undid, its apps by their linked ids, the events it sent or dropped, whether it was forced, and whether the team hub revoked the token.
- **The revoked link is kept** in `upstream_revoked` (its team hub, name and when), so `GET /api/v1/upstream` can say which link was revoked until the next link or unlink.
- **Storage:** the outbox's `event` references `events` with `ON DELETE CASCADE`, and retention skips events whose row is waiting. `tokens_by_link` indexes link tokens.
- **Core:** `Access.CreateLinkCode` is its own use case beside `CreatePairingCode`; `link` with `scopes` is refused in `httpapi`. `Events.PublishOnce` takes the key, and `Events` takes a `forward` hook that wakes `Upstream`. `core.Upstream` checks the team hub's address itself (`domain` parses no URLs). `transport/egress` gains `For(url)`, the checked client a WebSocket dial uses.

## Options considered

**Which hub runs a shared rule**

- **Shared rules are copied to each daemon and run there.** Every laptop would need the team's contracts and rules, each hub would have two rule sets, and one shared rule would run once per linked laptop, out of sight of the team's Events page and replay. Rejected.
- **The hub where the event starts runs the rule.** A rule on the daemon that calls a team app would need a new way for one hub to call another hub's app. Rejected.

**How local apps show up**

- **One app id for every developer's copy, with ADR-0031's newest session taking each call.** Ada's event could end up on Bo's laptop, which is calling the other's app. Rejected.
- **One id, many copies, with fan-out or with calls routed to the copy that sent the event.** Copies on different branches would flip one contract back and forth and set off auto-pause. A delivery per copy changes the delivery model, and who gets a call becomes a rule nobody wrote in git. Rejected for distinct ids.
- **Plain local ids, first link wins.** The second developer couldn't link. Rejected.
- **A separator outside the app id pattern,** such as `ada/notes` or `notes@ada`, or `--`, which the pattern doesn't allow either. Rules' `on` and `call` patterns or the app id pattern would change, which is a document schema change and so spec 0.2. Rejected for a single hyphen after a name that has none.
- **The developer picks each app's id on the team hub.** More to type, and the team hub would still need to check ownership. Rejected for the link's name as prefix.

**The credential**

- **Pairing each local app with an ordinary app code.** A code per app, and ADR-0007 §4's re-pairing would let anyone with a code take `ada-notes`. Rejected.
- **A link token that mints app tokens for its apps.** Two credentials, and two revocations, for one job. Rejected.
- **The developer names the link when linking, with a second secret that proves it's the same daemon next time.** A second secret, and names could be squatted before their owner links. Rejected for codes the operator names.
- **Link tokens in `GET /api/v1/tokens`.** The Settings page would have to show a token with no app, and dashboard pages for links are a non-goal. Rejected for `GET /api/v1/links`.

**The connection**

- **One socket for all of a link's apps.** Every frame would have to name its app, and sessions would need rules of their own. A session per app reuses ADR-0031 whole: presence, the hold, `interrupted`. Rejected.
- **Events over the socket.** ADR-0031 lets an app send only `ping`. A new method would change the binding for every app. Rejected for the existing route with `Idempotency-Key`.
- **`Idempotency-Key` was rejected in ADR-0013,** for calls the hub sends, which already carry the call id and `webhook-id`. An event has no id until the hub gives it one, so a header is the only place for a key without changing `event.schema.json`.
- **Sessions open whenever the link is up.** A closed local app would get calls the daemon can't deliver. Each would spend an attempt as `-32001` and show the app failing on the team hub: the "failed" ADR-0031 ruled out for offline apps. Rejected for sessions that follow local presence.
- **The relay answers an error for every local failure.** A local `timeout` or `interrupted` would come back as `app_error`, which is retried whatever the action's `idempotent` flag, so a non-idempotent action could run twice. Rejected for §5's table.
- **The daemon forwards nothing while the link is down.** Shared rules would silently miss those events. Rejected for the outbox.

**Loops**

- **A hop count or a cause on each event.** `event.schema.json` has no member for it, so it would be spec 0.2, and one-way flow already rules out loops between the hubs. Rejected (§6).

**Unlinking**

- **A message that tells the team hub to stop sending before the daemon closes,** so no call ever ends `interrupted` on unlink. A change to the binding, for a window of one round trip. Rejected.
- **Unlinking only on the daemon,** leaving the token for the team to revoke. The "done when" asks that unlinking revoke it. Rejected, with `--force` for when the team hub can't be reached.

## Consequences

- **A developer links once,** with a code the team operator made for their name. Shared rules then name their apps as `<name>-<app>`, one rule per developer who should take part.
- **The team hub never connects to a laptop,** and a link can't make it call a URL.
- **The team hub gains a principal, a token kind, a third public route and three routes,** and reserves the ids under each link's name for that link. A link code for a name whose prefix an app already has is refused (`link_name_taken`), so a link never takes over an app paired before it.
- **Linked apps look like desktop apps** on the team's dashboard, offline whenever the laptop or the local app is closed. Pages for links are a non-goal.
- **A shared rule can name a linked app only after its link has published it.**
- **Events cross the link once, upward.** A cycle that apps make by publishing from call handlers behaves as it does on one hub.
- **Calls to a closed local app are held on the team hub,** with no attempt spent, for up to 72 hours. A call in flight when the link drops is `interrupted`, and so is one written in the last round trip before an unlink.
- **Every event publisher may send `Idempotency-Key`.**
- **The daemon gains an outbox, a sealed secret and a client to its team hub,** and the hub binary gains `transport/upstream`, the second package that imports `coder/websocket`.
- **Relayed calls appear in both hubs' call logs.**
- **A team hub older than this ADR** answers `404` on `/api/v1/links`, which the CLI reports as `E-LINK-UNSUPPORTED`.
- **The audit log gains the `link` actor,** and the dashboard names it.
- **The older ADRs point here:** ADR-0007 §1, §2 and §6, ADR-0009 §5, ADR-0010 §2, ADR-0019 §2, ADR-0031 §3 and ADR-0032 §8.

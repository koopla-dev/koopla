# CLI: `koopla pair`, every state (BORG-401)

The "koopla pair" artboard (`artboards/cli/pair.png`, `source/CliPair.dc.html`) shows one state: a first pairing with a hub found on localhost. The "koopla --help and errors" artboard (`source/CliHelp.dc.html`) shows the unreachable-hub error. This spec is the target for everything else: the other places a hub can be found, a paused rule, re-pairing, the warnings, each error, and the flags. Where it changes a board, it says why, and "Known issues in the canvas" in [`../README.md`](../README.md) lists the change.

It builds on [`cli/OUTPUT.md`](../../cli/OUTPUT.md), the kit's spec, and on [ADR-0016](../../docs/adr/0016-koopla-pair-finding-the-hub-contract-check-and-the-token.md), which decides how pair finds the hub, checks the rules and writes the token. Samples are pretty mode shown without ANSI, as in OUTPUT.md. Styles are named by role: **bold** subject, _dim_ (bright black) detail, green commands, blue URLs and paths outside the detail. Every sample fits 80 columns. Sample data is made up.

---

## 1. The first pairing (the artboard)

```text

  Pair shop with a hub

› Hub address (found one running on localhost:7400) http://localhost:7400
› Pairing code (Settings › Pairing in the dashboard) KPL-7Q4-M2X
✓ Code accepted · single use, now spent
✓ Published shop@2.4.1  3 actions · 2 events
✓ 2 rules use shop · all compatible

✓ token saved to .env.local as KOOPLA_TOKEN · already in .gitignore

  ✓ shop is paired with hub.local
    scopes      actions:serve · contracts:publish · events:publish
    dashboard   http://localhost:7400/apps/shop

The SDK connects when your app starts, so restart it if it's running.
```

Line by line, where the board leaves a choice open:

- **Header:** `Pair <app> with a hub`, the whole line bold, at indent 2, as on the board. No version line: the board has none, and the header names the job.
- **The three step lines** come from one `201` (ADR-0016 §4), under one spinner, `Checking the code`. They print together when it returns.
  - `Code accepted` has no subject, so its detail follows `·`, as on the board.
  - `Published shop@2.4.1` ends with its subject, so its detail follows two spaces. That is the style guide's own sample (OUTPUT.md §4), which wins over the pair board's `·`.
  - The rules line is the style guide's sample: `2 rules use shop · all compatible`. One rule: `1 rule uses shop · compatible`. None: `✓ No rules use shop yet`, with no detail. Paused: §3.
- **The token line** is the board's, with `.env.local` bold and the rest dim, joined by one space: `as KOOPLA_TOKEN` finishes the sentence, so it isn't a detail column. Its variants are in §4.
- **The paired block** is a status line at indent 2, then the kit's key-value block (OUTPUT.md §9.6) at indent 4: keys dim, padded to the longest key plus 3 (`dashboard` + 3), values in default fg, the link blue.
  - **`✓`, not the board's green `●`.** `●` means live or online, and only that (OUTPUT.md §1). The app isn't online yet: it connects when it next starts. In plain mode `●` would print `live`, which isn't true. `✓` prints `ok`.
  - **Scopes** are the response token's, sorted and joined by `·`, never the board's sample two. A default code grants three, as above.
  - **dashboard** is `<hub>/apps/<app>`, with the hub's path kept (ADR-0016 §2).
- **The closing line** is a closing hint (OUTPUT.md §9.7), dim: `The SDK connects when your app starts, so restart it if it's running.` The board's `Run npx koopla dev to watch traffic.` names a P4 command, and a hint names a command only once it's registered, as Next steps and help do. When BORG-423 registers `dev`, the line becomes the board's: `The SDK connects when your app starts. Run npx koopla dev to watch traffic.` with the command green. "Restart" is new: an app that's already running read its environment at start, so it won't see the token until it restarts.

## 2. Finding the hub

### 2.1 The prompt's hint, per source

ADR-0016 §2 probes at most one address, then offers it as the default of "Hub address". The hint says where it was found, so the user knows what Enter takes:

| Source                       | Hint                                                          |
| ---------------------------- | ------------------------------------------------------------- |
| `http://localhost:7400`      | `(found one running on localhost:7400)`, as on the board      |
| `KOOPLA_HUB` in the env      | `(found one running on hub.acme.internal, from KOOPLA_HUB)`   |
| `KOOPLA_HUB` in `.env.local` | `(found one running on hub.acme.internal, from .env.local)`   |
| `--hub <url>`                | `(from --hub)`. Nothing is asked: the answered line prints    |
| `--yes`, with any source     | the source's hint. Nothing is asked: the answered line prints |

- **The address in a hint** drops its scheme when it is the one a bare address gets (`http://` on loopback, `https://` elsewhere, ADR-0016 §2), so typing the hint back gives the same hub. Otherwise it is the full address: `(found one running on http://hub.lan:7400, from KOOPLA_HUB)`. A path stays: `acme.dev/koopla`.
- **The answer** is the normalised address in blue, the kit's `link` answer.
- **A long hint wraps** at a space with the kit's hanging indent (OUTPUT.md §8). The address is never cut.
- **Before the probe,** the spinner reads `Looking for a hub`, as on the help board. It shows only after 100 ms, so a quick localhost answer doesn't flash.
- **A typed answer that differs from the default** is probed before the code is asked, under the spinner `Looking for a hub at hub.lan`. If it answers, nothing more prints. If not, the run stops with §6's error for that answer.

### 2.2 Nothing answers: the help board

The help board's state, exactly, for the default address:

```text

  ✕ Can't reach a hub at http://localhost:7400
    Nothing is listening on port 7400.

    Try
    · start one: docker run -p 7400:7400 koopla/hub
    · or use another hub: koopla pair --hub https://hub.acme.internal

  E-HUB-UNREACHABLE · koopla.dev/docs/errors/hub-unreachable
```

- **Nothing is asked first, and the header doesn't print:** the error is the first thing on screen, as on the board. So the header prints once a hub answers, right before "Hub address". ADR-0016 §7 has its steps 3 and 4 in that order.
- **The why** follows the reason, as the kit already writes it: `Nothing is listening on port 7400.`, `No address found for hub.acme.internal.`, `The TLS handshake with hub.acme.internal failed.`, `hub.acme.internal didn't answer in time.`
- **A configured address** adds where it came from to the why, and its tries change, because "start one" may be wrong for a remote hub. `details.source` carries the source in JSON.

  | Source                       | Why, after the reason                   | Try                                                                                                                                          |
  | ---------------------------- | --------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
  | localhost                    | none                                    | the board's two                                                                                                                              |
  | `KOOPLA_HUB` in the env      | `KOOPLA_HUB points here.`               | `· check the address in KOOPLA_HUB` · `· or use the local hub: koopla pair --hub http://localhost:7400`                                      |
  | `KOOPLA_HUB` in `.env.local` | `KOOPLA_HUB in .env.local points here.` | `· check KOOPLA_HUB in .env.local` · `· or use the local hub: koopla pair --hub http://localhost:7400`                                       |
  | `--hub`, or a typed answer   | none                                    | loopback: `· start one: docker run -p <port>:7400 koopla/hub`, with the address's port. Elsewhere: `· check that a hub runs at that address` |

  The "local hub" try is left out when the configured address is already `http://localhost:7400`.

- **A timed-out exchange** (30 s, ADR-0016 §3) uses the same headline. The why is `<host> didn't answer in time. The code may be spent.` and the tries are `· run it again: koopla pair` and `· if the code is spent, get a new one in Settings › Pairing`.

### 2.3 Plain HTTP: `W-PLAIN-HTTP`

Prints after the "Hub address" line and before "Pairing code", so the user can stop with Ctrl-C before a code is spent:

```text
› Hub address (found one running on http://hub.lan:7400, from KOOPLA_HUB)
  http://hub.lan:7400
! The token will cross the network unencrypted  plain HTTP to hub.lan
    Fine on a network you trust. Otherwise serve the hub over HTTPS first.
› Pairing code (Settings › Pairing in the dashboard)
```

- The warning line names the risk, the detail names the host. The fix line is default fg at indent 4, the kit's warning-with-fix shape (OUTPUT.md §9.3).
- It doesn't ask to continue: a LAN or Docker hub is plain HTTP until P3 (ADR-0016 §2), and a question would only teach people to press Enter.
- JSON: `{ "code": "W-PLAIN-HTTP", "message": "The token will cross the network unencrypted. Fine on a network you trust. Otherwise serve the hub over HTTPS first.", "hub": "http://hub.lan:7400" }`.
- Catalogue summary: `The token comes back over plain HTTP from a hub that isn't on this machine.`

## 3. A rule the new version pauses

Pairing has happened, so the token is saved and the paired block prints (ADR-0016 §4). When the new version breaks a rule that uses it, the hub pauses that rule in the same step and holds its events (ADR-0022 §3, §6). The rules line turns red, and the error block lists each paused rule and the changes it uses:

```text
✓ Code accepted · single use, now spent
✓ Published shop@2.4.1  3 actions · 2 events
✕ 2 rules use shop · 1 paused by 2.4.1

✓ token saved to .env.local as KOOPLA_TOKEN · already in .gitignore

  ✓ shop is paired with hub.local
    scopes      actions:serve · contracts:publish · events:publish
    dashboard   http://localhost:7400/apps/shop

  ✕ shop@2.4.1 breaks 1 rule that uses it
    shop is paired, and the hub paused the rule. Its events are held for up to
    72 hours. It resumes when the rule is updated or shop restores what it uses.

    invoice-on-order   shop.order.paid → invoicer.create_invoice
    · payload.customer.billing  removed · read by map.billTo
    · payload.total             number → string · read by map.amount, map.tax

    Try
    · change the rule, then: koopla rules apply
    · or make shop's contract fit the rule again, and bump its version

  E-RULES-INCOMPATIBLE · koopla.dev/docs/errors/rules-incompatible
```

- **It stays an error, exit 1.** Nothing is lost yet, but the rule's events expire 72 hours after they arrive (ADR-0022 §7), so someone has to act, and a script that pairs has to notice. The code stays `E-RULES-INCOMPATIBLE`: the rule doesn't fit the new contract, and pausing is what the hub did about it.
- **The rules line** keeps the compatible line's shape, `✕` red, `N rules use shop · K paused by <version>`. It doesn't list the rules: the error block does, once.
- **The changes go in the error block, not under the rules line.** The block is what the user reads last and acts on, and it already has the problem layout `E-MANIFEST-INVALID` uses (OUTPUT.md §5). Printing them in both places would double every line.
- **The why** says what the hub did and how it ends, in the order the user needs it: the app is paired, the rule is paused, its events are held for up to 72 hours, and it resumes when the rule is updated or the app restores what it uses. Several rules: `shop is paired, and the hub paused the rules. Their events are held for up to 72 hours. Each resumes when it is updated or shop restores what it uses.` Pinning is left out: it's a dashboard action (BORG-412, BORG-413), and the CLI has no command for it.
- **Per paused rule:** its name bold at indent 4, then the flow dim (`<on> → <call>`, the `→` glyph). Under it, one item per breaking change the rule uses, in the hub's order: dim `·`, the field, padded to the longest field in the block plus 2 (capped at 32, OUTPUT.md §8), then the change in default fg, then the map entries that use it, dim, after `·`. The change is needed to act, so it isn't dim. A blank line separates two rules. Nothing is capped.
- **The field** is named as the rule meets it, from the finding's `at` and `path`: `payload.total` for a field of the event's payload, `input.qty` for a field of the action's input, `payload` or `input` for the whole value. A removed or added event or action is `event refund.created` or `action restock`. A rule has one event and one action, so `payload` and `input` are never ambiguous, and the flow above names them.
- **The change** is the finding's `reason`, as the hub words it: `removed`, `number → string`, `now required`.
- **The map entries** are the finding's `fields` for this rule, each as `map.<name>`, joined by `, `: `read by map.billTo` for a payload field, `set by map.qty` for an input field. A rule that uses the change as a whole (its event or action, or a newly required input it doesn't map) has none, and the item ends with the change:

  ```text
      mail-on-refund   shop.refund.created → mailer.send_email
      · event refund.created      removed

      restock   warehouse.item.returned → shop.restock
      · input.reason              now required
      · input.qty                 string → integer · set by map.qty
  ```

- **Untrusted text:** rule names, fields, reasons and map entries come from the hub, and are cleaned as OUTPUT.md §8 sets.
- **Headline:** `shop@2.4.1 breaks 1 rule that uses it`, `breaks 3 of the 5 rules that use it` when some still pass, or `breaks all 2 rules that use it`.
- **Counts** in the rules line are bold, as on the board (`✓ 2 rules use shop`). In a rule's flow the app and event or action names are dim and `→` is default fg (OUTPUT.md §1).
- **Tries:** the `rules apply` try appears only once BORG-402 registers the command, the same rule as Next steps. Until then the second try stands alone, without `or `. It has no command: the fix is in the app's code or `koopla.json`, and the SDK publishes the new version when the app starts. Either way the rule resumes and its held events run (ADR-0022 §4).
- **No closing line.** The error block ends the output, and its tries are the next step. Exit 1.
- **JSON** is ADR-0016 §8's result with `"ok": false`, `rules.paused` filled with the hub's `PausedRule`s unchanged (`rule`, `on`, `call` and `findings`, each `{ code, effect, at, path, reason, rules }`), `rules.compatible` as `using` minus the paused ones, and the `error` object, whose `paused` is the same list.

## 4. The token line

`.env.local` is the subject, bold. Everything after it is dim, except a replaced token's aside.

| Case                                   | Line                                                                                     |
| -------------------------------------- | ---------------------------------------------------------------------------------------- |
| created or appended, already ignored   | `✓ token saved to .env.local as KOOPLA_TOKEN · already in .gitignore` (the board)        |
| `.gitignore` gets the line             | `… as KOOPLA_TOKEN · added to .gitignore`                                                |
| `.gitignore` is created                | `… as KOOPLA_TOKEN · added to a new .gitignore`                                          |
| `KOOPLA_HUB` written too (ADR-0016 §5) | `… as KOOPLA_TOKEN and KOOPLA_HUB · already in .gitignore`                               |
| a token was there (re-pairing)         | `✓ token replaced in .env.local as KOOPLA_TOKEN · already in .gitignore`, then the aside |

**The replaced-token aside** is a line at indent 2 in default fg, with the old prefix bold. Revoking it is something to act on, so it isn't dim:

```text
✓ token replaced in .env.local as KOOPLA_TOKEN · already in .gitignore
  The old token kpl_live_9c1e still works. Revoke it in Settings › Pairing.
```

- When the old value isn't an app token, no prefix is shown (ADR-0016 §5): `  The old KOOPLA_TOKEN wasn't an app token, so there's nothing to revoke.`
- When the old token is the one just written (the same value), there's no aside. It can't happen with a fresh code, so it isn't designed further.
- `--json`: `env_file.change` is `updated` and `env_file.replaced` is the prefix.

### 4.1 Shadowed variables: `W-ENV-SHADOWED`

Prints right after the token line, one warning per variable, each with its fix line:

```text
✓ token replaced in .env.local as KOOPLA_TOKEN · already in .gitignore
  The old token kpl_live_9c1e still works. Revoke it in Settings › Pairing.
! KOOPLA_TOKEN is also set in the environment, and wins over .env.local
    The app will use that one, not the new token. Run unset KOOPLA_TOKEN
! KOOPLA_HUB in the environment points at http://localhost:7400
    The app will connect there, not to hub.acme.internal. Run unset KOOPLA_HUB
```

- The variable is the subject, bold. `unset …` is green, a command to copy. Shells without `unset` (fish) still read it as the instruction.
- `KOOPLA_HUB` warns only when the environment's hub isn't the one paired with (ADR-0016 §5). Its value is a hub address, not a secret, so it prints. `KOOPLA_TOKEN`'s value never prints, in any mode.
- JSON: `{ "code": "W-ENV-SHADOWED", "message": "…", "variable": "KOOPLA_TOKEN" }`, plus `"value"` for `KOOPLA_HUB`.
- Catalogue summary: `The environment sets a variable that overrides what pair wrote to .env.local.`

## 5. Flags and help

The ADR's names stay: `--hub` and `--code` say what they answer, and `--hub` is already on the help board.

| Flag            | Answers                            | Notes                                                                                                                                                             |
| --------------- | ---------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `--hub <url>`   | "Hub address". Probed, never asked | an invalid address is `E-BAD-ARGUMENT` (exit 2): headline `--hub hub.acme.internal?x=1 isn't a hub address`, why `Use http:// or https://, with no query.`        |
| `--code <code>` | "Pairing code"                     | normalised and checked locally first (ADR-0016 §4). Invalid: `E-BAD-ARGUMENT`, headline `--code KPL-7Q4 isn't a pairing code`, why `Codes look like KPL-7Q4-M2X.` |
| `--yes`         | "Hub address" with the hub found   | global. Doesn't answer the code, which has no default: without `--code` it's `E-NEEDS-ANSWER`                                                                     |

**Invalid answers in place** (OUTPUT.md §7), never spending one of the hub's attempts:

- `✕ hub.acme.internal?x=1 isn't a hub address · use http:// or https://, with no query`
- `✕ KPL-7Q4 isn't a pairing code · codes look like KPL-7Q4-M2X`

**Per-command help** (`koopla pair --help`) is the router's generated help, as for every command: `Options` lists `--hub <url>` (`The hub's address, instead of looking for one`) and `--code <code>` (`The pairing code from Settings › Pairing`), and `Global options` lists the kit's global flags.

## 6. Errors

Every error has the layout of OUTPUT.md §5. Each why says whether the code was spent, because that decides whether the user needs a new one. Codes and exits are ADR-0016 §8's.

| Code                     | Headline                                                              | Why                                                                                                                              | Try                                                                                                                                                                                                                               |
| ------------------------ | --------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `E-MANIFEST-MISSING`     | `No koopla.json in this folder`                                       | `pair publishes this app's koopla.json, so it runs in the app's root.`                                                           | `· describe this app first: koopla init`                                                                                                                                                                                          |
| `E-NOT-A-HUB`            | `http://localhost:3000 isn't a Koopla hub`                            | `It answered 200 where a hub asks for a token.` Redirect: `It redirects to <url>, and pair doesn't follow redirects.`            | `· use the hub's address: koopla pair --hub http://localhost:7400`. When the address is already `http://localhost:7400`: `· check what runs on port 7400` and `· or use another hub: koopla pair --hub https://hub.acme.internal` |
| `E-PAIRING-CODE-INVALID` | `The hub at http://localhost:7400 doesn't know KPL-7Q4-M2X`           | `It may be mistyped, or from another hub. The code isn't spent.`                                                                 | `· check it, or get a new one in Settings › Pairing, then: koopla pair`                                                                                                                                                           |
| `E-PAIRING-CODE-EXPIRED` | `KPL-7Q4-M2X has expired`                                             | `A code lasts 10 minutes.`                                                                                                       | `· get a new one in Settings › Pairing, then: koopla pair`                                                                                                                                                                        |
| `E-PAIRING-CODE-USED`    | `KPL-7Q4-M2X was already used`                                        | `A code pairs one app, once.`                                                                                                    | as expired                                                                                                                                                                                                                        |
| `E-TOO-MANY-ATTEMPTS`    | `The hub is refusing codes for 42s`                                   | `Too many codes failed in the last minute. Yours isn't spent.`                                                                   | `· wait, then run it again: koopla pair --code KPL-7Q4-M2X`                                                                                                                                                                       |
| `E-SCOPE-MISSING`        | `This code doesn't grant events:publish`                              | `shop's koopla.json needs it. A token keeps its scopes for life.`                                                                | `· create a code that grants it in Settings › Pairing, then: koopla pair`                                                                                                                                                         |
| `E-VERSION-CONFLICT`     | `The hub already has shop@2.4.1, and it's different`                  | `A published version can't change. The code isn't spent.`                                                                        | `· bump version in koopla.json, then: koopla pair --code KPL-7Q4-M2X`                                                                                                                                                             |
| `E-MANIFEST-INVALID`     | `The hub refused koopla.json`                                         | `The code isn't spent.` Then the problems, as in `init`                                                                          | `· fix it, then: koopla pair --code KPL-7Q4-M2X`                                                                                                                                                                                  |
| `E-MANIFEST-INVALID`     | local, before anything is asked: `koopla.json isn't a valid manifest` | `pair publishes this app's koopla.json, so it has to be valid. Nothing was sent.` Then the problems                              | `· fix it, then: koopla pair`                                                                                                                                                                                                     |
| `E-MANIFEST-YAML`        | `This app has koopla.yaml, and pair publishes koopla.json`            | `The SDK reads koopla.json only.`                                                                                                | `· convert it to koopla.json, then: koopla pair`                                                                                                                                                                                  |
| `E-HUB-ERROR`            | `The hub couldn't pair shop`                                          | the problem's `detail`, cleaned, then `(<problem code>)`                                                                         | `· run it again: koopla pair`                                                                                                                                                                                                     |
| `E-ENV-FILE-TRACKED`     | `Git tracks .env.local, so the token would be committed`              | `pair won't write a secret to a tracked file. The code isn't spent.`                                                             | `· stop tracking it: git rm --cached .env.local` · `· then: koopla pair`                                                                                                                                                          |
| `E-FILE-UNWRITABLE`      | `Can't write .env.local`                                              | before the exchange: the reason (`It's read-only.`, `It's a folder.`, `This folder is read-only.`), then `The code isn't spent.` | `· fix its permissions, then: koopla pair`                                                                                                                                                                                        |
| `E-FILE-UNWRITABLE`      | `Can't write .env.local, and the code is spent`                       | after the exchange: `The new token kpl_live_3f9a exists, but isn't saved anywhere.`                                              | `· revoke kpl_live_3f9a in Settings › Pairing` · `· fix the file, then pair with a new code: koopla pair`                                                                                                                         |

- **The code in a try** (`--code KPL-7Q4-M2X`) appears only where the code is still good: a version conflict, an invalid manifest, too many attempts. The code isn't a long-lived secret, so it may print (ADR-0007 §4: 10 minutes, single use).
- **`.gitignore`** is named in place of `.env.local` when it's the file that can't be written.
- **The hub's own text** (`detail`, problem messages) is cleaned as OUTPUT.md §8 sets.
- **`E-NEEDS-ANSWER`** is the kit's. For the code: `answer it with: --code <value>`.
- **Ctrl-C** prints nothing and exits 130. Before the exchange nothing is written and the code isn't spent (ADR-0016 §7).

## 7. Long and odd data

- **Long hub addresses and app ids** are atomic (OUTPUT.md §8): the line wraps, and the address is never cut. `hub.name` is a subject, never truncated.
- **An answered prompt whose answer is wider than the line** keeps the question and its hint whole on the first line, and puts the answer on its own line at indent 2 (OUTPUT.md §8). The hint is never split: `› Hub address (from --hub)`, then the address.
- **Plain mode** uses the kit's plain rules in the paired block too: the status line starts at column 0 with its word (`ok    shop is paired with hub.local`), the keys sit under the word column, and the scopes are joined by `, ` (OUTPUT.md §1).
- **A hub with a path** shows it everywhere: hint, answer, dashboard link (`https://acme.dev/koopla/apps/shop`).
- **Untrusted text:** `hub.name`, rule names and every hub message are cleaned before printing. Covered by a snapshot with an ANSI-injection hub name.
- **Counts** pluralise: `1 action · 1 event`, `0 events`, `1 rule uses shop`.

## 8. Snapshots for the build

ADR-0016 §9 lists the command tests. Each state below gets `pretty`, `no-color` and `json` snapshots in `cli/test/__snapshots__/commands/pair.<state>.<mode>.txt`, and the Designer reviews the pretty ones against this spec and the boards:

`first-pair` (the board), `unreachable` (the help board), `hub-flag`, `koopla-hub-env`, `koopla-hub-env-file`, `typed-hub`, `plain-http`, `no-rules`, `one-rule`, `rule-paused`, `rules-paused-several`, `re-pair`, `re-pair-not-app-token`, `env-shadowed`, `gitignore-added`, `gitignore-created`, `hub-written`, `yes-code-no-tty`, `needs-answer`, `hub-name-injection`, one per reason and source of `E-HUB-UNREACHABLE` in §2.2, and one per error of §6.

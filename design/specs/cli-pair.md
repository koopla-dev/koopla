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
    · start one: docker run -p 127.0.0.1:7400:7400 koopla/hub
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
- Catalogue summary: `A token crosses plain HTTP to or from a hub that isn't on this machine.` An MCP server's bearer token gets the same code with its own message (§9.7.4).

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

| Flag             | Answers                                      | Notes                                                                                                                                                             |
| ---------------- | -------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `--hub <url>`    | "Hub address". Probed, never asked           | an invalid address is `E-BAD-ARGUMENT` (exit 2): headline `--hub hub.acme.internal?x=1 isn't a hub address`, why `Use http:// or https://, with no query.`        |
| `--code <code>`  | "Pairing code"                               | normalised and checked locally first (ADR-0016 §4). Invalid: `E-BAD-ARGUMENT`, headline `--code KPL-7Q4 isn't a pairing code`, why `Codes look like KPL-7Q4-M2X.` |
| `--yes`          | "Hub address" with the hub found             | global. Doesn't answer the code, which has no default: without `--code` it's `E-NEEDS-ANSWER`                                                                     |
| `--mcp <url>`    | nothing: it pairs an MCP server              | §9. With it, pair reads no `koopla.json` and writes no file                                                                                                       |
| `--app <id>`     | "App id", with `--mcp` only                  | §9.1. Without `--mcp`: `E-BAD-ARGUMENT`, headline `--app only names an MCP server`, why `Use it with --mcp <url>. This app's id comes from its koopla.json.`      |
| `--bearer-stdin` | "Bearer token", with `--mcp` only            | §9.7.3. Reads the MCP server's bearer token from a pipe. No flag takes the token as a value                                                                       |
| `--oauth`        | "Sign in with a browser?", with `--mcp` only | §9.8.2. Signs the hub in to the MCP server with OAuth. Not with `--bearer-stdin`                                                                                  |

**Invalid answers in place** (OUTPUT.md §7), never spending one of the hub's attempts:

- `✕ hub.acme.internal?x=1 isn't a hub address · use http:// or https://, with no query`
- `✕ KPL-7Q4 isn't a pairing code · codes look like KPL-7Q4-M2X`

**Per-command help** (`koopla pair --help`) is the router's generated help, as for every command: `Options` lists `--hub <url>` (`The hub's address, instead of looking for one`), `--code <code>` (`The pairing code from Settings › Pairing`), `--mcp <url>` (`Pair the MCP server at this address instead of this app`), `--app <id>` (`The MCP server's app id, with --mcp`), `--bearer-stdin` (`Read the MCP server's bearer token from stdin, with --mcp`) and `--oauth` (`Sign the hub in to the MCP server in a browser, with --mcp`), and `Global options` lists the kit's global flags.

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

## 9. MCP servers: `koopla pair --mcp <url>`

[ADR-0025 §7](../../docs/adr/0025-mcp-servers-as-apps-lifecycles-tools-versions-and-pairing.md#7-pairing-an-mcp-server) pairs an MCP server reached over streamable HTTP. The hub lists the server's tools and publishes them as the app's actions, so pair sends only an app id and the address. No secret comes back, so pair reads no `koopla.json`, writes no `.env.local` and touches no `.gitignore`: it runs in any folder. It finds the hub as §2 does, with the same `--hub`, `--code` and `--yes`. A stdio server isn't paired: the hub's operator declares it in the hub's MCP config.

### 9.1 The first pairing

```text

  Pair an MCP server with a hub

› Hub address (found one running on localhost:7400) http://localhost:7400
› App id (from mailer.acme.internal) mailer
› Pairing code (Settings › Pairing in the dashboard) KPL-7Q4-M2X
✓ Code accepted · single use, now spent
✓ Published mailer@1.0.0  2 actions from 2 tools
✓ No rules use mailer yet

  ✓ mailer is paired with hub.local
    server      https://mailer.acme.internal/mcp
    scopes      actions:serve
    dashboard   http://localhost:7400/apps/mailer

The hub checks mailer's tools every 30 seconds and publishes each change.
```

- **Header:** `Pair an MCP server with a hub`, bold at indent 2, printed once a hub answers, as in §1. The app id isn't known yet when it prints, and the address is in the paired block.
- **"App id"** comes between "Hub address" and "Pairing code". The answer is bold. Its hint says where the default came from, or what an id looks like when there is none:

  | Source                                         | Hint                                      | Enter takes |
  | ---------------------------------------------- | ----------------------------------------- | ----------- |
  | `--app mailer`                                 | `(from --app)`. Nothing is asked          | n/a         |
  | the address's host suggests one                | `(from mailer.acme.internal)`             | that id     |
  | it suggests none (`http://127.0.0.1:4101/mcp`) | `(lowercase letters, digits and hyphens)` | nothing     |
  - **The suggestion** is the host's first label when it is an app id and isn't `localhost`, `mcp`, `api` or `www`: `mailer` for `https://mailer.acme.internal/mcp`, none for `https://mcp.acme.com/mailer`, `http://localhost:4101/mcp` or an IP address.
  - **`--yes`** takes the suggestion. With none, and without a terminal, it's `E-NEEDS-ANSWER` with `answer it with: --app <value>`.
  - **An invalid answer** is asked again in place (OUTPUT.md §7): `✕ Mailer isn't an app id · use lowercase letters, digits and hyphens, starting with a letter`.

- **No `W-PLAIN-HTTP`:** nothing secret comes back over the connection. It returns only when a bearer token goes to the hub (§9.7.4).
- **The published line** counts the actions the hub kept and the tools the server lists: `Published mailer@1.0.0  2 actions from 2 tools`, singular `1 action from 1 tool`. An MCP server has no events, so there is no events detail. The hub picks the version (ADR-0025 §5).
- **Re-pairing a server whose tools haven't changed** publishes nothing: `✓ Already published mailer@1.0.0  2 actions from 2 tools`. A changed URL alone is a new patch version, and the line reads `Published mailer@1.0.1`.
- **The rules line** is §1's.
- **No token line.** The hub keeps the token's secret to itself (ADR-0025 §7), so there's nothing to save or show. The paired block's `scopes` are the response token's, `actions:serve` only. Its `server` row is the address as sent, blue: the URL with its host in lower case.
- **The closing line** is dim: the hub syncs the tools from now on, so nothing needs restarting, unlike §1's.

### 9.2 Skipped tools and dropped patterns

A tool that can't be an action is skipped, and a pattern the hub can't check portably is dropped (ADR-0025 §3). Each gets a warning under the published line, at indent 2, as init's warnings sit under their step (OUTPUT.md §9.3). Under each, dim, is what the hub reported, as it worded it. One fix line, default fg at indent 4, closes each kind:

```text
✓ Published mailer@1.0.0  1 action from 3 tools
  ! 2fa-verify isn't an action
    "2fa-verify" becomes "2fa_verify", which starts with a digit
  ! files.read isn't an action
    inputSchema's $ref "#/$defs/Path" names nothing in it
    Rules can't call them. Fix them on the server, and the next sync adds them.
  ! send_email has a pattern the hub can't check
    /actions/send_email/input/properties/to/pattern
    must be a portable pattern: "(?!" at character 2 is a lookahead
  ! send_email has a pattern the hub can't check
    /schemas/send_email_Handle/pattern
    must be a portable pattern: "(?i)" at character 2 is a flag group
    The server still checks them. Portable patterns let the hub check them too.
✓ No rules use mailer yet
```

- **The tool** is the subject, named as the server lists it, since that's the name its author knows. The action name doesn't exist for a skipped tool.
- **A dropped pattern** names where it was in the published manifest, then the checker's reason. The manifest accepts more than the server there, and the server still checks its own pattern, so it is a warning, not an error.
- **One tool:** `Rules can't call it. Fix it on the server, and the next sync adds it.` One pattern: `The server still checks it. A portable pattern lets the hub check it too.`
- **They don't fail the run.** Exit 0, as init's warnings.
- **Codes:** `W-MCP-TOOL-SKIPPED` (`An MCP server's tool can't be an action, so rules can't call it.`) and `W-MCP-PATTERN-DROPPED` (`A tool's pattern isn't portable, so the hub dropped it and accepts more there than the server does.`).
- **JSON:** `{ "code": "W-MCP-TOOL-SKIPPED", "message": "2fa-verify isn't an action. Rules can't call it. Fix it on the server, and the next sync adds it.", "tool": "2fa-verify", "skip": "name_invalid", "reason": "…" }`, and `{ "code": "W-MCP-PATTERN-DROPPED", "at": "/actions/send_email/input/properties/to/pattern", "message": "…", "tool": "send_email", "reason": "…" }`.

### 9.3 A rule the new version pauses

A removed tool is a removed action, a breaking change, so re-pairing a server that lost one pauses every rule that calls it (ADR-0025 §4). The output is §3's, with two changes: there is no token line, and the second try names the server, since the hub, not a person, bumps the version:

```text
✓ Code accepted · single use, now spent
✓ Published mailer@2.0.0  1 action from 1 tool
✕ 1 rule uses mailer · 1 paused by 2.0.0

  ✓ mailer is paired with hub.local
    server      https://mailer.acme.internal/mcp
    scopes      actions:serve
    dashboard   http://localhost:7400/apps/mailer

  ✕ mailer@2.0.0 breaks 1 rule that uses it
    mailer is paired, and the hub paused the rule. Its events are held for up to
    72 hours. It resumes when the rule is updated or mailer restores what it
    uses.

    receipt-on-order   shop.order.paid → mailer.send_receipt
    · action send_receipt  removed

    Try
    · change the rule, then: koopla rules apply
    · or put back what it uses in mailer's tools, on the server

  E-RULES-INCOMPATIBLE · koopla.dev/docs/errors/rules-incompatible
```

Several rules: `· or put back what they use in mailer's tools, on the server`. Exit 1, as §3.

### 9.4 Errors

Each has OUTPUT.md §5's layout. A try that runs pair again repeats `--mcp` and the app id, so it pairs the same server under the same id.

| Code                | Headline                                                                  | Why                                                                                                     | Try                                                                                                                                                                                                                                                                                                              |
| ------------------- | ------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `E-BAD-ARGUMENT`    | `--mcp npx -y @acme/mailer-mcp isn't an MCP server's address`             | `Use the http:// or https:// address it serves streamable HTTP at.`                                     | `· stdio servers go in the hub's MCP config: koopla-hub --mcp-config mcp.json` · `· see its arguments and flags: koopla pair --help`                                                                                                                                                                             |
| `E-BAD-ARGUMENT`    | `--mcp https://me@mailer.acme.internal/mcp isn't an MCP server's address` | `Use an http:// or https:// address, with no user name or password.` A fragment: `…, with no fragment.` | `· see its arguments and flags: koopla pair --help`                                                                                                                                                                                                                                                              |
| `E-BAD-ARGUMENT`    | `--app Mailer isn't an app id`                                            | `Use lowercase letters, digits and hyphens, starting with a letter.`                                    | as above                                                                                                                                                                                                                                                                                                         |
| `E-MCP-UNREACHABLE` | `The hub can't reach the MCP server at https://mailer.acme.internal/mcp`  | the problem's `detail`, as a sentence, then `The code isn't spent.`                                     | `· check that the server answers there from where the hub runs` · for an `http://` address that isn't loopback, `· for plain HTTP to another host, start the hub with: koopla-hub --allow-http-apps` · `· then run it again: koopla pair --mcp https://mailer.acme.internal/mcp --app mailer --code KPL-7Q4-M2X` |
| `E-APP-MANAGED`     | `The hub's MCP config already declares mailer`                            | `The hub runs mailer itself, so only its operator changes it. The code isn't spent.`                    | `· pair this server under another app id: koopla pair --mcp https://mailer.acme.internal/mcp --code KPL-7Q4-M2X`                                                                                                                                                                                                 |
| `E-SCOPE-MISSING`   | `This code doesn't grant actions:serve`                                   | `The hub calls mailer's tools with it. A token keeps its scopes for life.`                              | `· create a code that grants it in Settings › Pairing, then: koopla pair --mcp https://mailer.acme.internal/mcp --app mailer`                                                                                                                                                                                    |
| `E-HUB-ERROR`       | `The hub couldn't pair mailer`                                            | for `pairing_request_invalid`: the problem's `detail`, then `(pairing_request_invalid)`                 | `· run it again: koopla pair --mcp https://mailer.acme.internal/mcp --app mailer`                                                                                                                                                                                                                                |

- **The `--mcp` headline** carries the value as typed. A command (`npx …`) or a bare host isn't an address, and the first try says where a stdio server goes, so nobody tries to pair one.
- **A server that needs authorization isn't `E-MCP-UNREACHABLE`.** When the problem's `reason` is `authorization` or `authorization_refused`, pair asks for a bearer token, or fails with `E-MCP-AUTHORIZATION` when it can't ask (§9.7). Every other reason stays here.
- **`E-MCP-UNREACHABLE`** is the hub's view of the network, not the CLI's: a hub in Docker can't reach `127.0.0.1` on the laptop. So the first try says to check from where the hub runs. The code is good, so the last try reuses it. Exit 1, not 3: the hub answered. Catalogue summary: `The hub couldn't list the tools of the MCP server at the address given.`
- **`E-APP-MANAGED`**: the hub runs that app from its own config, so pairing can't take it over. Its try leaves out `--app`, so the user picks another id. Catalogue summary: `The hub's MCP config declares the app, so only the hub's operator changes it.`
- **`pairing_request_invalid` is `E-HUB-ERROR`,** with no code of its own. pair checks the app id and the address against the spec before anything is sent, so only a hub on another version of the spec can refuse the request. The why carries the hub's words and code, which is what to report.
- **The code errors** (§6's `E-PAIRING-CODE-*`, `E-TOO-MANY-ATTEMPTS`) and the timed-out exchange keep their copy. Their tries run `koopla pair --mcp <url> --app <id>`, not `koopla pair`.
- **`E-NOT-A-HUB` and `E-HUB-UNREACHABLE`** are §2's and §6's. Their tries keep `--mcp <url>`.

### 9.5 `--json`

`PairResult`, as §1's, with `env_file` and `gitignore` `null`, `events` 0, and `mcp`, the first sync as the hub reports it. An app's own pairing has `"mcp": null`.

```json
{
  "ok": true,
  "app": "mailer",
  "version": "1.0.0",
  "hub": { "url": "http://localhost:7400", "name": "hub.local" },
  "published": { "actions": 2, "events": 0 },
  "rules": { "using": 0, "compatible": 0, "paused": [] },
  "token": {
    "id": "tok_8e2a4c6f0b1d3e57",
    "prefix": "kpl_live_c1a8",
    "scopes": ["actions:serve"]
  },
  "env_file": null,
  "gitignore": null,
  "mcp": {
    "url": "https://mailer.acme.internal/mcp",
    "outcome": "published",
    "previous": null,
    "tools": 2,
    "skipped": [],
    "relaxed": [],
    "credential": null
  },
  "dashboard": "http://localhost:7400/apps/mailer",
  "warnings": [],
  "next": []
}
```

- **`mcp.outcome`** is `published` or `unchanged`, and `previous` the version current before (`null` for the first), as `McpSync` has them. `tools` counts the server's tools, kept or skipped.
- **`mcp.credential`** is `"bearer"` when the hub stored a bearer token with the pairing, and `null` when it stored none (ADR-0030 §8). The token itself is never in the JSON.
- **`mcp.skipped`** is `[{ tool, code, message }]` and **`mcp.relaxed`** `[{ tool, at, message }]`, unchanged from the hub. `warnings` repeats each as §9.2's warning.
- **A paused rule** fills `rules.paused` and `error`, as §3.

### 9.6 Snapshots for the build

Each state gets `pretty`, `no-color` and `json` snapshots in `cli/test/__snapshots__/commands/pair.<state>.<mode>.txt`: `mcp-first-pair`, `mcp-unchanged`, `mcp-skipped-tool`, `mcp-relaxed-pattern`, `mcp-skipped-and-relaxed` (pretty and no-color), `mcp-rule-paused`, `mcp-app-flag`, `mcp-no-default`, `mcp-needs-app` (piped and json), `mcp-app-invalid-in-place` (pretty and no-color), `mcp-bad-app-flag`, `app-without-mcp`, `mcp-bad-address`, `mcp-bad-address-credentials`, `mcp-unreachable`, `mcp-unreachable-http`, `mcp-app-managed`, `mcp-code-expired`, `mcp-scope-missing`, `mcp-request-invalid` and `mcp-wrong-form` (json: a `201` without `mcp` is `E-HUB-ERROR`, `response_invalid`).

The bearer token's states are listed in §9.7.7, and the OAuth sign-in's in §9.8.6.

### 9.7 Servers that need a bearer token (BORG-486)

[ADR-0030](../../docs/adr/0030-mcp-server-credentials-bearer-tokens-sealed-storage-and-revocation.md) §8 lets pair give the hub a bearer token for the server. The hub checks it by listing the tools, seals it and sends it with every request to that server. pair never asks up front: most servers need no token. It asks only when the hub says the server needs one, and the token is never printed, in any mode.

The names stay: `--bearer-stdin` says what it reads and where from, as `docker login --password-stdin` does, and `E-MCP-AUTHORIZATION` sits beside `E-MCP-UNREACHABLE`.

#### 9.7.1 The prompt

```text

  Pair an MCP server with a hub

› Hub address (found one running on localhost:7400) http://localhost:7400
› App id (from mailer.acme.internal) mailer
› Pairing code (Settings › Pairing in the dashboard) KPL-7Q4-M2X
  mailer.acme.internal needs a bearer token. The code isn't spent.
› Bearer token (nothing shows as you type) entered
✓ Code accepted · single use, now spent
✓ Published mailer@1.0.0  2 actions from 2 tools
✓ No rules use mailer yet

  ✓ mailer is paired with hub.local
    server       https://mailer.acme.internal/mcp
    credential   bearer token · sealed by the hub
    scopes       actions:serve
    dashboard    http://localhost:7400/apps/mailer

The hub checks mailer's tools every 30 seconds and publishes each change.
```

- **When it asks.** When the problem names an authorization server, §9.8.1's choice comes first, and this prompt follows a no. The first request carries no token. When the hub answers `502` `mcp_unreachable` with the `reason` `authorization` or `authorization_refused`, and the run is interactive (OUTPUT.md §7), the `Checking the code` spinner clears without a line, and the aside and the prompt print. The code isn't spent: a server that can't be listed never spends it (ADR-0025 §7).
- **The aside** is a line at indent 2 in default fg, with the host bold: `<host> needs a bearer token. The code isn't spent.` It says why a question the user didn't expect has appeared, and that stopping now costs nothing. The host is written as §2.1 writes addresses: no scheme when it's `https://`, the full origin otherwise (`http://127.0.0.1:4101`).
- **The prompt** is the kit's new secret prompt (`cli/src/kit/prompt.ts`, ADR-0030 §8): `› Bearer token (nothing shows as you type)`. It echoes nothing as it's typed or pasted, and has no default. Enter on nothing is §9.7.2's empty answer.
- **The answered line** ends with `entered`, dim, in place of the answer, so the screen shows a token was given without showing it or its length. Plain mode has no prompts, so there is no plain form.
- **The answer** is trimmed of spaces and line breaks around it, since a paste often brings a newline, then checked against `BearerToken` before anything is sent (§9.7.2).
- **The second request** sends the same code with the token, under the spinner `Checking the token`, which the hub answers once it has listed the tools with it (up to 10 seconds). When it pairs, the output goes on as §9.1's.
- **The `credential` row** sits between `server` and `scopes`, since both are about the server. Its value is `bearer token` in default fg, then ` · sealed by the hub` dim. With it, the keys pad to `credential` plus 3. Without a stored token there is no row, and the block is §9.1's.
- **The closing line** is §9.1's. To change the token later, the operator uses Settings or pairs again (ADR-0030 §5).
- **Ctrl-C at the prompt** prints nothing and exits 130. The code isn't spent.

#### 9.7.2 Asked again in place

A token the hub refuses, or one that fails the local check, is asked for again in place, as OUTPUT.md §7 does for invalid answers. There's no limit: each try costs a `tools/list` and no attempt on the code. If the code expires meanwhile, the run stops with `E-PAIRING-CODE-EXPIRED`, whose try already repeats `--mcp` and `--app` (§9.4).

```text
› Bearer token (nothing shows as you type) entered
✕ mailer.acme.internal refused that token · check it and paste it again
› Bearer token (nothing shows as you type)
```

| Answer                                                         | The `✕` line                                                                     |
| -------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| refused: `reason` `authorization_refused` (or `authorization`) | `✕ <host> refused that token · check it and paste it again`                      |
| empty                                                          | `✕ No token given · paste it, or press Ctrl-C to stop`                           |
| starts with `Bearer ` (any case)                               | `✕ That has "Bearer " in front · paste the token alone`                          |
| a space, or a character outside `!` to `~`                     | `✕ That isn't a bearer token · it has spaces or characters a header can't carry` |
| over 4,096 characters                                          | `✕ That's too long for a bearer token · it can be up to 4,096 characters`        |

- **The refusal** is the hub's answer to a token it sent, so it's a fact about the server: the host is bold, as the aside's. The hub's `detail` (it carries the status, such as `401`) isn't repeated in place, to keep the loop to one line. `E-MCP-AUTHORIZATION` shows it when pair can't ask.
- **Any other `mcp_unreachable`** on the second request (the server stopped answering, a timeout) isn't asked again: it ends the run with `E-MCP-UNREACHABLE` (§9.4), and the code isn't spent.
- **No line repeats the token.**

#### 9.7.3 `--bearer-stdin`

For scripts and CI, where nothing can be asked:

```sh
printf %s "$MCP_TOKEN" | koopla pair --mcp https://mailer.acme.internal/mcp --app mailer --code KPL-7Q4-M2X --bearer-stdin
```

- **It reads stdin to the end,** drops one trailing newline (so `echo` works too), checks the token as §9.7.2 does, and sends it with the first request. Nothing is asked about the token.
- **Stdin is the pipe, so the run isn't interactive** (OUTPUT.md §7). Every other question needs its flag or `--yes`: `--hub` or a hub found, `--app` or a suggestion, and `--code`. A missing one is `E-NEEDS-ANSWER`, as now.
- **A server that needs no token** still gets it: the hub lists the tools with it, stores it, and the `credential` row prints. Sending one is the operator's choice.
- **The output** is §9.7.1's with no aside and no prompt line.

Its errors are local, before anything is sent, and exit 2. None prints what was read:

| Case                                  | Headline                                                  | Why                                                                                          | Try                                                                                                                                                                                      |
| ------------------------------------- | --------------------------------------------------------- | -------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| without `--mcp`                       | `--bearer-stdin only goes with --mcp`                     | `It reads an MCP server's bearer token. An app's own pairing sends none.`                    | `· see its arguments and flags: koopla pair --help`                                                                                                                                      |
| stdin is a terminal                   | `--bearer-stdin has nothing piped to it`                  | `It reads the token from a pipe, so the token isn't typed where it shows. Nothing was sent.` | `· pipe it in: printf %s "$MCP_TOKEN" \| koopla pair --mcp <url> --app <id> --code <code> --bearer-stdin` · `· or leave out --bearer-stdin, and pair asks when the server needs a token` |
| empty                                 | `--bearer-stdin read an empty token`                      | `Nothing was sent.`                                                                          | as above, the first only                                                                                                                                                                 |
| starts with `Bearer `                 | `--bearer-stdin read "Bearer " in front of the token`     | `Pipe the token alone. Nothing was sent.`                                                    | as above, the first only                                                                                                                                                                 |
| spaces, other characters, or too long | `--bearer-stdin read something that isn't a bearer token` | `A bearer token is 1 to 4,096 visible ASCII characters with no spaces. Nothing was sent.`    | as above, the first only                                                                                                                                                                 |

All are `E-BAD-ARGUMENT`. The tries fill in the run's own `--mcp`, `--app` and `--code` where it has them, as §9.4's do.

#### 9.7.4 Plain HTTP: `W-PLAIN-HTTP`

A bearer token is a secret going to the hub, so §2.3's warning comes back when the hub is `http://` and not loopback (ADR-0016 §5):

```text
› Pairing code (Settings › Pairing in the dashboard) KPL-7Q4-M2X
  mailer.acme.internal needs a bearer token. The code isn't spent.
! The bearer token will cross the network unencrypted  plain HTTP to hub.lan
    Fine on a network you trust. Otherwise serve the hub over HTTPS first.
› Bearer token (nothing shows as you type)
```

- **With the prompt,** it prints after the aside and before the question, so the user can stop before pasting. It prints once, however often the token is asked for again.
- **With `--bearer-stdin`,** it prints where §2.3 prints it: after "Hub address" and before "Pairing code".
- It doesn't ask to continue, as §2.3.
- JSON: `{ "code": "W-PLAIN-HTTP", "message": "The bearer token will cross the network unencrypted. Fine on a network you trust. Otherwise serve the hub over HTTPS first.", "hub": "http://hub.lan:7400" }`.
- The hub's own leg to the server is egress's business: `https://` anywhere, `http://` on loopback unless `--allow-http-apps` (ADR-0030 §6). pair doesn't warn about it.

#### 9.7.5 `E-MCP-AUTHORIZATION`

When pair can't ask, because the run isn't interactive or has `--json`, and has no `--bearer-stdin`:

```text

  ✕ The MCP server at https://mailer.acme.internal/mcp needs a bearer token
    The server answered 401 Unauthorized. The code isn't spent.

    Try
    · pipe the token in: printf %s "$MCP_TOKEN" | koopla pair --mcp
      https://mailer.acme.internal/mcp --app mailer --code KPL-7Q4-M2X
      --bearer-stdin
    · or run it in a terminal, and pair asks for the token

  E-MCP-AUTHORIZATION · koopla.dev/docs/errors/mcp-authorization
```

And when the hub refused the token `--bearer-stdin` sent:

```text

  ✕ The MCP server at https://mailer.acme.internal/mcp refused the bearer token
    The server answered 401 Unauthorized. The code isn't spent.

    Try
    · check the token with whoever runs the server
    · then pipe it in again: printf %s "$MCP_TOKEN" | koopla pair --mcp
      https://mailer.acme.internal/mcp --app mailer --code KPL-7Q4-M2X
      --bearer-stdin

  E-MCP-AUTHORIZATION · koopla.dev/docs/errors/mcp-authorization
```

- **The headline** says which: `needs a bearer token` for the reason `authorization`, `refused the bearer token` for `authorization_refused`. pair branches on the `reason`, never on the `detail` (ADR-0030 §6).
- **The why** is the problem's `detail` as a sentence, cleaned (OUTPUT.md §8), then `The code isn't spent.`, as `E-MCP-UNREACHABLE`'s. The hub's detail carries the status, `401` or `403`.
- **The tries** keep `--mcp`, `--app` and the code, which is still good. The command wraps with the kit's hanging indent (OUTPUT.md §8). With `--json` the second try of the first case is `· or run it without --json in a terminal, and pair asks for the token`, and with `--yes` in a terminal it is `· or run it without --yes in a terminal, and pair asks for the token`: a secret has no default for `--yes` to take.
- **Exit 1,** as `E-MCP-UNREACHABLE`: the hub answered.
- **Catalogue summary:** `The MCP server needs a bearer token, or refused the one given, and pair couldn't ask for one.`
- **JSON:** the kit's `error` object, with `"reason": "authorization"` or `"authorization_refused"` and `"url"`, the server's address. No token, even when one was sent.

#### 9.7.6 `--json`

`PairResult` as §9.5's, with `mcp.credential` `"bearer"` when the hub stored one. Its `mcp`:

```json
{
  "url": "https://mailer.acme.internal/mcp",
  "outcome": "published",
  "previous": null,
  "tools": 2,
  "skipped": [],
  "relaxed": [],
  "credential": "bearer"
}
```

`--json` never prompts, so a server that needs a token is `E-MCP-AUTHORIZATION` unless `--bearer-stdin` gives it. Re-pairing revokes the app's older tokens and their stored bearer tokens on the hub (ADR-0030 §5). Pair doesn't list them: Settings and the audit log do.

#### 9.7.7 Snapshots for the build

Each gets `pretty`, `no-color` and `json` snapshots in `cli/test/__snapshots__/commands/pair.<state>.<mode>.txt`, unless it says otherwise. Prompts exist only in a terminal, so the prompt states have `pretty` and `no-color` only:

- **Prompt** (pretty, no-color): `mcp-bearer-prompt`, `mcp-bearer-refused-in-place`, `mcp-bearer-empty-in-place`, `mcp-bearer-prefixed-in-place`, `mcp-bearer-invalid-in-place`, `mcp-bearer-too-long-in-place`, `mcp-bearer-plain-http`, `mcp-bearer-then-unreachable` (`E-MCP-UNREACHABLE` on the second request), `mcp-bearer-ctrl-c`.
- **`--bearer-stdin`:** `mcp-bearer-stdin`, `mcp-bearer-stdin-not-needed` (a server that needs none still stores it), `mcp-bearer-stdin-plain-http`, `mcp-bearer-stdin-refused`, `mcp-bearer-stdin-without-mcp`, `mcp-bearer-stdin-tty` (pretty, no-color), `mcp-bearer-stdin-empty`, `mcp-bearer-stdin-prefixed`, `mcp-bearer-stdin-invalid`, `mcp-bearer-stdin-needs-answer` (no `--code`).
- **Can't ask:** `mcp-authorization-needed` (piped and json), `mcp-authorization-needed-json-tty`, `mcp-authorization-needed-yes` (pretty, no-color).
- **The token in no output:** every state above runs with the sentinel token `mcp-sentinel-7f3c9a`, and a test fails if it appears in any snapshot, on stdout or on stderr.

### 9.8 Servers that need an OAuth sign-in (BORG-507)

[ADR-0034](../../docs/adr/0034-mcp-oauth-discovery-registration-callback-and-refresh.md) §6 and §12 let the hub sign in to an MCP server's authorization server with OAuth 2.1, after a person allows it in a browser. The hub keeps the grant sealed and refreshes it with nobody present. pair starts the sign-in, shows the address to open, and waits until the browser has been through it. No token, code or state is ever printed, in any mode.

**Words.** The person doesn't "consent", they sign in and allow access, so the copy says **sign in** and **sign-in** throughout. "OAuth" names what the hub keeps, where a bearer token is the other kind: the flag, the `credential` row and Settings. The ADR's names change, as §12 allows: `E-MCP-CONSENT` is **`E-MCP-SIGN-IN`**, and `W-CONSENT-ADDRESS` is **`W-CALLBACK-ADDRESS`**, after the address it is about. `--oauth` stays: it names what the hub will keep, as `--bearer-stdin` does, and it's the word the server's own docs use.

Hosts are written as §2.1 writes addresses: no scheme when it's `https://`, the full origin otherwise. The authorization server is the problem's `authorizationServer` or the consent's `issuer`, written the same way (`auth.acme.internal`).

#### 9.8.1 The choice, the browser and the wait

When the hub answers `502` `mcp_unreachable` with the reason `authorization` and the problem has `authorizationServer`, an interactive run asks how the hub should sign in:

```text

  Pair an MCP server with a hub

› Hub address (found one running on localhost:7400) http://localhost:7400
› App id (from mailer.acme.internal) mailer
› Pairing code (Settings › Pairing in the dashboard) KPL-7Q4-M2X
  mailer.acme.internal needs a sign-in at auth.acme.internal, or a bearer
  token. The code isn't spent.
› Sign in with a browser? (Y/n) yes
  Opening the sign-in page in your browser. If nothing opens, go to:
  https://auth.acme.internal/authorize?response_type=code&client_id=c_19f2…
⠋ Waiting for you to sign in at auth.acme.internal  Ctrl-C stops waiting
```

and once the browser has been through it:

```text
✓ Signed in at auth.acme.internal
✓ Code accepted · single use, now spent
✓ Published mailer@1.0.0  2 actions from 2 tools
✓ No rules use mailer yet

  ✓ mailer is paired with hub.local
    server       https://mailer.acme.internal/mcp
    credential   OAuth · auth.acme.internal · sealed by the hub
    scopes       actions:serve
    dashboard    http://localhost:7400/apps/mailer

The hub checks mailer's tools every 30 seconds and publishes each change.
```

- **The aside** replaces §9.7.1's when there is a choice: `<host> needs a sign-in at <issuer host>, or a bearer token. The code isn't spent.`, default fg at indent 2, both hosts bold. It wraps with the kit's hanging indent. Without `authorizationServer`, §9.7.1's aside and the bearer prompt print, as now.
- **The choice is a yes/no prompt,** the kit's confirm (OUTPUT.md §7), not a new list prompt: `› Sign in with a browser? (Y/n)`. Yes, the default, signs in. No goes straight to §9.7.1's `› Bearer token` prompt, with no second aside. The sign-in is the default because the server named an authorization server, and a browser needs nothing pasted. `--yes` in a terminal takes the default.
- **The address lines** print to stderr, at indent 2 in default fg, the URL blue on its own line. The URL is atomic and never cut (OUTPUT.md §8): a terminal's soft wrap may break it, and it still copies whole. Which first line:

  | The run                                                        | First line                                                           |
  | -------------------------------------------------------------- | -------------------------------------------------------------------- |
  | interactive, and the opener started (`cli/src/kit/browser.ts`) | `Opening the sign-in page in your browser. If nothing opens, go to:` |
  | interactive, and the opener failed (no display, no `xdg-open`) | `Open this address in a browser to sign in:`                         |
  | not interactive (`--oauth` in a pipe, CI, a script)            | `Open this address in a browser to sign in:`                         |

  The CLI can't tell whether a browser really opened, so the first line never says it did. The URL is printed every time, so a person on another machine can open it (ADR-0034 §12).

- **The wait** is a spinner on stderr: `Waiting for you to sign in at <issuer host>`, with `Ctrl-C stops waiting` as its dim detail. It polls every 2 seconds. Without a spinner (plain, forced colour on a non-TTY), one aside prints instead, dim: `Waiting for the sign-in at auth.acme.internal, for up to 10 minutes`. It never counts down: a line that redraws every second is noise in a log.
- **When the hub answers `201`,** the spinner clears and `✓ Signed in at <issuer host>` prints, then §9.1's lines. `Signed in` has its subject last, so nothing follows it.
- **The `credential` row** is `OAuth` in default fg, then ` · <issuer host> · sealed by the hub` dim, between `server` and `scopes` as §9.7.1's. Keys pad to `credential` plus 3.
- **No `W-PLAIN-HTTP`.** No secret crosses from the CLI to the hub: the browser carries the code to the hub, and the CLI sends only the pairing code, as §9.1 does.

**`W-CALLBACK-ADDRESS`** prints between the choice and the address lines, so it is read before the browser opens. It prints when the consent's `redirectUri` isn't at the hub address the CLI uses: `127.0.0.1`, `localhost` and `[::1]` on the same port count as one address (ADR-0034 §12). The redirect's own address is written as §2.1 writes hub addresses.

```text
› Sign in with a browser? (Y/n) yes
! After the sign-in, your browser goes to 127.0.0.1:7400  not hub.acme.internal
    That's the hub's own machine. From another machine, tunnel to it with
    ssh -L 7400:127.0.0.1:7400 <host>, or start the hub with
    --public-url https://hub.acme.internal
  Open this address in a browser to sign in:
```

- **The warning line** says where the browser goes, the detail says where the CLI reached the hub.
- **The fix line** depends on the redirect. Loopback: as above, both ways out, the commands green. Anything else: `If this browser can't reach the hub there, start the hub with --public-url https://hub.acme.internal`. `--public-url` carries the address the CLI used, which is the likeliest right answer.
- **It doesn't ask to continue.** A browser on the hub's machine, or one already tunnelled, is fine, and pair can't tell.
- **JSON:** `{ "code": "W-CALLBACK-ADDRESS", "message": "…", "redirect": "http://127.0.0.1:7400/api/v1/oauth/callback", "hub": "https://hub.acme.internal" }`.
- **Catalogue summary:** `After an OAuth sign-in, the browser is sent to a hub address other than the one pair used.`

**Ctrl-C while waiting** clears the spinner, prints one dim aside on stderr, and exits 130:

```text
  Stopped waiting. A sign-in finished in the next 10 minutes still pairs mailer.
```

This is the one Ctrl-C that prints (§6 prints nothing). The hub pairs the server at the callback whether or not pair is still waiting (ADR-0034 §6), so stopping silently would let a person think nothing will happen. Running the same command again with the same code picks up the same sign-in: the hub returns the pending one.

**A server that turns out not to need a sign-in** (with `--oauth`, the hub listed the tools without one) pairs as §9.1, with no address lines and no `credential` row.

#### 9.8.2 `--oauth`

```sh
koopla pair --mcp https://mailer.acme.internal/mcp --app mailer --code KPL-7Q4-M2X --oauth
```

- **It picks the browser without asking,** and sends `oauth: {}` with the first request (ADR-0034 §6). The run prints the address lines and waits, interactive or not: a person opens the URL wherever they are.
- **Every other question** needs its flag or `--yes` when the run isn't interactive, as §9.7.3.
- **Its errors** are local, before anything is sent, and exit 2. Both are `E-BAD-ARGUMENT`:

  | Case                  | Headline                                       | Why                                                                            | Try                                                 |
  | --------------------- | ---------------------------------------------- | ------------------------------------------------------------------------------ | --------------------------------------------------- |
  | without `--mcp`       | `--oauth only goes with --mcp`                 | `It signs the hub in to an MCP server. An app's own pairing needs no sign-in.` | `· see its arguments and flags: koopla pair --help` |
  | with `--bearer-stdin` | `--oauth and --bearer-stdin don't go together` | `Each is a way for the hub to sign in to the server. Pick one.`                | `· see its arguments and flags: koopla pair --help` |

**Help:** `Options` adds `--oauth` (`Sign the hub in to the MCP server in a browser, with --mcp`), after `--bearer-stdin`. §5's table gains the row: `--oauth` answers "Sign in with a browser?" with yes, with `--mcp` only.

#### 9.8.3 `E-MCP-SIGN-IN`

For `409` `consent_failed`, at any poll. The spinner clears and the error block prints:

```text

  ✕ The sign-in for mailer didn't finish
    You denied access at auth.acme.internal. The code isn't spent.

    Try
    · run it again: koopla pair --mcp https://mailer.acme.internal/mcp --app
      mailer --code KPL-7Q4-M2X --oauth

  E-MCP-SIGN-IN · koopla.dev/docs/errors/mcp-sign-in
```

| `reason`               | Why                                                                                                         | Tries before "run it again"                                                                      |
| ---------------------- | ----------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| `denied`               | `You denied access at auth.acme.internal. The code isn't spent.`                                            | none                                                                                             |
| `refused`              | `auth.acme.internal refused the sign-in (invalid_scope). The code isn't spent.`                             | `· check with whoever runs mailer.acme.internal`                                                 |
| `token_request_failed` | `auth.acme.internal didn't give the hub a token after the sign-in. The code isn't spent.`                   | `· check with whoever runs mailer.acme.internal`                                                 |
| `tools_unlisted`       | `The hub signed in, but mailer.acme.internal didn't list its tools with that access. The code isn't spent.` | `· check that the account you signed in with can use mailer's tools`                             |
| `expired`              | `The sign-in wasn't finished within 10 minutes, or the hub restarted. The code isn't spent.`                | none; after "run it again": `· if the code has expired too, get a new one in Settings › Pairing` |

- **The `refused` why** carries the server's error code in brackets, cleaned (OUTPUT.md §8). With none, the brackets go.
- **pair's own deadline:** when `expiresAt` passes and the hub still says pending, pair stops polling and prints the `expired` row.
- **The try** runs the same command with `--oauth`, so a second run doesn't ask the choice again. It keeps the code, which is still good.
- **Exit 1,** as `E-MCP-UNREACHABLE`: the hub answered.
- **Catalogue summary:** `The browser sign-in for an MCP server was denied, refused, or didn't finish.`
- **JSON:** the kit's `error` object, with `"reason"`, `"error"` (the server's code for `refused`, else `null`), `"url"` and `"issuer"`.

#### 9.8.4 `E-MCP-AUTHORIZATION` and OAuth

ADR-0034 §12 widens §9.7.5's error in two ways.

**It can't ask, and the hub named an authorization server.** The run isn't interactive or has `--json`, has neither `--oauth` nor `--bearer-stdin`, and the problem has `authorizationServer`. The headline names both ways in, and the first try is the browser:

```text

  ✕ The MCP server at https://mailer.acme.internal/mcp needs a sign-in
    The server answered 401 Unauthorized. It signs in at auth.acme.internal.
    The code isn't spent.

    Try
    · sign in with a browser: koopla pair --mcp
      https://mailer.acme.internal/mcp --app mailer --code KPL-7Q4-M2X --oauth
    · or pipe a bearer token in: printf %s "$MCP_TOKEN" | koopla pair --mcp
      https://mailer.acme.internal/mcp --app mailer --code KPL-7Q4-M2X
      --bearer-stdin

  E-MCP-AUTHORIZATION · koopla.dev/docs/errors/mcp-authorization
```

Without `authorizationServer` it stays §9.7.5's.

**The hub can't sign in: `502` `oauth_unavailable`.** It comes back to `oauth: {}`, from `--oauth` or the choice. Headline: `The hub can't sign in to the MCP server at https://mailer.acme.internal/mcp`. The why is the reason's, then `The code isn't spent.`:

| `reason`               | Why                                                                                                                     |
| ---------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| `no_metadata`          | `The server answered 401, but publishes no OAuth details the hub could find.`                                           |
| `metadata_invalid`     | `The server's OAuth details aren't valid: {detail}`, the problem's, with its final full stop removed and one added back |
| `no_pkce`              | `auth.acme.internal doesn't offer PKCE with S256, and the hub won't sign in without it.`                                |
| `no_registration`      | `auth.acme.internal doesn't let the hub register itself, and the hub can't sign in any other way yet.`                  |
| `registration_refused` | `auth.acme.internal refused to register the hub.`                                                                       |
| `unreachable`          | `The hub couldn't reach auth.acme.internal.`                                                                            |

When the authorization server isn't known, "auth.acme.internal" reads "The server's authorization server". The tries are the bearer token's, since that's the other way in: `· if the server takes a bearer token, pipe it in: printf %s "$MCP_TOKEN" | koopla pair --mcp <url> --app <id> --code <code> --bearer-stdin`, then, in a terminal, `· or run it again without --oauth, and answer no to use a bearer token`. A run that came through the choice, not the flag, ends instead with `· or run it again, and answer no to use a bearer token`.

- **Catalogue summary** grows: `The MCP server needs a sign-in or a bearer token, refused the one given, or signs in at a server the hub can't use.`
- **JSON:** the `error` object's `reason` is the problem's own (`authorization`, `authorization_refused`, or one of the six above), plus `"url"` and `"authorizationServer"` (`null` when unknown).

#### 9.8.5 `--json`

- **The result** is §9.5's, with `mcp.credential` `"oauth"` when the hub stored a grant. No token, code or state.
- **The address goes to stderr,** alone on one line, with nothing before or after it, so a script or the e2e test can read it (ADR-0034 §12). This is the one exception to OUTPUT.md §2's "nothing on stderr" for `--json`, and only with `--oauth`: `--json` never asks, so the choice can't print.
- **`W-CALLBACK-ADDRESS`** goes in `warnings`, never to stderr.
- **Waiting** prints nothing more.

#### 9.8.6 Snapshots for the build

Each gets `pretty`, `no-color` and `json` snapshots in `cli/test/__snapshots__/commands/pair.<state>.<mode>.txt`, unless it says otherwise. The opener is faked: it succeeds unless the state says it fails.

- **The choice** (pretty, no-color): `mcp-oauth-choice` (yes, then paired), `mcp-oauth-choose-bearer` (no, then §9.7.1's prompt), `mcp-oauth-choice-yes-flag` (`--yes` in a terminal), `mcp-oauth-opener-failed`, `mcp-oauth-ctrl-c`.
- **`--oauth`:** `mcp-oauth-flag`, `mcp-oauth-flag-piped` (no spinner: the waiting aside), `mcp-oauth-not-needed`, `mcp-oauth-without-mcp`, `mcp-oauth-with-bearer-stdin`.
- **`W-CALLBACK-ADDRESS`:** `mcp-oauth-callback-loopback` (the hub reached at `https://hub.acme.internal`, the redirect on `127.0.0.1`), `mcp-oauth-callback-other` (the redirect at another HTTPS address), `mcp-oauth-callback-same` (`localhost` against `127.0.0.1` on one port: no warning).
- **`E-MCP-SIGN-IN`:** `mcp-sign-in-denied`, `mcp-sign-in-refused`, `mcp-sign-in-refused-no-error`, `mcp-sign-in-token-request-failed`, `mcp-sign-in-tools-unlisted`, `mcp-sign-in-expired`, `mcp-sign-in-deadline` (pair's own deadline passes).
- **`E-MCP-AUTHORIZATION`:** `mcp-authorization-needed-oauth` (piped and json, the problem with `authorizationServer`), and one per `oauth_unavailable` reason: `mcp-oauth-unavailable-no-metadata`, `…-metadata-invalid`, `…-no-pkce`, `…-no-registration`, `…-registration-refused`, `…-unreachable`, plus `mcp-oauth-unavailable-no-issuer` (the authorization server unknown).
- **Secrets in no output:** every state above runs with a sentinel state, code and access token in the fake hub's answers, and a test fails if any of them appears in a snapshot, on stdout or on stderr. The authorization URL carries a sentinel state too, and it may appear only on the address line.

#### 9.8.7 The name the authorization server shows

The hub registers itself with a `client_name` (ADR-0034 §4). The authorization server shows it on its sign-in and consent page, in its own sentence, such as "**Koopla hub (hub.local)** wants to access your account", and in the person's list of connected apps afterwards. So it says what is asking and which hub, and nothing else:

- **`Koopla hub (<name>)`**, where `<name>` is the hub's `--name`: `Koopla hub (hub.local)`, `Koopla hub (acme-prod)`.
- **Just `Koopla hub`** when the name is the hub's fallback, `koopla-hub`, since `Koopla hub (koopla-hub)` says nothing twice.
- **The name is cleaned** before it goes: control characters removed, spaces collapsed, and cut to 64 characters with `…`, so the whole stays under 80. The authorization server renders it, and the hub doesn't know how.
- **`client_uri`** is `https://koopla.dev`, so the page can link to what Koopla is. No `logo_uri`: it would be one more URL the authorization server fetches, and the name already says it.
- **Not "Koopla"** alone: the person may run several hubs, and the list of connected apps has to tell them apart when one is revoked.

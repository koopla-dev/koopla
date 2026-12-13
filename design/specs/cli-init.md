# CLI: `koopla init`, every state (BORG-400)

The "koopla init" artboard (`artboards/cli/init.png`, `source/CliInit.dc.html`) shows one state: the first run in a Next.js app, in a terminal. This spec is the target for everything else: later runs, the plan and its confirm, "nothing to change", `--dry-run`, the flags, each error and warning, odd data, and the AGENTS.md block. Where it changes the board, it says why, and "Known issues in the canvas" in [`../README.md`](../README.md) lists the change.

It builds on [`cli/OUTPUT.md`](../../cli/OUTPUT.md), the kit's spec, and on [ADR-0014](../../docs/adr/0014-koopla-init-finders-schemas-and-re-runs.md), which decides what init finds, builds and merges. Python projects (FastAPI and Flask, [ADR-0033 §12](../../docs/adr/0033-python-sdk-api-schemas-transports-packaging-and-init.md#12-koopla-init-for-python-projects)) follow every rule here, and §12 gives what is theirs alone. Samples are pretty mode shown without ANSI, as in OUTPUT.md. Styles are named by role: **bold** subject, _dim_ (bright black) detail, green commands, blue paths outside the detail and types. Every sample fits 80 columns.

---

## 1. The first run (the artboard)

```text

  koopla 0.1.0 · describe this app so other apps can use it

✓ Detected Next.js 15  app router · TypeScript · pnpm
✓ Found 3 routes and 1 server action  in 0.4s

Which of these should other apps be able to call?
  ◉ refund_order       POST /api/orders/[id]/refund
  ◉ get_order          GET  /api/orders/[id]
  ◯ list_products      GET  /api/products
  ◉ create_discount    server action · lib/discounts.ts
  space to toggle · a for all · enter to confirm
› 3 of 4 selected ✓

Events · found in your webhook handlers and database writes
  + order.paid         app/api/stripe/route.ts:18
  + refund.created     lib/refunds.ts:42
› Publish these 2 events? (Y/n) yes

✓ Built 5 schemas  1 needs a look
  ! refund_order.input.reason is any  app/api/orders/[id]/refund/route.ts:9
    It accepts any value for now. Type it in code or set it in koopla.json.

✓ wrote koopla.json       3 actions · 2 events · 5 schemas
✓ wrote AGENTS.md         tells your coding tool to keep the manifest current
✓ added @koopla/sdk       pnpm add · 2.1s

  Your code doesn't serve these yet. AGENTS.md tells your coding tool how.

┃ Next
┃ 1  Run a hub         docker run -p 127.0.0.1:7400:7400 koopla/hub
┃ 2  Pair this app     npx koopla pair

Docs koopla.dev/docs/quickstart · add --json for machine-readable output
```

Line by line, where the board leaves a choice open:

- **Header tagline:** `describe this app so other apps can use it`, as on the board.
- **Detected:** the subject is the framework and its **major** version (`Next.js 15`, `Express 5`). Two frameworks: `Next.js 15 and Express 5`. The detail is the framework's detail (`app router`, none for Express), the language (`TypeScript` or `JavaScript`) and the package manager. It prints before TypeScript loads (ADR-0014 §2). With no framework found (the `E-FRAMEWORK-UNSUPPORTED` case), the subject is the language as an app: `✓ Detected a JavaScript app  npm`.
- **Found** counts every item the actions question offers, by origin, so its actions always total the number of choices, whether the question is asked or skipped (§3.2): `2 actions declared with the SDK`, `3 routes`, `1 server action`, `1 only in koopla.json`, in that order, joined as `A, B and C`, zero parts left out. Counts are bold.
- **The SDK part counts every declaration, actions and events** (BORG-506). The user wrote each `app.action` and `app.event`, so a count that leaves one out reads as init having missed it. The part names its kinds, so the actions still add up against the list: `1 action declared with the SDK`, `2 actions declared with the SDK`, `1 event declared with the SDK`, `1 action and 2 events declared with the SDK`. Both counts are bold. When the part names both kinds and another part follows, the list's last joiner becomes `, and`, so `declared with the SDK` never sits between two `and`s: `✓ Found 1 action and 1 event declared with the SDK, and 1 route  in 0.4s`, `✓ Found 2 actions and 1 event declared with the SDK, 3 routes, and 1 server action  in 0.4s`. An app whose SDK declares only events, and has no routes or server actions, prints `✓ Found 1 event declared with the SDK  in 0.4s`; the actions question isn't asked (§3.1). `only in koopla.json` counts every entry in `koopla.json` that no finder found (§2), so it appears on later runs only: `✓ Found 2 routes, 1 server action and 1 only in koopla.json  in 0.4s`. Nothing found and no such entries: `✓ Found no routes or server actions  in 0.4s`. Nothing found but entries in the file: `✓ Found no routes or server actions, and 3 only in koopla.json  in 0.4s`. Events from other finders (webhook handlers, database writes) aren't counted here: they are init's suggestions, and their list or question counts them. The board's `14 routes and 3 server actions` above a 4-item list is sample data that doesn't add up (Known issues).
- **Spinner labels:** `Detecting project`, `Reading koopla.json` (later runs, §3), `Scanning routes and server actions`, `Building schemas from your TypeScript types`, `Adding @koopla/sdk`. Each is replaced by its result line (OUTPUT.md §6).
- **Origin details** name where each item came from (board note 2):

  | Origin                         | Detail                                  |
  | ------------------------------ | --------------------------------------- |
  | `app.action`, `app.event`      | `app.action · lib/koopla.ts:12`         |
  | route (Next.js or Express)     | `POST /api/orders/[id]/refund`          |
  | server action                  | `server action · lib/discounts.ts`      |
  | database write (events)        | `lib/refunds.ts:42`                     |
  | entry in koopla.json, no match | `only in koopla.json` (later runs only) |

  The method is padded to the longest method in the list, so the paths line up: 4 cells with only `GET`, `POST` and `PUT` (`GET  /api/…`, as on the board), 6 once a `DELETE` is listed. Paths are relative to the app root with `/`.

- **Writes:** the board's three lines, with these verbs and details:

  | Line          | Verb and detail                                                                                                                                     |
  | ------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
  | `koopla.json` | `wrote` (first run): counts. `updated` (later run): `1 added · 2 changed · 1 removed`                                                               |
  | `AGENTS.md`   | `wrote` when init created the file: `tells your coding tool to keep the manifest current`. `updated` otherwise: `the koopla block · rest untouched` |
  | `@koopla/sdk` | `added`: `<pm> add · <duration>`. No line when it was already a dependency. No line with `--no-install` (it moves to Next)                          |

  The board's `1 dependency` becomes the duration: the count would mean parsing each package manager's output.

- **The wiring note** (an aside: indent 2, default fg, `AGENTS.md` in blue) prints only when the code declares nothing through the SDK and the written `koopla.json` has at least one action or event. Without it the user's next step, `koopla pair`, ends in a `connect()` that fails with `ManifestMismatchError` (ADR-0014 Consequences). When the code does use the SDK, `W-MANIFEST-MISMATCH` (§9) says the same thing more precisely, so the note doesn't print. It doesn't print with `W-NOTHING-FOUND` or `W-SDK-UNRESOLVED` either (§1.1). When `koopla.json` has no actions and no events, "these" names nothing: §1.2's empty note prints in its place.
- **Next** lists a `koopla` step only when that command is registered in `commands/index.ts`, the same rule as help (OUTPUT.md §9). So `Pair this app` appears once BORG-401 lands, and the board's `3  Watch it live  npx koopla dev` appears once BORG-423 does. Until then the block has the steps that exist. With `--no-install`, or when adding the SDK was skipped, `Add the SDK  pnpm add @koopla/sdk` comes first (the package manager's own command).
- **Closing hint:** the board's, unchanged.

### 1.1 When init finds nothing, or can't read what it found (BORG-503)

A first run that finds nothing used to print `✓ Found no routes or server actions`, write an empty `koopla.json` and point at `koopla pair`. Init knew why and said nothing. Two warnings fix that. Each says what init saw and gives the next step. Neither changes the exit code.

**Express apps without `@types/express`.** Init finds their routes: it knows an app or router by how it was made (ADR-0014 §2). The `first-run-express-js` snapshot is the `first-run-express` run with JavaScript in Detected. Without types, inputs and outputs become `W-SCHEMA-ANY` gaps, as in any untyped app (§4). So missing types are never a reason for finding nothing, and no warning names them.

#### `W-NOTHING-FOUND`: the scan found nothing

**When:** every finder found no actions and no events, and `koopla.json` declares none (a first run, or a file with no entries). A `koopla.json` with entries keeps §2.1's rule and prints nothing new, so a hand-written manifest doesn't warn on every run.

**Where:** the warning takes the place of the Found line. The same words print, with `!` in place of `✓`, at indent 0, and the fix line goes under it at indent 4. The detail adds how many files the scan read, so `0 files` shows that init read nothing at all.

**The reason** comes from the first check that holds, in this order:

| `reason`        | Holds when                                                                                             | Line, after `! Found no routes or server actions` | Fix line                                                            |
| --------------- | ------------------------------------------------------------------------------------------------------ | ------------------------------------------------- | ------------------------------------------------------------------- |
| `not-installed` | a detected framework's package doesn't resolve from the app root (no `node_modules`, or not installed) | ` · this app's dependencies aren't installed`     | `Install them with npm install, then run npx koopla init again.`    |
| `no-matches`    | otherwise, and the scan found no `app.action` or `app.event` it couldn't read (W-SDK-UNRESOLVED below) | `  14 files in 0.3s` (detail only)                | `Declare actions with @koopla/sdk, then run npx koopla init again.` |

- The reason after `·` is advice (`t.advice`): default fg, because it is what the user acts on (OUTPUT.md §2). The commands are green and use the app's package manager. Installing everything is `<pm> install` for all four.
- `not-installed` prints the file count and timing after the reason, dim. At 80 columns the line with its reason takes 78 cells, so not even `…` fits after it. The kit then moves the detail to a line of its own at indent 2, above the fix line (OUTPUT.md §8, as in the `odd-width-80` snapshot). The reason stays on the first line.
- With `no-matches`, when the scan found SDK calls it can't read, the Found line stays `✓` and W-SDK-UNRESOLVED says why. Telling the user to declare actions they've already declared would be wrong. `not-installed` prints anyway, and W-SDK-UNRESOLVED prints under it.
- **The rest of the run:** the actions question isn't asked (§3.1, "Nothing to choose"), and the events title line prints as usual. No `Built` line prints, because there is nothing to build. `koopla.json` (`0 actions · 0 events · 0 schemas`) and `AGENTS.md` are written and the SDK is added as on any first run, since the fix needs both. The wiring note doesn't print, because there is nothing to serve.
- **No Next block.** The fix line already gives the next step, so it is "said" (OUTPUT.md §9.7). `Run a hub` and `Pair this app` would only lead to pairing an app that offers nothing. The closing hint prints as usual. JSON's `next` lists the fix's commands in order, without `npx`.

Pretty, `no-matches` (an Express app with no routes yet):

```text

  koopla 0.1.0 · describe this app so other apps can use it

✓ Detected Express 5  JavaScript · npm
! Found no routes or server actions  6 files in 0.3s
    Declare actions with @koopla/sdk, then run npx koopla init again.

Events · none found in your webhook handlers and database writes

✓ wrote koopla.json       0 actions · 0 events · 0 schemas
✓ wrote AGENTS.md         tells your coding tool to keep the manifest current
✓ added @koopla/sdk       npm install · 2.1s

Docs koopla.dev/docs/quickstart · add --json for machine-readable output
```

Pretty, `not-installed` (a fresh clone; same run below the warning):

```text
✓ Detected Express 5  JavaScript · npm
! Found no routes or server actions · this app's dependencies aren't installed
  6 files in 0.3s
    Install them with npm install, then run npx koopla init again.
```

Plain keeps the detail on the line, because plain never wraps.

Plain:

```text
ok    Detected Express 5  JavaScript, npm
warn  Found no routes or server actions, this app's dependencies aren't installed  6 files in 0.3s
      Install them with npm install, then run npx koopla init again.
```

JSON warning (the run is `ok: true`, `counts` all 0):

```json
{
  "code": "W-NOTHING-FOUND",
  "message": "Found no routes or server actions, this app's dependencies aren't installed. Install them with npm install, then run koopla init again.",
  "reason": "not-installed",
  "files": 6
}
```

`next` is `["npm install", "koopla init"]` for `not-installed` and `["koopla init"]` for `no-matches`. Catalogue summary: "init found nothing in the code to offer, so koopla.json declares no actions or events."

#### `W-SDK-UNRESOLVED`: SDK calls init can't read yet

**When:** a scanned file imports from `@koopla/sdk`, and the SDK doesn't resolve from the app root. It isn't a dependency yet, or it isn't installed. The SDK finder needs the SDK's types (ADR-0014 §2), so it can't read the file's `app.action` and `app.event` calls. Init still finds them by their syntax: `<x>.action("name", …)` and `<x>.event("name", …)` calls with a literal name, where `<x>` comes from a `koopla(…)` imported from `@koopla/sdk`. That is enough to name them. Init doesn't offer them, because it can't build their schemas without the types, so Found doesn't count them (§1).

**Where:** under the Found line at indent 2, as gaps sit under `Built`, with one fix line at indent 4. It prints before the questions, so the user knows what's missing before choosing. If W-NOTHING-FOUND took the Found line's place, it goes under that warning's fix line.

```text
✓ Detected Next.js 15  app router · TypeScript · pnpm
✓ Found 3 routes  in 0.4s
  ! 2 declared with the SDK, and init can't read them yet  refund · order.paid
    init reads them once @koopla/sdk is installed.
```

- **Copy:** the count is bold, and it echoes Found's `declared with the SDK`. One: `1 declared with the SDK, and init can't read it yet` / `init reads it once @koopla/sdk is installed.` The names are the dim detail in source order. They can be dropped from the end at narrow widths, as W-MANIFEST-MISMATCH's are, since JSON has them all. A call whose name isn't a literal is counted but not named.
- **The fix line has no command.** The command depends on how the run ends, so the Next block carries it (below). That way the command prints once.
- **Next** comes before the usual steps:

  | How the SDK stands at the end of the run                         | Steps first                                                                  |
  | ---------------------------------------------------------------- | ---------------------------------------------------------------------------- |
  | init added it this run                                           | `1  Run init again  npx koopla init`                                         |
  | `--no-install`, a dry run, or an install that failed (the error) | `1  Add the SDK  pnpm add @koopla/sdk`, `2  Run init again  npx koopla init` |
  | already a dependency, but not installed                          | `1  Install packages  pnpm install`, `2  Run init again  npx koopla init`    |

  The kit pads labels to the longest plus 5, so `Run init again` makes the column 19 cells, one more than the board's 18. After E-INSTALL-FAILED there is no Next block: the error's try items lead.

- **The wiring note doesn't print.** The code does use the SDK, and once the SDK can be read W-MANIFEST-MISMATCH says the rest more precisely (§1).
- Later runs print it too, for as long as the SDK can't be read, and it adds `Run init again` on later runs as well. It never changes what is chosen, so nothing declared only through these calls is removed from `koopla.json`. They count as found for §2.1, so their `koopla.json` entries aren't stale.

Pretty, the whole first run (a Next.js app whose `lib/koopla.ts` was written before the SDK was installed):

```text

  koopla 0.1.0 · describe this app so other apps can use it

✓ Detected Next.js 15  app router · TypeScript · pnpm
✓ Found 3 routes  in 0.4s
  ! 2 declared with the SDK, and init can't read them yet  refund · order.paid
    init reads them once @koopla/sdk is installed.

Which of these should other apps be able to call?
  ◉ refund_order       POST /api/orders/[id]/refund
  ◉ get_order          GET  /api/orders/[id]
  ◯ list_products      GET  /api/products
  space to toggle · a for all · enter to confirm
› 2 of 3 selected ✓

Events · none found in your webhook handlers and database writes

✓ Built 2 schemas

✓ wrote koopla.json       2 actions · 0 events · 2 schemas
✓ wrote AGENTS.md         tells your coding tool to keep the manifest current
✓ added @koopla/sdk       pnpm add · 2.1s

┃ Next
┃ 1  Run init again    npx koopla init
┃ 2  Run a hub         docker run -p 127.0.0.1:7400:7400 koopla/hub
┃ 3  Pair this app     npx koopla pair

Docs koopla.dev/docs/quickstart · add --json for machine-readable output
```

Plain:

```text
ok    Found 3 routes  in 0.4s
warn  2 declared with the SDK, and init can't read them yet  refund, order.paid
      init reads them once @koopla/sdk is installed.
```

JSON warning:

```json
{
  "code": "W-SDK-UNRESOLVED",
  "message": "2 declared with the SDK, and init can't read them yet. init reads them once @koopla/sdk is installed.",
  "names": ["refund", "order.paid"],
  "files": ["lib/koopla.ts"]
}
```

`names` has the literal names only. `files` lists every file with an unread call. `next` starts with `koopla init`, after the add or install command when the table above puts one first. Catalogue summary: "The code declares actions or events with @koopla/sdk, and init can't read them until the SDK is installed."

### 1.2 A first run that writes no actions or events (BORG-505)

`--yes` on a first run chooses only what the SDK declares (§2), so in an app that doesn't use the SDK yet it writes a `koopla.json` with no actions and no events. Answering the questions with nothing chosen does the same. The wiring note would say `Your code doesn't serve these yet` about nothing, so the **empty note** prints in its place. It says what the empty file means and the one step that changes it. It doesn't name the suggested routes: `--yes` takes no suggestion on purpose (ADR-0014 §5), the names would overflow 80 columns in a long list, and the list above it already shows every choice.

`--yes`, on the `express-orders` fixture:

```text

  koopla 0.1.0 · describe this app so other apps can use it

✓ Detected Express 5  TypeScript · yarn
✓ Found 5 routes  in 0.4s

Which of these should other apps be able to call?
  ◯ list_orders     GET    /api/orders
  ◯ create_order    POST   /api/orders
  ◯ get_order       GET    /api/orders/:id
  ◯ delete_order    DELETE /api/orders/:id
  ◯ list_health     GET    /health
› 0 of 5 selected ✓

Events · none found in your webhook handlers and database writes

✓ Built the schemas  0 actions · 0 events

✓ wrote koopla.json       0 actions · 0 events · 0 schemas
✓ wrote AGENTS.md         tells your coding tool to keep the manifest current
✓ added @koopla/sdk       yarn add · 2.1s

  Other apps can't use this app yet. Choose what they can with npx koopla init.

┃ Next
┃ 1  Run a hub         docker run -p 127.0.0.1:7400:7400 koopla/hub
┃ 2  Pair this app     npx koopla pair

Docs koopla.dev/docs/quickstart · add --json for machine-readable output
```

Interactive, with nothing chosen: the same, except the question keeps its key line (§3.4) and the suggested items started chosen (§2):

```text
Which of these should other apps be able to call?
  ◯ list_orders     GET    /api/orders
  ◯ create_order    POST   /api/orders
  ◯ get_order       GET    /api/orders/:id
  ◯ delete_order    DELETE /api/orders/:id
  ◯ list_health     GET    /health
  space to toggle · a for all · enter to confirm
› 0 of 5 selected ✓
```

The rest, from `Events` to the closing hint, is the `--yes` sample. Found events answered with no (`› Publish these 2 events? (Y/n) no`) count as nothing chosen too.

- **When it prints:** a first run, not a dry run, whose written `koopla.json` has no actions and no events, whose code declares nothing through the SDK, and where init offered at least one thing. When it offered nothing, `W-NOTHING-FOUND` (§1.1) says so and gives the fix, so the empty note doesn't print. Code that declares something but had it unchosen gets `W-MANIFEST-MISMATCH`'s `your code declares 1 thing koopla.json leaves out` (§9) instead, which already says what to do. A later run never prints it: it ends with its own closing hint (§6.1).
- **The copy:** `Other apps can't use this app yet. Choose what they can with npx koopla init.` An aside, as the wiring note: indent 2, default fg, `npx koopla init` green. 79 columns, so it fits. `use`, not `call`, because events count too. The command is the interactive one, without `--yes`: that offers the same list again, unchosen (§2.1), which is where the choice is made. A script can name its choices with `--actions` and `--events` instead (§5): the docs say so, the line doesn't.
- **Plain** prints the same lines at the same indent without colour. **JSON** has no asides: `counts` is `{ "actions": 0, "events": 0, "schemas": 0 }`, and no warning is added: the user chose this, and the note is a pointer, not a problem.
- **Next** is unchanged.

## 2. Which actions are suggested on a first run

`suggested` is chosen by default on a first run (ADR-0014 §5). The rule, per candidate:

| Candidate                                   | Suggested | Why                                                                          |
| ------------------------------------------- | --------- | ---------------------------------------------------------------------------- |
| declared with `app.action` or `app.event`   | yes       | the code already says so (ADR-0014 §2)                                       |
| server action                               | yes       | written to be called, and takes a typed input                                |
| `POST`, `PUT` or `PATCH` route              | yes       | the writes other apps react to: refunds, orders, discounts                   |
| `GET` on an item (`get_<singular>`)         | yes       | a bounded read another app needs in order to act                             |
| `GET` on a collection (`list_<plural>`)     | no        | an unbounded read: paging, size and data exposure need a deliberate yes      |
| `DELETE` route (`delete_<singular>`)        | no        | destructive. Another app deleting data should be an explicit choice          |
| event from a database write or webhook path | yes       | the artboard's list with a confirm (ADR-0014 §5). Every found event is shown |

This reproduces the board: `refund_order`, `get_order` and `create_discount` chosen, `list_products` not. Both "no" rows are one keypress away, and `a` selects all.

`--yes` takes no suggestion (ADR-0014 §5): it chooses only what is declared with the SDK, so it never writes an action or event that `connect()` would refuse. The question lists the rest unchosen (§3.4), and a first run's events become a `choose` when one isn't declared.

### 2.1 Later runs, and entries whose code is gone

On a later run, `koopla.json` decides first. The rule, per offered item, for actions and events alike:

| Offered item                                         | Chosen by default    | Row detail            |
| ---------------------------------------------------- | -------------------- | --------------------- |
| declared with `app.action` or `app.event`            | yes                  | its origin (§1)       |
| in `koopla.json`, and a finder found it              | yes                  | its origin            |
| in `koopla.json`, and no finder found it (**stale**) | no. `--yes` keeps it | `only in koopla.json` |
| any other candidate                                  | no (it's new, §3.2)  | its origin            |

- **A stale entry** is an action or event the app declares in `koopla.json` that none of init's finders traces back to the code: its route was deleted, its server action renamed, its `app.action` removed. The app now declares something it may not serve, so other apps can call an action that fails, or wait for an event that never comes.
- **Interactive:** stale entries are offered unchosen, so the question is asked (§3.2), and Enter puts `- refund_order  action · no code found` in the plan (§6.4). The plan's confirm is the last word. Choosing the entry keeps it, and keeps warning.
- **`--yes`** never removes an entry (ADR-0014 §5), so it is the one answer that doesn't take this default: it keeps every stale entry and prints `W-MANIFEST-STALE` (§9). `--actions` and `--events` decide as usual: a stale name left out is removed, one named is kept and warned about.
- **When the scan finds nothing at all,** init can't read this app's code, so it can't call anything stale: every entry in `koopla.json` is chosen by default, with the detail `only in koopla.json`, and no warning prints. This keeps a hand-written `koopla.json` in an app init doesn't read from being emptied by Enter.
- **Init can be wrong:** a finder can miss code that exists (a route built at runtime, say). So no copy says the code was deleted: the row says `only in koopla.json`, the plan `no code found`, the warning `can't find its code`. Choosing the entry keeps it. Init keeps no state, so that choice is asked again on every run, as with a declined route (§3.2).

## 3. The questions

### 3.1 Order and shape

All questions come after the scan and before the first write (ADR-0014 §7), in this order: app id (only when needed), actions, events, then the plan's confirm (later runs). Each one is answered by a flag or `--yes` (§5).

**Actions** are always a `choose`, titled `Which of these should other apps be able to call?`. Items are in the order found: finder precedence, then path order. Entries that are only in `koopla.json` come last, in file order. Chosen by default: as §2 and §2.1.

**Events:**

| Run        | Every item chosen by default? | Shape                                                                                                                                                    |
| ---------- | ----------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| first      | yes (always, §2)              | the board's list (`+ name  origin`), then `› Publish these 2 events? (Y/n)`. One event: `Publish this event?`. Answering no writes no events             |
| later      | yes                           | not asked (§3.2)                                                                                                                                         |
| later      | no                            | a `choose`, titled `Which events should this app publish?`, items and order as for actions. It must be a choose: `--yes` would say yes to a confirm (§5) |
| any        | n/a: `--events` given         | the flag decides, on a first run too, so one flag works on every run                                                                                     |
| none found | n/a                           | no question. The title line reads `Events · none found in your webhook handlers and database writes`                                                     |

The board's title line, `Events · found in your webhook handlers and database writes`, heads the first run's list. A `choose` uses its own title instead.

**Nothing to choose:** when the scan finds no candidates and `koopla.json` has no actions, the actions question isn't asked. Init still writes the document, so it can be filled in by hand. When the scan also found no events, `W-NOTHING-FOUND` says why and what to do (§1.1).

### 3.2 Later runs ask only when there is something to decide

On a later run a question is asked only when at least one item defaults to not chosen (§2.1): an item that isn't in `koopla.json` and isn't declared through the SDK, or a stale entry. Otherwise every item defaults to chosen, the answer is already known, and the question is skipped without a line. So re-running in an app with nothing new goes straight to the build.

Init keeps no state (ADR-0014 §5), so it can't tell a new route from one you declined last time. A declined route is offered again on every run, not chosen, and Enter keeps it out. That costs one Enter, and it is how a declined route can be added later.

### 3.3 App id

Asked only when `package.json`'s `name`, without its scope, isn't a valid app id (lowercase letters, digits and `-`, starting with a letter, at most 63).

```text
› App id (package.json's name doesn't fit · Enter for shop-web)
```

- The default is the name made to fit: scope dropped, lower-cased, every run of other characters replaced by `-`, trimmed, cut to 63. `--yes` takes it.
- When nothing usable is left (no name, or no letters), there is no default. The hint is `(lowercase letters, digits and -)`, and `--yes` without `--app` fails with `E-NEEDS-ANSWER`.
- An invalid answer is refused in place (OUTPUT.md §7): `✕ Shop_Web isn't an app id · use lowercase letters, digits and -, starting with a letter`.
- Answered: the id in bold, as the kit shows identifiers.

### 3.4 Long lists

The choose list shows at most 12 items. Moving past either end scrolls it, and a dim line under the list says what's hidden: `↓ 46 more` or `↑ 3 more · ↓ 43 more`. The summary line counts every item: `› 14 of 60 selected ✓`. With a flag, nothing is listed: the answered line only. With `--yes`, the list prints once when it leaves an item unchosen, as the question shows it but without the key line, then `› 3 of 4 selected ✓`. When every item is chosen, the answered line only.

## 4. Schema gaps

A gap is a type init can't describe. ADR-0014 §4 leaves it open (`{}`, or `{"type":"object"}` at an input root) instead of guessing `string`, so the board's `set to string for now, edit it in koopla.json` is no longer true.

**Layout:** a warning line per gap at indent 2, then one fix line at indent 4 in default fg, after the last gap.

```text
✓ Built 5 schemas  2 need a look
  ! refund_order.input.reason is any            app/api/orders/[id]/refund/route.ts:9
  ! create_discount.output.rules is a Map       lib/discounts.ts:30
    Each accepts any value for now. Type it in code or set it in koopla.json.
```

- **Why two lines, not the board's one:** the fix is what the user needs in order to act, and OUTPUT.md §2 says that is never only in dim text. On one line, the fix is also the first detail dropped at 80 columns (OUTPUT.md §8). The fix line prints once however many gaps there are. One gap: `It accepts any value for now. Type it in code or set it in koopla.json.`
- **The warning line:** `!` yellow, the dotted path bold, the reason in default fg with the type in blue, and the source as the detail. The ADR's pointer is in JSON as `at`.
- **Dotted paths:** `<action>.input.<prop>`, `<action>.output.<prop>`, `<event>.payload.<prop>` (`order.paid.payload.amount`) and `<Schema>.<prop>`. Array items are `items[]`, map values `metadata.*`, a root is the path itself (`create_order.input`).
- **Reasons:**

  | Gap                                                           | Reason text         |
  | ------------------------------------------------------------- | ------------------- |
  | `any`, `unknown`, `never`                                     | `is any` (the type) |
  | `bigint`, `symbol`                                            | `is a bigint`       |
  | `Map`, `Set`                                                  | `is a Map`          |
  | a function                                                    | `is a function`     |
  | recursion through an anonymous type                           | `refers to itself`  |
  | a `missing` source, such as an untyped `await request.json()` | `has no type`       |
  | Python: a type Pydantic can't describe (`unsupported`, §12.5) | `is a Callable`     |

- **The build line:** `Built N schemas`, where N counts entries in `schemas`, as the `wrote` line does. With no named types: `✓ Built the schemas  3 actions · 2 events`. Gaps add `1 needs a look` or `N need a look`.
- **A gap the user filled** in `koopla.json` isn't warned about again (ADR-0014 §8), so the warning goes away once fixed.
- **Plain:**

  ```text
  warn  refund_order.input.reason is any, app/api/orders/[id]/refund/route.ts:9
        It accepts any value for now. Type it in code or set it in koopla.json.
  ```

- **JSON,** one entry per gap in `warnings`, its facts at the top level as ADR-0006 sets:

  ```json
  {
    "code": "W-SCHEMA-ANY",
    "at": "/actions/refund_order/input/properties/reason",
    "message": "refund_order.input.reason is any. It accepts any value for now. Type it in code or set it in koopla.json.",
    "reason": "any",
    "file": "app/api/orders/[id]/refund/route.ts",
    "line": 9
  }
  ```

The kit's catalogue summary for `W-SCHEMA-ANY` already reads "A schema accepts any value, so contract checks can't see changes." It stays.

## 5. Flags

The ADR's names stay. They are what the user sees in `koopla.json` (`--app`, `--actions`, `--events`) or what other tools use (`--dry-run`, `--no-install`, as in npm and create-next-app).

| Flag                     | Answers                                                              | Notes                                                                                                                            |
| ------------------------ | -------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| `--actions <names>`      | the actions question                                                 | comma-separated names. `--actions ""` chooses none. Any name not offered fails with `E-BAD-ARGUMENT` (exit 2)                    |
| `--events <names>`       | the events question, whatever its shape (§3.1)                       | as `--actions`                                                                                                                   |
| `--app <id>`             | the app id, when asked                                               | invalid: `E-BAD-ARGUMENT`. Ignored on a later run, where `koopla.json`'s `app` stands                                            |
| `--target <module:attr>` | which app object a Python app's scan imports (§12.3)                 | as uvicorn and `flask --app` take it: `invoicer.main:api`, or a factory, `app:create_app`. In a JavaScript app: `E-BAD-ARGUMENT` |
| `--dry-run`              | the plan's confirm: nothing is written, and the SDK isn't added (§7) | the questions are still asked, or answered by flags and `--yes`                                                                  |
| `--no-install`           | skips adding `@koopla/sdk`                                           | the add command becomes Next step 1                                                                                              |
| `--yes`                  | every question with its default, the plan's confirm with yes         | global. Never removes an entry or adds an endpoint the code doesn't declare (ADR-0014 §5). Keeps stale entries and warns (§2.1)  |

The `E-BAD-ARGUMENT` for an unknown name lists what was offered in its `why`, so the fix is in the error: `--actions names refund, which isn't one of the choices` · why: `The choices are refund_order, get_order, list_products and create_discount.`

**Per-command help** (`koopla init --help`), with the parts OUTPUT.md §9 sets:

```text

  koopla init · Describe this app in koopla.json

  Usage  koopla init [options]

  Options
    --actions <names>       Actions other apps may call, comma-separated
    --events <names>        Events this app publishes, comma-separated
    --app <id>              The app id, when the project's name doesn't fit
    --target <module:attr>  The app object to import, in a Python app
    --dry-run               Show what would change, and write nothing
    --no-install            Don't add the SDK; print the command instead
    --yes                   Take every default; never removes an entry
    --json                  Print one JSON result

  Docs koopla.dev/docs/cli/init
```

`--target` widens the option column to 24 cells, so `--actions` and `--events` lose `Choose the`: with it their lines would take 83 columns (BORG-422). `--app` and `--no-install` name no file or package, because they serve Python apps too.

`--target` in a JavaScript app fails with `E-BAD-ARGUMENT` (exit 2): `--target names a Python app object, and this app is JavaScript` · why: `init reads a JavaScript app's code without running it, so there is nothing to choose.`

## 6. Later runs

### 6.1 With changes: the plan and its confirm

```text

  koopla 0.1.0 · describe this app so other apps can use it

✓ Detected Next.js 15  app router · TypeScript · pnpm
✓ Read koopla.json  shop@0.1.0 · 3 actions · 2 events
✓ Found 4 routes and 1 server action  in 0.4s

Which of these should other apps be able to call?
  ◉ refund_order       POST /api/orders/[id]/refund
  ◉ get_order          GET  /api/orders/[id]
  ◯ list_products      GET  /api/products
  ◯ cancel_order       POST /api/orders/[id]/cancel
  ◯ create_discount    server action · lib/discounts.ts
  space to toggle · a for all · enter to confirm
› 2 of 5 selected ✓

✓ Built 5 schemas

  Plan for koopla.json · shop@0.1.0

  ~ refund_order       input adds note · output.status adds "partial"
  ~ Order              schema · total is now number, was string
  - create_discount    action · not chosen

  2 to change · 1 to remove · 6 unchanged

! koopla.json changes, and version is still 0.1.0
    If a hub already has 0.1.0, bump version: a major bump if it breaks callers.

› Write these changes? (Y/n) yes

✓ updated koopla.json     2 changed · 1 removed

Docs koopla.dev/docs/cli/init · the app publishes it the next time it connects
```

- **`Read koopla.json`** is a new step, between Detected and Found: the file's `app@version` and counts. It's where `E-MANIFEST-INVALID` and `E-MANIFEST-YAML` stop the run (§8).
- **The plan** is the kit's plan block (OUTPUT.md §9.5), laid out as on the "koopla rules apply" board: only the word `Plan` bold at indent 2, then `for koopla.json · shop@0.1.0` dim (the board's `{w}Plan{/} {d}for hub.local · main@4f2a91c{/}`), items at indent 2, a blank line, the dim summary.
- **Items, in this order:** added, changed, removed (as on the rules board). Within each: actions, events, schemas, then files, then each in document order. The name column follows OUTPUT.md §8 (aligned, capped at 32).

  | Item               | `+` added                                                      | `~` changed                                     | `-` removed                                                   |
  | ------------------ | -------------------------------------------------------------- | ----------------------------------------------- | ------------------------------------------------------------- |
  | action             | `action · POST /api/orders`                                    | what changed (below)                            | `action · not chosen`. Stale (§2.1): `action · no code found` |
  | event              | `event · lib/refunds.ts:42`                                    | what changed                                    | `event · not chosen`. Stale: `event · no code found`          |
  | entry in `schemas` | `schema · used by get_order.output`                            | `schema · ` and what changed                    | `schema · nothing uses it now`                                |
  | `AGENTS.md`        | `creates it with the koopla block`, or `adds the koopla block` | `the koopla block · new text from koopla 0.2.0` | never                                                         |
  | `@koopla/sdk`      | `pnpm add @koopla/sdk`                                         | never                                           | never                                                         |

- **What changed,** relative to the entry, at most two items joined by `·`, then `+3 more`. The JSON `changes` list has all of them, and `git diff` shows the rest after the write.

  | Change                      | Text                                              |
  | --------------------------- | ------------------------------------------------- |
  | a property added or removed | `input adds note`, `output drops legacy_id`       |
  | a type changed              | `total is now number, was string` (types in blue) |
  | required or not             | `input.note is now required`, `… is now optional` |
  | an `enum` or `const` value  | `output.status adds "partial"`, `… drops "void"`  |
  | a gap appeared              | `input.reason is now any`                         |
  | anything else               | `changes input.note`                              |

- **The summary** counts plan items and leaves zero parts out (`2 to change · 1 to remove · 6 unchanged`). `unchanged` counts actions, events and schema entries.
- **`W-VERSION-UNCHANGED`** prints after the plan and before the confirm, so the user can answer no and bump first. It prints only when the `koopla.json` document changes, not for an AGENTS.md or SDK change. It uses the two-line shape of §4: the warning, then the fix in default fg at indent 4.
- **The confirm** is `Write these changes? (Y/n)`. It defaults to yes, because it changes local files that are in git, not a hub (OUTPUT.md §7).
- **After yes:** the write lines of §1 that apply, then the closing hint above. A later run ends with that hint and no Next block: the app's next `connect()` publishes the new manifest.
- **After no:**

  ```text
  › Write these changes? (Y/n) no

    Nothing written

  See the plan again with npx koopla init --dry-run
  ```

  Exit 0: declining is a choice, not a failure. `Nothing written` is a dim note at indent 2, the last line a closing hint with the command in green.

### 6.2 Nothing to change

```text
✓ Detected Next.js 15  app router · TypeScript · pnpm
✓ Read koopla.json  shop@0.1.0 · 4 actions · 2 events
✓ Found 3 routes and 1 server action  in 0.4s
✓ Built 5 schemas  1 needs a look
  ! refund_order.input.reason is any  app/api/orders/[id]/refund/route.ts:9
    It accepts any value for now. Type it in code or set it in koopla.json.

✓ koopla.json is up to date  4 actions · 2 events · 5 schemas
✓ AGENTS.md is up to date

Docs koopla.dev/docs/cli/init · add --json for machine-readable output
```

- No plan, no confirm, nothing written. "Nothing changed" compares parsed values (ADR-0014 §5).
- Here every found item is already in `koopla.json`, so no question is asked (§3.2). Had `list_products` been declined on the first run, the actions question would come first, as in §6.1, and Enter would keep things as they are.
- Gaps still warn while they hold `{}`: running init again is how people check.
- `AGENTS.md` whose markers are broken prints `W-AGENTS-MD-MARKERS` (§9) in place of its line.

### 6.3 `--dry-run`

A later run prints everything up to the plan and its `W-VERSION-UNCHANGED`, then:

```text
  2 to change · 1 to remove · 6 unchanged

! koopla.json changes, and version is still 0.1.0
    If a hub already has 0.1.0, bump version: a major bump if it breaks callers.

  Dry run · nothing written

┃ Next  npx koopla init
```

- **A first run with `--dry-run`** shows the plan too, with every item `+`, because there is no file to compare with. That is the only way to preview a first run.
- **Nothing to change** prints §6.2 as is: the dry run changes nothing there.
- No SDK is added. If it would be, the plan lists `+ @koopla/sdk`.
- Exit 0. JSON: `"dry_run": true`, every file `unchanged`, and `changes` as the plan.

### 6.4 An entry whose code is gone

The `next-shop` fixture after the first run of §1, with the refund route deleted. Interactive:

```text
✓ Detected Next.js 15  app router · TypeScript · pnpm
✓ Read koopla.json  shop@0.1.0 · 3 actions · 2 events
✓ Found 2 routes, 1 server action and 1 only in koopla.json  in 0.4s

Which of these should other apps be able to call?
  ◉ get_order          GET /api/orders/[id]
  ◯ list_products      GET /api/products
  ◉ create_discount    server action · lib/discounts.ts
  ◯ refund_order       only in koopla.json
  space to toggle · a for all · enter to confirm
› 2 of 4 selected ✓

✓ Built 4 schemas

  Plan for koopla.json · shop@0.1.0

  - refund_order    action · no code found
  - Refund          schema · nothing uses it now

  2 to remove · 8 unchanged

! koopla.json changes, and version is still 0.1.0
    If a hub already has 0.1.0, bump version: a major bump if it breaks callers.

› Write these changes? (Y/n) yes

✓ updated koopla.json     2 removed

Docs koopla.dev/docs/cli/init · the app publishes it the next time it connects
```

The same app with `--yes`:

```text
✓ Detected Next.js 15  app router · TypeScript · pnpm
✓ Read koopla.json  shop@0.1.0 · 3 actions · 2 events
✓ Found 2 routes, 1 server action and 1 only in koopla.json  in 0.4s

Which of these should other apps be able to call?
  ◉ get_order          GET /api/orders/[id]
  ◯ list_products      GET /api/products
  ◉ create_discount    server action · lib/discounts.ts
  ◉ refund_order       only in koopla.json
› 3 of 4 selected ✓

✓ Built 5 schemas

✓ koopla.json is up to date  3 actions · 2 events · 5 schemas
✓ AGENTS.md is up to date

! koopla.json keeps refund_order, and init can't find its code
    Remove it with npx koopla init, or restore its code.

Docs koopla.dev/docs/cli/init · add --json for machine-readable output
```

- Found counts 4, and the question offers 4: the stale entry is counted as `only in koopla.json` (§1).
- `--yes` answers the actions question with the defaults except the stale entry, which it keeps (§2.1). The question is answered rather than skipped because `list_products` is new and unchosen (§3.2), so its list prints (§3.4). The kept entry keeps its schemas, so the counts don't move. In the interactive run, removing `refund_order` leaves its `Refund` schema unused, so the plan removes that too. If `--yes` also has changes to write, the plan and its confirm print as in §6.1, without a `-` line for the entry, and the warning prints after `updated koopla.json`.
- A stale event works the same way, offered last in the events question with the same detail, and planned as `- order.shipped  event · no code found`.

## 7. JSON

ADR-0014 §7's `InitResult`, plus `dry_run`:

```json
{
  "ok": true,
  "app": "shop",
  "version": "0.1.0",
  "dry_run": false,
  "frameworks": [
    {
      "id": "next",
      "name": "Next.js",
      "version": "15.2.4",
      "detail": "app router"
    }
  ],
  "package_manager": "pnpm",
  "files": { "koopla.json": "created", "AGENTS.md": "created" },
  "changes": [{ "kind": "action", "name": "refund_order", "change": "added" }],
  "counts": { "actions": 3, "events": 2, "schemas": 5 },
  "sdk": "added",
  "warnings": [],
  "next": ["docker run -p 127.0.0.1:7400:7400 koopla/hub", "koopla pair"]
}
```

`changes` lists every plan item, on a first run too, so a script sees the same thing either way. JSON has no Found line: `changes` and `counts` already list and count every event, the SDK's included. `--json` never prompts: a question that no flag answers fails with `E-NEEDS-ANSWER` unless `--yes` is given (OUTPUT.md §7).

## 8. Errors

Every error has the layout of OUTPUT.md §5. The `why` says what init saw, and the try items are runnable. Pretty samples:

**`E-NO-PACKAGE-JSON`** (exit 1). When a folder above has a `package.json` or a Python marker, the try item goes there. The code stays, because codes are public; since BORG-422 its copy names the Python markers too (ADR-0033 §12).

```text

  ✕ No app in this folder
    init runs next to package.json, or in a Python app next to pyproject.toml,
    requirements.txt, setup.py or Pipfile.

    Try
    · run it in the app's root: cd ../.. && npx koopla init

  E-NO-PACKAGE-JSON · koopla.dev/docs/errors/no-package-json
```

With none above, the why adds `None of the folders above has one either.` and there is no Try.

**`E-FRAMEWORK-UNSUPPORTED`** (exit 1). The why names what init reads, and the file it looked in. In a Python app that file is whichever declares the dependencies: `pyproject.toml`, `requirements.txt`, or both (`pyproject.toml and requirements.txt list none of them.`).

```text

  ✕ init can't find routes in this app yet
    It reads Next.js (app router), Express, FastAPI and Flask apps. package.json
    has none of them.

    Try
    · write koopla.json by hand: koopla.dev/docs/manifest
    · ask for your framework: github.com/koopla-dev/koopla/issues

  E-FRAMEWORK-UNSUPPORTED · koopla.dev/docs/errors/framework-unsupported
```

With `next` but no `app/` folder, the why is `This Next.js app has no app/ folder. init reads the app router; the pages router comes later.`

**`E-MANIFEST-INVALID`** (exit 1). The checker's problems are listed after the why, as OUTPUT.md §5 sets, never capped.

```text

  ✕ koopla.json isn't a valid manifest
    init only merges into a koopla.json it can read. Nothing was changed.

    · /actions/refund/input  $ref names nothing in this manifest
    · /version               must be a semver version

    Try
    · fix it and run init again: npx koopla init

  E-MANIFEST-INVALID · koopla.dev/docs/errors/manifest-invalid
```

Not JSON at all: the headline is `koopla.json isn't valid JSON`, the problem item is the parser's position and message (`· line 12, column 5  expected , or }`), and a second try item starts over: `· or start over: mv koopla.json koopla.old.json && npx koopla init`.

**`E-MANIFEST-YAML`** (exit 1).

```text

  ✕ This app has koopla.yaml, and init writes koopla.json
    The SDK reads koopla.json only, so init won't write a second manifest.

    Try
    · convert it to koopla.json, then run: npx koopla init
    · or start over: mv koopla.yaml koopla.old.yaml && npx koopla init

  E-MANIFEST-YAML · koopla.dev/docs/errors/manifest-yaml
```

**`E-INSTALL-FAILED`** (exit 1). The write lines print first: the files are written, and the error says so.

```text
✓ wrote koopla.json       3 actions · 2 events · 5 schemas
✓ wrote AGENTS.md         tells your coding tool to keep the manifest current

  ✕ Couldn't add @koopla/sdk
    pnpm add @koopla/sdk exited with 1. koopla.json and AGENTS.md are written.

    ERR_PNPM_FETCH_404  GET https://registry.npmjs.org/@koopla%2Fsdk: 404

    Try
    · add it yourself: pnpm add @koopla/sdk
    · or skip this step: npx koopla init --no-install

  E-INSTALL-FAILED · koopla.dev/docs/errors/install-failed
```

The output shown is its last 5 non-empty lines, dim, at indent 4, cleaned as untrusted text (OUTPUT.md §8). JSON carries all of it in `details.output`. Plain prints each as `      out: …`.

**`E-NEEDS-ANSWER`** (exit 2) is the kit's. For init, the try item uses real values, so it can be copied: `answer it with: --actions refund_order,get_order,create_discount` (the defaults), then `take the default with: --yes`. The plan's confirm has no flag, so its try items are `say yes with: --yes` and `see the plan: --dry-run`.

**Ctrl-C** prints nothing and exits 130 (OUTPUT.md §6). Before the first write nothing is left behind. During `Adding @koopla/sdk` the package manager is stopped, and the files stay written.

## 9. Warnings

Each warning is one line, and a fix line at indent 4 in default fg when the fix isn't in the line itself (§4). None changes the exit code.

| Code                  | Where it prints                                     | Copy                                                                                                                                                                                                                                                                                                                   |
| --------------------- | --------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `W-SCHEMA-ANY`        | under `Built`, one per gap                          | §4                                                                                                                                                                                                                                                                                                                     |
| `W-VERSION-UNCHANGED` | after the plan                                      | `! koopla.json changes, and version is still 0.1.0` / `If a hub already has 0.1.0, bump version: a major bump if it breaks callers.`                                                                                                                                                                                   |
| `W-MANIFEST-MISMATCH` | after the write lines                               | `! koopla.json names 2 things your code doesn't declare  list_products · order.shipped` / `Serve them with @koopla/sdk, or connect() fails. AGENTS.md says how.` The other way round: `! your code declares 1 thing koopla.json leaves out  refund` / `Choose it here or remove it from the code, or connect() fails.` |
| `W-MANIFEST-STALE`    | after the write lines, before `W-MANIFEST-MISMATCH` | `! koopla.json keeps refund_order, and init can't find its code` / `Remove it with npx koopla init, or restore its code.` Several: one line each, then `Remove them with npx koopla init, or restore their code.` once                                                                                                 |
| `W-AGENTS-MD-MARKERS` | in place of the `AGENTS.md` write line              | `! left AGENTS.md alone  its koopla markers don't pair up` / `Keep one <!-- koopla:begin --> and one <!-- koopla:end -->, or delete both.`                                                                                                                                                                             |
| `W-NOTHING-FOUND`     | in place of the Found line                          | §1.1: `! Found no routes or server actions`, its reason, and a fix line that ends `then run npx koopla init again.`                                                                                                                                                                                                    |
| `W-SDK-UNRESOLVED`    | under the Found line, indent 2                      | §1.1: `! 2 declared with the SDK, and init can't read them yet  refund · order.paid` / `init reads them once @koopla/sdk is installed.`                                                                                                                                                                                |

The names in `W-MANIFEST-MISMATCH`'s detail are dropped from the end at narrow widths, as any detail is. Its JSON has every name in `details.only_in_manifest` and `details.only_in_code`.

### 9.1 `W-MANIFEST-STALE`

It prints for every stale entry (§2.1) that the written `koopla.json` still has: kept by `--yes`, chosen in the question, or named in `--actions` or `--events`. An entry the run removes isn't warned about: the plan's `-` line already says it. "After the write lines" means after `updated koopla.json` or `koopla.json is up to date`. A dry run prints it after the plan's summary, before `W-VERSION-UNCHANGED`, for the entries the plan keeps.

```text
! koopla.json keeps refund_order, and init can't find its code
! koopla.json keeps order.shipped, and init can't find its code
    Remove them with npx koopla init, or restore their code.
```

- **The line:** `!` yellow, the name bold, the rest default fg. No detail. The name is the subject, so it is never dropped. A name too long for the line wraps as OUTPUT.md §8 sets.
- **The fix line** prints once, after the last entry, in default fg at indent 4 with `npx koopla init` green: it's the command that offers the removal (§2.1).
- **No double warning:** a stale entry is left out of `W-MANIFEST-MISMATCH`'s `koopla.json names …` line and its `details.only_in_manifest`. Both would say the code lacks it, and this one says what to do.
- **Plain:**

  ```text
  warn  koopla.json keeps refund_order, and init can't find its code
        Remove it with npx koopla init, or restore its code.
  ```

- **JSON,** one entry per stale entry in `warnings`. As everywhere in JSON, the command is `koopla init`, without `npx`:

  ```json
  {
    "code": "W-MANIFEST-STALE",
    "at": "/actions/refund_order",
    "message": "koopla.json keeps refund_order, and init can't find its code. Remove it with koopla init, or restore its code.",
    "kind": "action",
    "name": "refund_order"
  }
  ```

- **Catalogue summary:** "koopla.json declares an action or event init can't find in the code, so other apps may rely on something this app no longer serves."

**CLAUDE.md without `@AGENTS.md`** isn't a warning: a dim note at indent 2 under the AGENTS.md line, `Claude Code reads CLAUDE.md, which doesn't import AGENTS.md · add @AGENTS.md to it`. Init never edits CLAUDE.md (ADR-0014 §6).

## 10. The AGENTS.md block

It depends only on the CLI version and the frameworks (ADR-0014 §6). The framework lines are the only variable part: one paragraph for Next.js, one for Express, both when both are found. With neither (an SDK-only app), the "Hub calls" line says `Pass app.fetch to your server as the handler for POST requests at transport.url's path.`

```md
<!-- koopla:begin -->

## Koopla

This app works with other apps through a [Koopla](https://koopla.dev/docs) hub. `koopla.json` is its contract: other apps rely on every action and event in it, so keep it true. `npx koopla init` writes this section; edit outside the markers.

### Serve the contract with `@koopla/sdk`

Declare every action and event in `koopla.json` in code, with the same name. The app can't connect while the two disagree.

    // lib/koopla.ts
    import { koopla } from "@koopla/sdk";

    export const app = koopla({ name: "<the app in koopla.json>" });
    app.action("refund_order", RefundInput, async (input, call) => { … });
    export const orderPaid = app.event("order.paid", OrderPaid);

- Give each one a schema (Zod, Valibot, ArkType or any Standard Schema) that matches its TypeScript types.
- Publish an event after the change it reports is saved: `await orderPaid.publish(payload)`, or `await app.publish("order.paid", payload)`.
- Hub calls arrive in `app/api/koopla/route.ts`, which holds one line: `export const POST = app.fetch;` (Next.js)
- Hub calls arrive through `server.post("/koopla", expressHandler(app))`, from `@koopla/sdk/express`, mounted before `express.json()`. Call `await app.connect()` at startup. (Express)

### When you change the code

- After adding an endpoint or changing the types a handler takes or returns, declare it with the SDK, then run `npx koopla init --yes`. It updates `koopla.json` and keeps what was edited there by hand.
- Fix a `W-SCHEMA-ANY` warning by giving the value a real type in code, or by setting its schema in `koopla.json`.
- Bump `version` in `koopla.json` whenever the contract changes. Removing or renaming an action, event or field, or making an input stricter, breaks other apps: bump the major version.

<!-- koopla:end -->
```

- The code sample is indented, not fenced, so the block holds no backtick fence that could close an outer one when a tool quotes it.
- The names in the sample (`refund_order`, `order.paid`) are the same for every app. They show the naming rules, and the block never carries app data.

## 11. Snapshots for the build

ADR-0014 §9 lists the command tests. Each state below gets `pretty`, `no-color` and `json` snapshots in `cli/test/__snapshots__/commands/init.<state>.<mode>.txt`, and the Designer reviews the pretty ones against this spec and the board:

`first-run` (the board, on the `next-shop` fixture), `first-run-express`, `first-run-yes-express` (`--yes` adds no route, and the empty note of §1.2), `first-run-none-chosen-express` (§1.2, interactive, nothing chosen), `first-run-yes-sdk` (`--yes` adds what the SDK declares, on `express-billing`), `first-run-no-install`, `first-run-dry-run`, `first-run-app-id`, `later-nothing`, `later-plan` (yes), `later-plan-declined`, `later-dry-run`, `later-yes-no-tty`, `needs-answer`, `agents-md-markers`, `manifest-mismatch`, `stale-entry` (§6.4, interactive, the plan's `-` line), `stale-entry-yes` (§6.4, `--yes`), `sixty-routes` (§3.4), and one per error of §8. From §1.1 (BORG-503): `first-run-express-js` (a JavaScript Express app with no `@types/express`, routes found), `nothing-found` (`no-matches`), `nothing-found-not-installed`, `sdk-unresolved` (the SDK added this run), `sdk-unresolved-no-install`. In every snapshot, Found's actions total the number of actions offered, and its SDK part counts every `app.event` too (§1). `first-run-yes-sdk` (`express-billing`, one action and one event) prints `✓ Found 1 action and 1 event declared with the SDK, and 1 route`, and `manifest-mismatch` prints `✓ Found 1 action declared with the SDK, 2 routes and 1 server action`.

## 12. Python projects (BORG-422)

[ADR-0033 §12](../../docs/adr/0033-python-sdk-api-schemas-transports-packaging-and-init.md#12-koopla-init-for-python-projects) keeps everything after the scan as ADR-0014 decided, so §1 to §10 hold for FastAPI and Flask apps as they are: the questions, the flags, the plan, the warnings, the write lines and JSON. This section gives the copy that is Python's alone: the Detected line, the new Imported line, origins and gaps, adding the SDK, the Next block, the two new errors and the AGENTS.md block.

The CLI is still the npm package, so every command a Python user is told to run is `npx koopla …`, as in a JavaScript app (ADR-0033 Consequences: Python developers need Node 24 for the CLI).

### 12.1 The first run

A FastAPI app with uv, before it uses the SDK. It's the common case: a vibe-coded backend with routes and Pydantic models.

```text

  koopla 0.1.0 · describe this app so other apps can use it

✓ Detected FastAPI 0.115  Python · uv
✓ Imported app.main:app  Python 3.13 · .venv
✓ Found 4 routes  in 0.9s

Which of these should other apps be able to call?
  ◉ create_order     POST   /orders
  ◉ get_order        GET    /orders/{order_id}
  ◯ list_orders      GET    /orders
  ◯ delete_order     DELETE /orders/{order_id}
  space to toggle · a for all · enter to confirm
› 2 of 4 selected ✓

Events · none declared with app.event

✓ Built 2 schemas  1 needs a look
  ! get_order.output is Any  app/main.py:31
    It accepts any value for now. Type it in code or set it in koopla.json.

✓ wrote koopla.json       2 actions · 0 events · 2 schemas
✓ wrote AGENTS.md         tells your coding tool to keep the manifest current
✓ added koopla            uv add · 1.4s

  Your code doesn't serve these yet. AGENTS.md tells your coding tool how.

┃ Next
┃ 1  Run a hub         docker run -p 127.0.0.1:7400:7400 koopla/hub
┃ 2  Pair this app     npx koopla pair

Docs koopla.dev/docs/quickstart · add --json for machine-readable output
```

Line by line, where it differs from §1:

- **Detected.** The subject is the framework and its version: the major version (`Flask 3`), or major and minor while the major is 0 (`FastAPI 0.115`), because FastAPI's 0.x minors are its breaking releases. The version is the locked one (`uv.lock`, `poetry.lock`, `pdm.lock`), else an exact `==` pin; a range alone gives no version (`✓ Detected FastAPI  Python · pip`), since its lower bound may not be what's installed. Both frameworks: `FastAPI 0.115 and Flask 3`. The detail is `Python` and the package manager as it writes itself: `uv`, `Poetry`, `PDM`, `pip`. Detected still prints before anything runs (ADR-0033 §12), so it carries no Python version.
- **Imported** is a new step between `Read koopla.json` (later runs) and Found. Its spinner label is `Importing app.main:app`, with the target as soon as discovery names it, so a slow import shows what is running. The result:
  - **The subject** is the target as uvicorn takes it, `module:attr`. A Flask factory shows the call: `app:create_app()`.
  - **The detail** is the Python version, major and minor, and where it came from: the virtual environment's path relative to the app root (`.venv`, `venv`, `../../.venv`); for `$VIRTUAL_ENV` outside the repository, its path with `~` for the home folder, dropped from the end at narrow widths as any detail is; `python3 on PATH` when there is no environment.
  - It's what the user needs when the scan surprises them: which object init ran, and in which Python. `E-PYTHON-ENV` and `E-PYTHON-APP` (§12.6) take its place when it fails.
- **Found** has no `server action` part in a Python app. Its parts are `N actions declared with the SDK` (with its events, as §1 sets), `N routes` and `N only in koopla.json`. Nothing found: `✓ Found no routes  in 0.9s`. The time counts the import and the scan, which run in one process.
- **Events.** Python has no webhook or database finder, so the SDK is the only source of events. The title line reads `Events · declared with app.event` above the first run's list, and `Events · none declared with app.event` when there are none. The first run's confirm is §3.1's: `› Publish these 2 events? (Y/n)`.
- **Spinner labels:** `Detecting project`, `Reading koopla.json`, `Importing <target>` (it lasts until the scan ends, so there is no `Scanning routes`), `Building schemas from your type hints`, `Adding koopla`.
- **The wiring note, the empty note and Next** follow §1 and §1.2, with §12.4's changes for adding the SDK.

Plain:

```text
ok    Detected FastAPI 0.115  Python, uv
ok    Imported app.main:app  Python 3.13, .venv
ok    Found 4 routes  in 0.9s
```

### 12.2 Origins and names

| Origin                    | Detail                                       |
| ------------------------- | -------------------------------------------- |
| `app.action`, `app.event` | `app.action · invoicer/actions.py:11`, as §1 |
| FastAPI route             | `POST /orders/{order_id}/refund`             |
| Flask route               | `POST /orders/<int:order_id>/refund`         |
| entry in koopla.json only | `only in koopla.json`, as §1                 |

- **Paths are shown as the app writes them,** `{order_id}` in FastAPI and `<int:order_id>` in Flask, so the user finds the route by searching for it. Names come from `names.ts` as in JavaScript (ADR-0033 §12), so both give `refund_order`.
- The method column is padded as in §1. A Flask rule with several methods is one row per method, each with its own name, as Express's `app.route().get().post()` is.
- File paths are relative to the app root with `/`, on Windows too.

### 12.3 `--target`

`--target <module:attr>` names the object the scan imports: a FastAPI or Flask app, or a Flask factory, which init calls with no arguments. It's the form uvicorn and `flask --app` take, so a user can copy it from how they start the app.

- **Given,** it replaces discovery: init imports exactly that, and the Imported line shows it.
- **Not given,** discovery finds one object or stops with `E-PYTHON-APP` (§12.6): `not_found` when there is none, `ambiguous` when there are several. The `ambiguous` error lists each with its `--target` value, so the fix is a copy.
- **On a later run** `--target` must be given again: init keeps no state (ADR-0014 §5). The AGENTS.md block (§12.7) names it when the run used it, so a coding tool re-runs init the same way.

### 12.4 Adding the SDK, and Next

uv, Poetry and PDM record a dependency, so init adds `koopla` as it adds `@koopla/sdk`: `✓ added koopla  uv add · 1.4s`, with `poetry add` and `pdm add`. `--no-install`, a dry run, or a failed add put `Add the SDK  uv add koopla` first in Next, as §1 does. `E-INSTALL-FAILED` (§8) keeps its layout with `koopla` in place of `@koopla/sdk`: `✕ Couldn't add koopla` / `uv add koopla exited with 1. koopla.json and AGENTS.md are written.` Until BORG-419 publishes `koopla` this is what a real add prints, as it was for `@koopla/sdk` before P3.

**pip** can't record a dependency, so init never runs it (ADR-0033 §12). What prints depends on two facts the scan reports: whether a dependency file lists `koopla`, and whether `koopla` imports in the app's Python.

| Listed | Imports | Output                                                                                |
| ------ | ------- | ------------------------------------------------------------------------------------- |
| yes    | yes     | nothing                                                                               |
| yes    | no      | Next starts with `1  Install the SDK  pip install koopla`                             |
| no     | yes     | the dependency note                                                                   |
| no     | no      | Next starts with `1  Add the SDK  pip install koopla`, and the dependency note prints |

- **The dependency note** is an aside like the wiring note (indent 2, default fg, the file in blue), after it when both print: `  pip doesn't record dependencies, so add koopla to requirements.txt too.` The file is the one that lists the framework: `requirements.txt` (or the `requirements*.txt` that does), else `pyproject.toml's dependencies`. 73 columns with `requirements.txt`, so it fits.
- **The pip command** is the one that reaches the app's Python: `pip install koopla` when that environment is active (`$VIRTUAL_ENV`), `.venv/bin/pip install koopla` when init found it itself (`.venv\Scripts\pip` on Windows), and `python3 -m pip install koopla` for `python3 on PATH`.
- JSON's `sdk` is `"added"`, `"present"`, or `"not_added"` for every row where pip has something to do. `next` lists the command, as for every other Next step.

The pip first run, below the questions:

```text
✓ wrote koopla.json       2 actions · 0 events · 2 schemas
✓ wrote AGENTS.md         tells your coding tool to keep the manifest current

  Your code doesn't serve these yet. AGENTS.md tells your coding tool how.
  pip doesn't record dependencies, so add koopla to requirements.txt too.

┃ Next
┃ 1  Add the SDK       .venv/bin/pip install koopla
┃ 2  Run a hub         docker run -p 127.0.0.1:7400:7400 koopla/hub
┃ 3  Pair this app     npx koopla pair

Docs koopla.dev/docs/quickstart · add --json for machine-readable output
```

### 12.5 Gaps and warnings

Gaps are §4's, with Python's type names in the reason, so the user sees the type they wrote:

| Gap (ADR-0033 §12)                            | `reason`      | Reason text                                     |
| --------------------------------------------- | ------------- | ----------------------------------------------- |
| `Any`, `object`                               | `any`         | `is Any`, `is object`                           |
| a type Pydantic can't describe                | `unsupported` | `is a Callable`, `is a deque` (the type's name) |
| no annotation (an input, or a missing return) | `missing`     | `has no type`                                   |
| a Flask request body                          | `missing`     | `has no type`                                   |

- **The type is blue,** as in §4. Its name is the one in the code, without the module (`deque`, not `collections.deque`).
- **The fix line** is §4's. When every gap listed is a Flask body, it reads `Flask doesn't type request bodies. Declare it with @app.action, or set it in koopla.json.` (one) or `… Declare them with @app.action, …` (several), since "type it in code" has no Flask form.
- **`W-NOTHING-FOUND`** (§1.1): `no-matches` only, since an app whose packages aren't installed stops with `E-PYTHON-ENV`. `! Found no routes  9 files in 0.9s` / `Declare actions with @app.action, then run npx koopla init again.`
- **`W-SDK-UNRESOLVED`** never prints for Python: code that imports `koopla` while it isn't installed can't be imported, and that is `E-PYTHON-ENV`.

### 12.6 Errors

Both are exit 1 and have OUTPUT.md §5's layout. Their pages are `koopla.dev/docs/errors/python-env` and `…/python-app`.

#### `E-PYTHON-ENV`: the app's Python can't run the scan

The headline says what's missing, the why says where init looked, and the try items install it. Every case ends with `· then run init again: npx koopla init`.

No Python at all, or one older than 3.11:

```text

  ✕ No Python 3.11 or later for this app
    init imports the app in its own Python, and found none: no active virtual
    environment, no .venv or venv, and no python3 on PATH.

    Try
    · make one: uv sync --python 3.11
    · then run init again: npx koopla init

  E-PYTHON-ENV · koopla.dev/docs/errors/python-env
```

```text

  ✕ This app's Python is 3.9, and init needs 3.11 or later
    init imports the app in its own Python, the one in .venv.
```

The framework isn't installed:

```text

  ✕ This app's packages aren't installed in .venv
    fastapi doesn't import in its Python 3.13, so init can't load the app.

    Try
    · install them: uv sync
    · then run init again: npx koopla init

  E-PYTHON-ENV · koopla.dev/docs/errors/python-env
```

The code imports `koopla`, and it isn't installed:

```text

  ✕ koopla isn't installed in .venv
    app/koopla.py imports it, so init can't load the app without it.

    Try
    · add it: uv add koopla
    · then run init again: npx koopla init
```

- **Where it looked** is the Imported line's detail (§12.1): `in .venv`, `in ../../.venv`, `for python3 on PATH`. With no environment, the framework headline is `This app's packages aren't installed` and the why adds `, and init found no virtual environment`.
- **The version in "make one"** is `.python-version`'s when it names 3.11 or later, else `requires-python`'s lower bound when that is 3.11 or later, else `3.11`.
- **Try commands, by package manager:**

  | Case                 | uv                      | Poetry                                  | PDM                           | pip                                                                     |
  | -------------------- | ----------------------- | --------------------------------------- | ----------------------------- | ----------------------------------------------------------------------- |
  | no or old Python     | `uv sync --python 3.11` | `poetry env use 3.11 && poetry install` | `pdm use 3.11 && pdm install` | `python3.11 -m venv .venv && .venv/bin/pip install -r requirements.txt` |
  | packages             | `uv sync`               | `poetry install`                        | `pdm install`                 | `<pip> install -r requirements.txt`, or `<pip> install -e .`            |
  | `koopla`, listed     | `uv sync`               | `poetry install`                        | `pdm install`                 | `<pip> install koopla`                                                  |
  | `koopla`, not listed | `uv add koopla`         | `poetry add koopla`                     | `pdm add koopla`              | `<pip> install koopla`                                                  |

  `<pip>` is §12.4's pip command. With no environment, the pip "packages" item makes one first: `python3 -m venv .venv && .venv/bin/pip install -r requirements.txt`. uv fetches Python itself; for the others, when init found no Python 3.11 or later anywhere, a first item reads `· install Python 3.11 or later: python.org/downloads`. Long commands wrap with a hanging indent (OUTPUT.md §8).

- **JSON** `details`: `reason` (`no_python`, `old_python`, `packages_missing`, `koopla_missing`), `python` (`"3.9.6"`, or `null`), `environment` (the Imported detail's path, or `null`), and `module` (`"fastapi"`, `"koopla"`) for the last two.
- **Catalogue summary:** "init needs the app's own Python, 3.11 or later, with its packages installed, to read the app's types."

#### `E-PYTHON-APP`: the app object can't be loaded

`not_found`, FastAPI:

```text

  ✕ init can't find the app's FastAPI object
    It looks for a module-level FastAPI(…). None of the 14 .py files has one.

    Try
    · name it as uvicorn takes it: npx koopla init --target main:app

  E-PYTHON-APP · koopla.dev/docs/errors/python-app
```

Flask's why is two lines, `It looks for a module-level Flask(…) or a create_app or make_app factory.` / `None of the 9 .py files has one.`, and its try `· name it as flask --app takes it: npx koopla init --target app:create_app`. The try is the one item that isn't the app's own value, because init found none: the example is each tool's documented default, so it teaches the form.

`--target` that names nothing is `not_found` too, with the target in the headline:

| `--target` names              | Headline and why                                                               |
| ----------------------------- | ------------------------------------------------------------------------------ |
| a module Python can't find    | `No module app.mian in this app` / `Python can't find it from the app root.`   |
| an attribute the module lacks | `app.main has no attribute api` / `It imported, and has nothing by that name.` |
| something that isn't an app   | `app.main:api isn't a FastAPI or Flask app` / `It's a dict.` (the type's name) |

Its try is `· use the one init found: npx koopla init --target invoicer.main:api` when discovery finds exactly one, else `· let init look for it: npx koopla init`.

`ambiguous`:

```text

  ✕ This app has 2 FastAPI objects, and init imports one
    Choose the one your server runs.

    · invoicer.admin:admin   invoicer/admin.py:12
    · invoicer.main:api      invoicer/main.py:31

    Try
    · choose one: npx koopla init --target invoicer.admin:admin

  E-PYTHON-APP · koopla.dev/docs/errors/python-app
```

The facts list every object found, in path order, with its `--target` value and where it's made. The try uses the first. A FastAPI and a Flask object: `This app has 2 app objects, and init imports one`.

`several_sdk_apps` (BORG-422's build): the app makes more than one `Koopla`, and the `sdk` finder reads one (ADR-0033 §12):

```text

  ✕ This app makes 2 Koopla objects, and init reads one
    An app has one Koopla, which declares all of its actions and events.

    · app/koopla.py:7
    · app/admin.py:4

    Try
    · keep one, then run init again: npx koopla init

  E-PYTHON-APP · koopla.dev/docs/errors/python-app
```

`import_failed`:

```text

  ✕ Importing app.main:app raised KeyError
    init imports the app to read its routes and types, as uvicorn does. It
    loads no .env file.

    KeyError: 'DATABASE_URL'
      at app/db.py:8

    Try
    · fix it, then run init again: npx koopla init

  E-PYTHON-APP · koopla.dev/docs/errors/python-app
```

- **The exception** prints as E-INSTALL-FAILED's output does (§8): dim, indent 4, cleaned as untrusted text, at most 5 lines. The first is `<type>: <message>`; then `at <file>:<line>`, indent 6, for the innermost frame in the app's own files, so the user lands in their code, not in a library. JSON has the whole message.
- **`It loads no .env file`** is in the why because a missing variable is the likeliest failure: init's Python gets the shell's environment without `KOOPLA_*` (ADR-0033 §12), and nothing from `.env`.
- **A `ModuleNotFoundError`** for a module other than the framework or `koopla` puts `· install the app's packages: uv sync` (§12.6's "packages" command) before the fix item: it's the likeliest cause.
- **JSON** `details`: `reason`; `target` (or `null` for `not_found` without `--target`); for `not_found`, `files`; for `ambiguous`, `candidates`, each `{ "target", "file", "line" }`; for `several_sdk_apps`, `apps`, each `{ "file", "line" }`; for `import_failed`, `exception`: `{ "type", "message", "file", "line" }`.
- **Catalogue summary:** "init can't load the app object it needs to read a Python app's routes and types."

**Ctrl-C** during `Importing …` stops the scanner's process. Nothing is written before it, as §8 says.

### 12.7 The AGENTS.md block

The Python block replaces §10's whenever init detected a Python project, so a folder gets one language's block. Its framework lines are the variable part, as in §10: one for FastAPI, one for Flask, both when both were found. The `(FastAPI)` and `(Flask)` marks below say which line is which and aren't printed.

```md
<!-- koopla:begin -->

## Koopla

This app works with other apps through a [Koopla](https://koopla.dev/docs) hub. `koopla.json` is its contract: other apps rely on every action and event in it, so keep it true. `npx koopla init` writes this section; edit outside the markers.

### Serve the contract with `koopla`

Declare every action and event in `koopla.json` in code, with the same name. The app can't connect while the two disagree.

    # app/koopla.py
    from koopla import Call, Koopla

    app = Koopla(name="<the app in koopla.json>")

    @app.action("refund_order")
    def refund_order(input: RefundInput, call: Call) -> Refund: …

    order_paid = app.event("order.paid", OrderPaid)

- Type each input, output and payload with a Pydantic model, a dataclass or a `TypedDict`. `koopla init` builds the schemas in `koopla.json` from these types.
- Publish an event after the change it reports is saved: `order_paid.publish(payload)`, or `await order_paid.apublish(payload)` in async code.
- Hub calls arrive through `api.include_router(router(app))`, from `koopla.fastapi`. Call `app.connect()` in the app's lifespan and `app.close()` when it ends. (FastAPI)
- Hub calls arrive through `flask_app.register_blueprint(blueprint(app))`, from `koopla.flask`. Call `app.connect()` once the app is created. (Flask)
- The SDK reads `KOOPLA_HUB` and `KOOPLA_TOKEN` from the environment, never from `.env` files: load `.env.local` when you start the app.

### When you change the code

- After adding an endpoint or changing the types a handler takes or returns, declare it with the SDK, then run `npx koopla init --yes`. It imports the app to read its types, so run it with the app's virtual environment active. It updates `koopla.json` and keeps what was edited there by hand.
- Fix a `W-SCHEMA-ANY` warning by giving the value a real type in code, or by setting its schema in `koopla.json`.
- Bump `version` in `koopla.json` whenever the contract changes. Removing or renaming an action, event or field, or making an input stricter, breaks other apps: bump the major version.

<!-- koopla:end -->
```

- **The sample is the same for every app,** as §10's is, and indented rather than fenced for the same reason. Its names match §10's, so the naming rules read the same in both languages.
- **With `--target`,** the init command in "When you change the code" carries it: `npx koopla init --yes --target invoicer.main:api`. It's the one value from the run in the block, and without it a coding tool's re-run stops at `E-PYTHON-APP`.
- **Updating:** the block depends on the CLI version, the language, the frameworks and the target, so a change in any of them is the plan's `~ AGENTS.md  the koopla block · …` item (§6.1).

### 12.8 JSON

§7's `InitResult` as it is, with Python's values: `frameworks` entries `{ "id": "fastapi", "name": "FastAPI", "version": "0.115.6", "detail": null }` and `{ "id": "flask", … }`, and `package_manager` `"uv"`, `"poetry"`, `"pdm"` or `"pip"`. One field is added, absent for JavaScript apps, so a script can see what ran:

```json
{
  "python": {
    "version": "3.13.1",
    "environment": ".venv",
    "target": "app.main:app"
  }
}
```

`environment` is the Imported line's detail, or `null` for `python3 on PATH`.

### 12.9 Snapshots

Each gets `pretty`, `no-color` and `json`, on a recorded scan (ADR-0033 §12), and the Designer reviews the pretty ones against this section:

`python-first-run` (§12.1, FastAPI with uv), `python-first-run-pip` (§12.4, the "no, no" row), `python-first-run-flask` (a factory, the Flask origins of §12.2 and a Flask body's fix line), `python-first-run-sdk` (an app declaring one action and one event, so `Events · declared with app.event` and its confirm), `python-later-nothing` (`examples/invoicer-py` with `--yes`, §13 step 4 of ADR-0033), `python-target` (`--target` given, with the AGENTS.md command that carries it), `python-schema-unsupported`, `python-nothing-found`, and one per case of §12.6: `python-env-no-python`, `python-env-old-python`, `python-env-packages`, `python-env-koopla`, `python-app-not-found`, `python-app-not-found-flask`, `python-app-target-missing`, `python-app-ambiguous`, `python-app-several-sdk`, `python-app-import-failed`. Plus `no-package-json` and `framework-unsupported-python` for §8's new copy, and `target-in-javascript` for §5's `E-BAD-ARGUMENT`.

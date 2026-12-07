# ADR-0023: The Contracts page: comparing any two versions, the schema diff and rule use

- **Status:** Accepted
- **Date:** 2026-12-07
- **Issue:** BORG-413

## Context

BORG-413 builds the Contracts page. It shows every app's contract and what changed between its versions, so a breaking change is easy to understand and fix. Per app it shows the current version, its actions and events with their schemas, and the rules that use each one. A version history leads to a diff that marks each change safe or breaking. Long change lists group by action or event, fold safe changes and filter to breaking only. A breaking change links to the paused rule and to the pin. The Overview's contract summary links here. It is done when a manifest with 40 changes stays scannable and the page matches the Contracts artboard.

**What the page needs, and where it comes from today:**

| The page needs                                                                          | Where it comes from today                                                                                                                                       |
| --------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Every app, its current version, when it was published                                   | `GET /api/v1/apps` (ADR-0005 §7, ADR-0012 §3)                                                                                                                   |
| Whether its current version is breaking and which rules it pauses                       | `App.contract`: `version`, `against`, `breaking`, `paused` ([ADR-0022 §9](0022-auto-pause-paused-queue-and-pinning.md#9-the-api-the-audit-entries-and-the-cli)) |
| Every version of an app, with when each was published                                   | `GET /api/v1/apps/{app}/manifests`, highest precedence first                                                                                                    |
| A version's schemas                                                                     | `GET /api/v1/apps/{app}/manifests/{version}`: the canonical document                                                                                            |
| The changes from the version before, each safe or breaking, and the rules that use each | `GET /api/v1/apps/{app}/check`: the report the publish stored ([ADR-0022 §3, §11](0022-auto-pause-paused-queue-and-pinning.md#11-storage))                      |
| The rules that use each action and event                                                | `GET /api/v1/rules`: each active rule's `on` and `call`                                                                                                         |
| Each rule's pauses and pins                                                             | `GET /api/v1/rules/state` (ADR-0022 §9)                                                                                                                         |
| Pinning a rule and undoing it                                                           | `PUT` and `DELETE /api/v1/rules/{rule}/pins/{app}` (ADR-0022 §5)                                                                                                |
| Live updates                                                                            | the `apps` and `rules` topics. A publish sends `apps`; a pause, pin or apply sends `rules`                                                                      |

**One thing is missing.** The artboard's version line says "click one to compare with v3.1.0": the page compares the current version with any earlier one. The stored check holds one comparison only, the current version with the one current before it. Its rule use is also frozen at publish time, so after a rule apply it can name rules that no longer exist and miss new ones. `spec/compat` is pure and bounded (ADR-0020 §1, §3.5), so the hub can compare any two stored versions when asked.

**The artboard** (`design/source/Contracts.dc.html`): a list "Problems first, then most recently changed", each app with ✓ or ✕, "4 breaking changes · 18 min ago" or "passing · changed 2 h ago". A header "56 apps · 55 passing · 1 breaking · checked on every deploy" and a nav badge "Contracts 1". The selected app's name, version and "4 breaking changes", "Published 18 min ago by the Budget app on deploy · checked against 2 rules" and "Open manifest →". A version line. One tab per action. A side-by-side schema diff whose lines carry − and +, coral when breaking and green when safe. "Rules affected (2)", each "paused automatically", or "pinned to v3.0.2 · running" after "Pin rules to v3.0.2", which becomes "✓ Pinned to v3.0.2 · undo". "Contract policy" and "Notify app owner".

This ADR decides the one new read, the page's queries and how it joins them, how the page ranks apps, groups and filters changes, draws the schema diff and places each finding on its lines, how rule use, rule state, links and pins work, the URL, what stays out, and the tests.

**Not decided here:** the page's layout, copy and states, which the Designer's spec decides (`design/specs/dashboard-contracts.md`, §12). The Rules page and its rule route are BORG-412's.

## Decision

### 1. What changes, by package

```text
spec/
└── hub-api.schema.json     ContractComparison, ContractComparisonQuery (§2)

hub/internal/
├── domain/                 ContractComparison (§2)
├── core/                   Registry.Compare (§2)
└── transport/httpapi/      GET /api/v1/apps/{app}/compare (§2)

dashboard/src/
├── api/queries.ts          comparison, manifest list and rule state queries (§3)
├── shell/                  the Contracts nav badge (§4)
├── routes.tsx              /contracts/$app, and /rules/$id if BORG-412 hasn't added it (§9)
├── features/apps/          Review links point at Contracts (§9)
└── pages/contracts/        status.ts, changes.ts, schemaDiff.ts, ruleUse.ts, search.ts and the page (§4–§9)

design/specs/               dashboard-contracts.md, the Designer's (§12)
```

No new package, port, store method, migration, topic or dependency. `spec/compat` stays the only comparer.

### 2. The new read: `GET /api/v1/apps/{app}/compare?from=V&to=W`

It compares two stored versions of one app with the active rules that use it, now.

```jsonc
{
  "app": "budget",
  "from": "3.0.2",
  "to": "3.1.0",
  "revision": 14, // the active rule set whose rules were compared; 0 when none was applied
  "report": {
    "breaking": true,
    "affected": ["expenses-to-budget", "invoice-to-budget"],
    "findings": [
      {
        "code": "type_changed",
        "effect": "breaking",
        "at": "/actions/add_row/input",
        "path": ["amount"],
        "reason": "number → string",
        "rules": [{ "rule": "invoice-to-budget", "fields": ["amount"] }],
      },
    ],
  },
}
```

- **`report` is `compat.Compare(from, to, rules)`,** where `rules` are the active rules that name the app at either end. Pins and pauses don't change it: it says what changed between two versions and which rules use each change. What a rule is held to is `GET /rules/state`'s job.
- **Both versions are required,** and any two stored versions may be compared, in either order. `from` is `before` and `to` is `after`, so the effects read as moving from `from` to `to`. `from` equal to `to` gives an empty report, not an error. There is no default for `to`: with both versions in the URL, the answer depends only on the two versions, which never change (ADR-0005 §2), and on `revision`.
- **Errors:** 400 `query_invalid` when `from` or `to` is missing, repeated or not a version (checked against `ContractComparisonQuery`, as for the Events and Audit queries); 404 `app_not_found`; 404 `manifest_not_found` naming the version. Only the operator reads it.
- **`hub-api.schema.json`** gains `ContractComparison` and `ContractComparisonQuery`. The report is ADR-0020 §6's `CompatReport`, unchanged.

**Layering.** It is a registry read, beside `Manifests` and `Check`:

```go
package core

// Compare compares two stored versions of an app with the active rules that
// use it (ADR-0020 §2, ADR-0023 §2). It fails with a *domain.NotFoundError
// for an unknown app or version. Only the operator reads it.
func (r *Registry) Compare(ctx context.Context, who domain.Principal, id domain.AppID, from, to string) (domain.ContractComparison, error)
```

```go
package domain

// ContractComparison is two stored versions of an app compared with the
// rules of one revision of the active set (ADR-0023 §2).
type ContractComparison struct {
	App      AppID
	From, To Version
	Revision int
	Report   CompatReport
}
```

- One `View` reads the app, both manifest records and the active set's revision, through `activeSet` and its `ruleSets` cache. The compare runs after the `View`, outside any transaction: `contracts.get` for each side (cached by digest), then `domain.CompareContracts(before, after, set.using(app))`. So comparing never holds a read transaction while it computes.
- `Registry` already owns `holds.contracts` and `holds.ruleSets`; `Compare` uses the same two caches, so a comparison and a publish compile each manifest and rule set once.
- **Cost:** at most 50,000 schema nodes per compare (ADR-0020 §3.5), on the operator's request only, at most once per version pair and revision per tab (§3).

**The stored check stays** as it is. A publish's pauses, `App.contract`, the audit entry and the hub's compat conformance read it (ADR-0022 §11–12). For the pair the check stored, `Compare` gives the same findings; only rule use can differ, after an apply. A `core` test pins that (§11).

### 3. The page's queries

The page reads seven resources and joins them in the browser. Each is small, and five of them other pages already read.

| Query                         | Key                                            | Refreshed by                                 |
| ----------------------------- | ---------------------------------------------- | -------------------------------------------- |
| `GET /apps`                   | `["apps"]` (exists)                            | `apps`                                       |
| `GET /apps/{app}/manifests`   | `["apps", app, "manifests"]`                   | `apps`                                       |
| `GET /apps/{app}/manifests/V` | `["apps", app, "manifests", V]` (exists)       | `apps`; it never changes                     |
| `GET /apps/{app}/compare`     | `["apps", app, "compare", from, to, revision]` | `apps`; a new `revision` is a new key        |
| `GET /rules`                  | `["rules"]` (exists)                           | `rules`                                      |
| `GET /rules/state`            | `["rules", "state"]`                           | `rules`: pauses, pins and applies publish it |
| `PUT`, `DELETE …/pins/{app}`  | writes                                         | the page invalidates `["rules"]` after each  |

- **The comparison's key carries the rule set's `revision`** from the `rules` query, so an apply fetches a new comparison through the key, not through a second topic. Under `apps` it also refetches after any publish, as the manifest documents do (ADR-0012 §8). Publishes are rare and only on-screen queries refetch.
- **`["rules", "state"]` is shared with BORG-412.** Whichever PR merges first adds `ruleStatesQuery` to `api/queries.ts` with this key, and the other uses it.
- **Before the documents arrive,** the change list (§6) can draw from the comparison alone. The diff (§7) waits for both documents.

### 4. Each app's contract status, the list and the nav badge

`pages/contracts/status.ts` gives each app one status, from `App.contract` alone:

| Status     | When                                                            | Rank |
| ---------- | --------------------------------------------------------------- | ---- |
| `paused`   | `contract.paused` isn't empty: its current version pauses rules | 0    |
| `breaking` | `contract.breaking` > 0 and nothing paused                      | 1    |
| `passing`  | `contract` is present and `breaking` is 0                       | 2    |
| `first`    | no `contract`: the app has had one current version              | 2    |

- **`breaking` without pauses** is a breaking change that no rule uses, or whose rules were pinned or resumed by hand. It needs a major version and harms nothing now (ADR-0020 §8). The artboard has no such app; the Designer gives it its mark and words.
- **The list** is "problems first, then most recently changed": rank, then the current version's `publishedAt`, newest first, then the app id.
- **The header's counts** are counts of these statuses. The Designer decides which statuses each number counts.
- **The nav badge** counts `paused` apps and is hidden at 0. That is the test `features/apps/health.ts` makes for the health state `contract`, so the badge, Overview's Needs attention and this list agree. `ShellPage.count` gains `"contracts"`; `shell/Nav.tsx` computes it from the `apps` query it already reads, and a test checks it against `appHealth` on the fixture hubs. The badge's colour is the Designer's (coral on the board).

### 5. Versions and the comparison shown

- **The version line** is the `manifests` list, oldest to newest by precedence. Each version shows its `publishedAt`. The Designer decides how many show before the rest fold, since an app can have many.
- **The comparison shown by default** is `from = contract.against`, `to` = the current version: the check the publish made, so the page opens on what paused the rules. An app with no `contract` shows its current schemas with no diff.
- **Choosing a version** sets `from` to it, with `to` still the current version. The current version can't be chosen.
- **A rollback** (an older stored version made current again) compares like any other pair: `contract.against` is then the newer version, and the effects read from it to the current one.

### 6. Changes: grouped, counted, filtered and folded

`pages/contracts/changes.ts` turns a comparison into groups, one per action and one per event:

```ts
type Part = "whole" | "input" | "output" | "payload";

interface ChangeGroup {
  kind: "action" | "event";
  name: string;
  breaking: number; // findings in the group
  safe: number;
  parts: { part: Part; findings: CompatFinding[] }[]; // in the report's order
}

function groupChanges(
  report: CompatReport,
  from: Manifest | undefined,
  to: Manifest,
): ChangeGroup[];
```

- **`at` names the group.** `/actions/<name>` is the action as a whole, `/actions/<name>/input` and `/output` its parts, and the same for `/events/<name>` and `/payload`. Action and event names can't hold `/` (`manifest.schema.json`), so splitting on it is safe.
- **Every action and event of either version gets a group,** so the page shows every schema, with zero counts where nothing changed. That is the issue's "actions and events with their schemas".
- **Order:** groups with a breaking finding, then groups with only safe ones, then unchanged groups; by kind (actions, then events) and name within each. With 40 changes the broken ones are first, with their counts.
- **Breaking only** keeps the groups with a breaking finding, and only the breaking findings in them.
- **Folding safe changes:** a group's safe findings can fold into one "N safe changes" line that opens on demand. Whether they start folded is the Designer's call.
- **Each finding** reads as the CLI's change line does: the part, the path joined with `.`, the reason and the effect, such as `input amount number → string breaking` ("koopla test", `CliTest.dc.html`), and lists the rules in its `rules` (§8).

### 7. The schema diff

The diff shows one part of one group: an action's input or output, or an event's payload. `pages/contracts/schemaDiff.ts` is pure, in three steps.

**1. Resolve.** `partSchema(manifest, kind, name, part)` returns the part's schema with every `$ref` replaced by what it points to. A finding in a shared schema is reported at every action and event that reaches it (ADR-0020 §3.2), so the diff has to show the shared schema where the action uses it, not a `$ref` line that never changes.

- A `$ref` is a JSON pointer into the manifest that starts with `#/schemas/` (README §5).
- **Loops:** a `$ref` already being replaced further up the same path stays as written. That is where ADR-0020 §3.5's walk stops too.
- **Budget:** each side inlines at most 2,000 schema objects. Past that, the remaining `$ref`s stay as written and the result says it was cut short, so the view can say so. Shared schemas can fan out far beyond a manifest's size (ADR-0020 §3.5).

**2. Diff.** `diffSchemas(before, after)` walks both resolved schemas together and returns rows for a side-by-side view:

```ts
interface Line {
  text: string; // one line of pretty-printed JSON
  depth: number;
  path: string[]; // the value path this line belongs to (below)
  change: "removed" | "added" | "changed" | null;
  effect?: "breaking" | "safe"; // set by annotate
}
interface Row {
  left: Line | null; // the from version
  right: Line | null; // the to version
}
```

- **Structural, not textual.** Objects line up by member name; keywords print in one fixed order (`$ref`, `type`, then the rest by name), and `properties` by name, so both sides line up. A member on one side only is removed or added, with everything under it. A scalar that differs is one changed row. Arrays of scalars (`required`, `enum`, a `type` list) print on one line and compare whole. Other arrays (`allOf`, `anyOf`, `prefixItems`) line up by index. A small object of scalars may print on one line, as the board's `"amount": { "type": "number" }`; it is then one row.
- **The value path** of a line follows ADR-0020 §2's `Path`: each `properties` member adds its name; `items`, an `allOf` branch and a replaced `$ref` add nothing; and everything inside a keyword `compat` compares whole (`anyOf`, `oneOf`, `not`, `if`, … ADR-0020 §3.3) belongs to the node that holds the keyword.
- The view may draw the rows aligned, with blank cells, or as two columns, as the board does. That is the Designer's call; the rows carry both.

**3. Annotate.** `annotate(rows, findings)` gives each changed line the effect of the findings at the same `at` that cover it:

| A changed line                           | Takes the effect of the findings                                                           |
| ---------------------------------------- | ------------------------------------------------------------------------------------------ |
| at path P                                | whose `path` is P                                                                          |
| the `required` line of the node at P     | `required_added`, `required_removed`, `field_added` and `field_removed` at P plus one name |
| at or below a `schema_changed` at path Q | that `schema_changed`                                                                      |
| of a removed or added action or event    | `action_removed`, `action_added`, `event_removed` or `event_added`                         |

- **Breaking wins** when a line has findings of both effects.
- **A changed line with no finding** has no effect and is drawn neutral. It is a change `compat` ignores, such as a `description` or `examples` (ADR-0020 §3.3), and it is shown so the diff is honest.
- **A finding with no line,** beyond the budget for example, still shows in the change list (§6). The list is the record; the diff is where a person reads it.
- **Unchanged runs fold** beyond a few rows of context, so a 40-change diff of a long schema stays short. The Designer sets the context.

Only the selected part is resolved and diffed, in a `useMemo` keyed by the two digests and the part.

### 8. Rules: use, state, links and pins

**Use.** `pages/contracts/ruleUse.ts` joins the active rules with the app. A rule uses an action when its `call` is `app.action`, and an event when its `on` is `app.event`. A rule that names the app at both ends shows under both. This is what README §6 calls using the event or the action; which fields a rule uses comes from each finding's `rules[].fields`. `features/apps/rules.ts`'s address split is exported for it.

**State.** Each rule's line on this page comes from its `RuleState`, read relative to the app X on the page:

| The rule's state                        | It reads (the Designer words it)          |
| --------------------------------------- | ----------------------------------------- |
| a contract pause at X                   | paused automatically, by X's version      |
| a pin at X to V                         | pinned to V, and running or paused        |
| a manual pause                          | paused by hand                            |
| a contract pause at another app Y       | paused by Y's contract                    |
| running, in the comparison's `affected` | running, though it uses a breaking change |
| running otherwise                       | compatible                                |

**The rules section** lists every active rule that uses X: those paused at X first, then those pinned at X, then the rest of the comparison's `affected`, then the others; by id within each. The board's title, "Rules affected (n)" or "Rules using this contract (n)", follows whether any rule is in the first three.

**Links.** Each rule, in the rules section and on each finding, links to the rule on the Rules page, `/rules/$id` (§9).

**Pins.** "Pin rules to v{good}" appears when at least one rule has a contract pause at X:

- It sends `PUT /api/v1/rules/{rule}/pins/{X}` with `{ "version": good }` for each rule paused at X, where `good` is that pause's own (ADR-0022 §3). That is the version each rule last worked with, whichever version the page is comparing. Pauses with different `good` versions get one button each; usually there is one.
- One request per rule, as ADR-0022 §5 decided. Each can fail alone: a 422 `rule_incompatible` with its problems shows on that rule's line, with its link. The others stay pinned.
- **Undo** deletes the pins that click made, kept in the page's state. After a reload each pinned rule's line offers its own unpin (`DELETE`). Unpinning can pause the rule again (ADR-0022 §5), and the page shows that.
- After each write the page invalidates `["rules"]`; the stream's `rules` message does the same for every other tab.

### 9. The URL and the links to it

- **`/contracts/$app`** shows one app. Its search, checked by `pages/contracts/search.ts` as `pages/apps/search.ts` does, is `from` (a stored version), `action` or `event` (the group shown) and `only=breaking`. A value that isn't valid falls back to its default (§5, and the first group of §6's order).
- **`/contracts`** shows the first app in the list's order, or the empty state when there are no apps.
- **Links in:** Overview's Needs attention "Review →" and the app panel's contract box go to `/contracts/$app`, and the panel's "Contract details →" (`Dashboard.dc.html`), hidden until now, is built as the same link. `features/apps/health.ts` drops "in the Audit log" from its wording, ADR-0022 §10's interim target ends, and `design/README.md`'s known issue about it is closed. "Run contract test" stays hidden: it tests a working tree's manifest, which `koopla test` (BORG-409) has and the dashboard doesn't.
- **`/rules/$id`** is BORG-412's rule route. Whichever PR merges first adds it to `routes.tsx`, rendering `RulesPage` as `/apps/$id` renders `AppsPage`, so typed links compile; the other rebases onto it.
- **"Open manifest →"** shows the `to` version's canonical document, from the query the diff already holds. The Designer decides where it opens.

### 10. What stays out

"Hidden" means not built, as in ADR-0012 §10: no flags and no code that can't run yet.

| Left out                                  | Why, and who builds it                                                                                                                                            |
| ----------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| "Contract policy"                         | Its target, Settings › Notifications, isn't built, and auto-pause is always on in v0.1 (ADR-0022 §2)                                                              |
| "Notify app owner"                        | The hub knows no owners. Email and per-person notifications are BORG-427                                                                                          |
| "by the Budget app on deploy"             | The hub doesn't store who published a version; only the `contract.published` entry does. The published time links to `/audit?app=X&kind=contract`, which says who |
| "checked on every deploy" as a live claim | Every publish is checked, so the words are true. They stay as copy, not data                                                                                      |

### 11. Tests

Tests come first, as in ADR-0005 §9.

| Where               | Tests                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| ------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `core`              | On SQLite in `t.TempDir()`. `Compare` refuses an app token; fails for an unknown app and an unknown version; compares any two stored versions in both orders; `from` equal to `to` is empty; with no rule set, `revision` is 0 and no finding has rules. After a publish, comparing `against` with current gives the stored check's findings and, with the same rules, the same report. After an apply that adds a rule using a changed field, the stored check is unchanged and `Compare` lists the new rule                                                                                                                                             |
| `transport/httpapi` | Golden `GET /apps/{app}/compare`, checked with `validate.HubAPI`. 400 `query_invalid` for a missing, repeated or invalid `from` or `to`. Both 404s                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `dashboard`, units  | `status.ts`: each row of §4 and the ranking. `changes.ts`: grouping by `at`, every action and event present, the order, the counts, breaking only. `schemaDiff.ts`: `$ref` and `#/schemas/X/$defs/Y` inlining, a loop left as written, the budget; each kind of row; arrays whole and by index; the value path through `items`, `allOf` and `anyOf`; each row of §7's annotation table, breaking winning, and a neutral `description` change. `ruleUse.ts`: each row of §8's state table and the section's order. Pins: one 422 among three. `search.ts`. The nav badge agrees with `appHealth`                                                           |
| `dashboard`, pages  | The page at `/contracts` and `/contracts/$app` with `test/hub-api.ts` fakes: loading, empty, error, a first version, the board's Budget, breaking only, pin and undo, and a live `rules` message. axe in both themes                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `dashboard`, e2e    | **On the real hub,** not on fixture bodies: the script publishes manifests and applies rules through the API with the operator token, so every report on screen is `compat`'s own. It seeds the board's ten apps, Budget's 2.9.0 → 3.0.0 → 3.0.2 → 3.1.0 with the board's `add_row` and `sync_row` changes and its two rules, which the last publish pauses, and **the 40-change case**: an app whose two versions differ by 40 findings across at least eight actions and events, at least ten of them breaking, some used by rules. Screenshots beside `contracts.png`, in both themes, as the Designer's spec lists them, and its keyboard walkthrough |

Unit fakes may hold hand-written reports; `test/fixtures.test.ts` checks them against `hub-api.schema.json`, as for every fixture body.

### 12. Delivery

One PR, which this ADR opens, with the build on the same branch. Its commits, in order:

1. this ADR
2. **the Designer's spec,** `design/specs/dashboard-contracts.md`, against `Contracts.dc.html`: layout, copy, every state (empty, loading, error, a first version, long and odd data), the `breaking` status without pauses (§4), the 40-change case (§6, §7), the pin's partial failure (§8), keyboard use and WCAG 2.1 AA
3. **spec:** `ContractComparison` and `ContractComparisonQuery`
4. **hub:** `domain.ContractComparison`, `Registry.Compare`, the route and its golden file
5. **dashboard:** the queries, the nav badge, `pages/contracts/`, the routes and the Review links
6. **e2e:** the seeded hub and the screenshots
7. **docs:** `hub/AGENTS.md` (the route's `curl` line), `dashboard/AGENTS.md` (the page, the artboard row, the new spec), `design/README.md` (the closed known issue and the spec), and pointers here from ADR-0020 §8 and ADR-0022 §10

The Designer reviews the dashboard against the spec and the artboard before QA.

## Options considered

**Where the diff between two versions comes from**

- **The stored check only.** No new route, but it compares one pair, and its rule use is frozen at publish time. The board's version line needs any pair, and the rules section needs today's rules. Rejected.
- **Store a check for every pair at publish.** Quadratic in versions, and stale after an apply like the stored check. Rejected for comparing on request: `Compare` is pure and bounded.
- **Compare in the browser,** with a TypeScript `compat`. ADR-0010 and ADR-0020 §1 rejected a second checker: two would disagree, and the browser lacks the compiled maps. Rejected.
- **`GET /apps/{app}/check?against=V`.** One route fewer, but the same path would answer from storage without `against` and compute with it, with different rule use. Rejected for a route of its own.
- **`to` defaulting to the current version.** Shorter URLs, but the answer would change with each publish under the same key. Rejected: both versions are explicit.

**Where the page's model is built**

- **One composite read, `GET /api/v1/contracts/{app}`,** with versions, documents, the comparison, rule use and rule state. One request, but it repeats five resources the dashboard already caches and keeps fresh by topic, and it would have to refetch on both `apps` and `rules`. Rejected, as ADR-0012 rejected traffic on `/apps`.
- **Rule use per action from the hub.** It is a filter over `GET /rules`, which the dashboard already holds and splits (`features/apps/rules.ts`). Rejected.

**The diff**

- **A line diff (LCS) of pretty-printed text.** Simple, but its lines carry no value path, so findings can't be placed on them, and reordered members read as changes. Rejected for a structural diff.
- **Schemas as written, with shared schemas diffed separately.** Bounded by the manifest's size, but a change in a shared schema would show nowhere near the action it breaks, and one shared schema sits at a different path for each user. Rejected for resolving with a budget.
- **The hub sends the annotated rows.** One place for the matching rules, but it puts layout in the API, its golden files and its schema. Rejected: the hub says what changed (`at`, `path`, `code`, `effect`), the browser draws it.

**Other**

- **A batch pin endpoint.** One transaction for "Pin rules to v3.0.2". ADR-0022 §5 chose one request per rule, each of which can fail alone with its own problems, and the page shows each. Deferred until a page pins many rules at once.
- **Storing who published each version,** for "by the Budget app on deploy". A migration for words no other screen needs, while the audit log already says who. Deferred.
- **A `contracts` topic.** Nothing changes that `apps` and `rules` don't already announce. Rejected.

## Consequences

- **The hub gains one read route,** with no new storage. Any two versions can be compared, with today's rules, on the operator's request.
- **The page joins seven queries,** all kept fresh by the `apps` and `rules` topics. Nothing polls.
- **The diff places each finding on the lines it changed,** through ADR-0020's paths, and shows changes the checker ignores without marking them.
- **Overview's and Apps' contract links move here** from the Audit log, and the nav gets the Contracts badge.
- **Accepted risks:**
  - `Compare` runs on request, so a page left open across many publishes recomputes one comparison per publish. Each is bounded at 50,000 nodes.
  - A part whose resolved schema passes 2,000 objects shows its deeper `$ref`s as written. Its findings are still in the change list.
  - "Changed" is the current version's `publishedAt`. After a rollback to a stored version it is when that version was first published.
  - The rules section reads the active set; a rule that a comparison of older versions affected but that no longer exists isn't shown.

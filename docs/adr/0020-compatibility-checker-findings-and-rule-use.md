# ADR-0020: The compatibility checker: findings, what rules use and the compat fixtures

- **Status:** Accepted
- **Date:** 2026-12-07
- **Issue:** BORG-407

## Context

BORG-407 builds the check that runs when an app publishes a new manifest. It compares the new version with the previous one, says whether each change is safe or breaking, and checks only what rules actually use, so a breaking change that no rule uses is reported but harmless. The hub (BORG-408, which pauses affected rules), `koopla pair` and `koopla test` (BORG-409) all use it. It is done when every case in `spec/fixtures/compat` gets the expected verdict, and each finding names the field, the rule that uses it and a one-line reason.

**What is already fixed elsewhere:**

- **[README §6](../../spec/README.md#6-versioning-and-compatibility)**: a change is breaking when a call or an event that worked with the previous version can fail with the new one, and a breaking change bumps the major version. Its table has seven rows.
- **[ADR-0004 §2](0004-conformance-fixtures-checker-and-runner.md#2-compatibility-pairs)**: `compat/breaking/` and `compat/safe/` hold whole manifest pairs, labelled by their folder. "Findings (which field, which rule uses it, and why) are designed by the compatibility checker, BORG-407. That issue adds them to this format and to the runner." The Go runner already has a `Compare` subject that returns a verdict, and no package implements it.
- **[ADR-0010 §4–5](0010-events-and-rules.md#5-the-apply-time-check)**: maps are JSONata, compiled by `spec/mapping`, the only package that imports gnata. `ReferencedPaths` lists the payload paths an expression reads, and says when that list is incomplete. §11: "BORG-407 compares only the paths that `ReferencedPaths` lists for each rule."
- **[ADR-0010](0010-events-and-rules.md) and [ADR-0016 §4](0016-koopla-pair-finding-the-hub-contract-check-and-the-token.md#4-the-exchange-and-the-contract-check)** rejected a second checker in TypeScript. `koopla pair` reports the rules a new manifest breaks through the hub's pairing response, and BORG-408 moves that check into the shared publish step.
- **[ADR-0007](0007-hub-authentication-pairing-tokens-and-scopes.md)** reserves `kpl_ci_` tokens with the `contracts:check` scope for `koopla test`.

**The artboards** show what a finding has to carry. "koopla test" (`design/source/CliTest.dc.html`) prints one line per change, such as `add_row output.amount  number → string  breaking`, then "Rules this would break" with the map entry each rule would lose. "Contracts" (`design/source/Contracts.dc.html`) groups changes by action or event, counts the breaking ones and lists "Rules affected".

This ADR decides where the checker lives and its API, the finding and verdict types, how "what rules use" is computed, how §6 classifies a change, and the fixture format.

## Decision

### 1. One Go package, `spec/compat`

```text
spec/
├── compat/        the checker: Compare, Report, Finding. New
├── mapping/       + Mapping.Reads(): what each map entry reads
├── validate/      + CheckedManifest.Document(): the manifest as checked
└── conformance/   compat cases compare findings (§6)
```

- **It lives in `spec/`,** Apache-2.0, beside `validate` and `mapping`. The hub imports it, the spec's own conformance tests run it against the fixtures, and another hub could import it too. In `hub/internal` it would be AGPL and out of the spec's tests.
- **Imports point inward:** `compat` → `validate`, `mapping` and `internal/jsonpointer`. Nothing in `spec/` imports `compat` except `conformance`. It doesn't import gnata, so depguard needs no change.
- **Go only.** `koopla pair` and `koopla test` reach it through the hub, which holds the rules and the live manifest. `koopla pair` already goes through `POST /api/v1/pairings` (ADR-0016 §4), and `koopla test` sends the working tree's manifest to a hub endpoint with a `contracts:check` token. BORG-409's ADR names that endpoint.
- **It is pure.** No I/O, no clock, no context. The same inputs give the same report, in the same order.

### 2. The API

```go
package compat

// Compare compares after with before, two versions of one app's manifest,
// and finds which of rules use each change (README §6). Rules that name the
// app at neither end are ignored. It fails with an error wrapping
// ErrDifferentApps when the manifests belong to different apps.
func Compare(before, after *validate.CheckedManifest, rules []Rule) (Report, error)

// ErrDifferentApps means before and after have different app ids.
var ErrDifferentApps = errors.New("compat: the manifests belong to different apps")

// Rule is what Compare reads of a rule.
type Rule struct {
	ID   string
	On   Ref              // the event: {App: "shop", Name: "order.paid"}
	Call Ref              // the action: {App: "invoicer", Name: "create_invoice"}
	Map  *mapping.Mapping // nil is an empty map
}

// Ref names an app's event or action.
type Ref struct{ App, Name string }

// Report is every change from before to after.
type Report struct {
	// Findings are sorted by At, then Path (name by name, a path before
	// the longer paths it starts), then Code. At most one has a given At,
	// Path and Code.
	Findings []Finding
}

// Breaking reports whether any finding is breaking, so the new version
// needs a new major version (README §6), whether or not a rule uses it.
func (r Report) Breaking() bool

// Affected returns the ids of the rules that use at least one breaking
// finding, sorted. These are the rules a hub pauses (BORG-408) and the
// ones that make koopla test fail (BORG-409).
func (r Report) Affected() []string

// Finding is one change, at one field of one action's input or output or
// one event's payload, or one action or event as a whole.
type Finding struct {
	Code   Code
	Effect Effect
	// At points into the manifest: "/actions/<name>" or "/events/<name>"
	// for an added or removed action or event, otherwise
	// "/actions/<name>/input", "/actions/<name>/output" or
	// "/events/<name>/payload".
	At string
	// Path is the field, as member names from the root of the value At
	// describes. Steps into arrays are implicit, as in a map (README §9):
	// lines.qty is qty in each item of lines. Empty for the value's root
	// and for a whole action or event.
	Path []string
	// Reason says what changed in one line, for people, written to follow
	// the field's name: "number → string", "removed", "now required".
	Reason string
	// Rules are the rules that use the field, sorted by id. Empty when no
	// rule uses it: the change is reported and harms nothing.
	Rules []Use
}

// Used reports whether a rule uses the finding.
func (f Finding) Used() bool

// Use is one rule's use of a finding.
type Use struct {
	Rule string
	// Fields are the rule's map entries that read or set the changed
	// field, sorted. Empty when the rule uses it as a whole: the action or
	// event itself, the input's root, or a newly required input field it
	// doesn't map.
	Fields []string
}

// Codes returns every Code, in the order of §3. The runner checks fixtures
// against it.
func Codes() []Code

type Effect string

const (
	Safe     Effect = "safe"     // every call and event that worked still works
	Breaking Effect = "breaking" // a call or event that worked can fail
)
```

- **The verdicts are three, at three levels.** A finding is breaking or safe, and used or unused. A change is breaking when any finding is (`Breaking`). A rule is affected when it uses a breaking finding (`Affected`). The folder of a compat fixture is the change's verdict.
- **`Compare` takes `*validate.CheckedManifest`,** so both sides are valid by type. It reads their documents through the new `Document() []byte`, which returns the bytes `validate.Manifest` checked, and resolves `$ref`s in its own decoded copy.
- **`Compare` takes compiled maps,** because the hub holds them already (`domain.Rule.Map`). `mapping.Mapping` gains:

```go
// Reads returns what each map entry's expression reads of the payload,
// sorted by field: the paths ReferencedPaths lists, sorted and unique, and
// whether that list is complete. Computed once, at Compile.
func (m *Mapping) Reads() []Read

type Read struct {
	Field    string
	Paths    [][]string
	Complete bool
}
```

`Mapping.Check`'s step 4 uses `Reads` too, so the two never disagree on what a map reads.

- **Types carry no JSON tags,** as with `validate.Problem`. §6 gives the JSON form for fixtures and for the hub's API.

### 3. What is compared

Only `actions`, `events` and the schemas they reach are compared. `koopla`, `app`, `version`, `transport`, descriptions, `idempotent` and `timeoutMs` are not. A version that changes only those has no findings.

1. **Actions and events.** One in `before` but not in `after` is `action_removed` or `event_removed`. One in `after` only is `action_added` or `event_added`. Each one in both has its `input` and `output`, or its `payload`, compared from the root.
2. **Schemas are compared where they are used.** `Compare` walks each input, output and payload, following `$ref` into `schemas`. A change in a shared schema is a finding at every action and event that reaches it, as at `create_invoice/output`, `void_invoice/output` and `invoice.paid/payload` for a change in `Invoice`. Rules use values, not schema names.
3. **Each node is flattened** before it is compared: the node, what its `$ref` points to, and its `allOf` branches, recursively. `true` is `{}`, and `false` accepts nothing. Across the parts:
   - **types** are the intersection of each part's `type`, with `integer` inside `number`. A part with no `type` but a `const` or `enum` takes the types of its values. No type anywhere means any type.
   - **values** are the intersection of each part's `const` and `enum`, or any value.
   - **properties** are merged by name. A name declared in two parts is both declarations, flattened together.
   - **required** is the union.
   - **items** (a schema-valued `items`) are flattened the same way, and compared at the same path.
   - **bounds** take the tightest value per kind: one lower bound from `minimum` and `exclusiveMinimum`, one upper bound from `maximum` and `exclusiveMaximum`, then `minLength`, `maxLength`, `minItems`, `maxItems`, `minProperties`, `maxProperties`, `uniqueItems`, and `additionalProperties` when it is `false`. A bound gets wider when it lets more values through.
   - **`pattern` and `multipleOf`** are compared for equality only. Either one changing is neither wider nor narrower.
   - **Other validation keywords** are compared whole, as canonical JSON: `anyOf`, `oneOf`, `not`, `if`, `then`, `else`, `dependentRequired`, `dependentSchemas`, `prefixItems`, `contains`, `minContains`, `maxContains`, `patternProperties`, a schema-valued `additionalProperties`, `propertyNames`, `unevaluatedProperties` and `unevaluatedItems`. The checker doesn't look inside them, but it does resolve the `$ref`s in them, up to 8 deep, so a change in a schema they reference is a `schema_changed` too. `additionalProperties: true` allows what leaving it out allows, so it is neither a bound nor compared whole.
   - **Annotations are ignored:** `title`, `description`, `examples`, `default`, `deprecated`, `readOnly`, `writeOnly`, `$comment`, `format` (an annotation, README §5), `contentEncoding`, `contentMediaType` and `contentSchema`. `$defs` is reached only through `$ref`.
4. **The codes,** one finding per node and code:

   | Code                 | The change                                                                           | Path         |
   | -------------------- | ------------------------------------------------------------------------------------ | ------------ |
   | `action_removed`     | the action is gone                                                                   | empty        |
   | `action_added`       | a new action                                                                         | empty        |
   | `event_removed`      | the event is gone                                                                    | empty        |
   | `event_added`        | a new event                                                                          | empty        |
   | `field_removed`      | a property is no longer declared. Renaming is removing one and adding another        | the property |
   | `field_added`        | a new property, required or not                                                      | the property |
   | `required_added`     | a property declared on both sides is now required, or an undeclared name is          | the property |
   | `required_removed`   | a property declared on both sides is no longer required, or an undeclared name isn't | the property |
   | `type_changed`       | the types differ                                                                     | the node     |
   | `values_changed`     | the `const` or `enum` values differ                                                  | the node     |
   | `constraint_changed` | a bound, `pattern` or `multipleOf` differs. One finding lists all of them            | the node     |
   | `schema_changed`     | a keyword compared whole differs, or the walk is deeper than 8 and the rest differs  | the node     |

   A field that is added and required is one `field_added`, and a field that is removed is one `field_removed`, without a `required_` finding beside it. Findings of an array and of its items share a path, so when both have the same code they merge into one finding: the reasons join with `; ` and the effect is breaking if either is.

5. **The walk is bounded three ways,** so its cost follows the manifest's size, not the number of paths through it:
   - **A loop stops where it closes.** When a pair of nodes (before, after), as written, is already being compared further up the same path, the walk goes back through a recursive `$ref`. It stops there: the findings below are the ones reported where the loop starts. So one change to a recursive `Category`, whose `parent` and `children` are categories, is one finding, at the shortest path. The walk records each loop (from the longer path to the shorter one) for §5. Nodes on other paths, such as `billing` and `shipping` that both use `Address`, are compared at each path.
   - **Recursion stops at a depth of 8,** as in `Lookup` and `Samples`. Each property and each `items` is one level. Below that, the two subtrees are compared as canonical JSON with `$ref`s unresolved, and a difference is one `schema_changed`.
   - **Each input, output and payload reads at most 10,000 nodes, and one `Compare` at most 50,000 in all.** The shared schemas of a valid manifest under 1 KB can still fan out to millions of paths without any recursion. A walk past its own budget, or one that starts or runs on after the total is spent, drops what it found and reports one breaking `schema_changed` at its root, "too large to compare node by node", by §4's caution. A node that is unchanged, as written and in every schema its `$ref`s reach, is never walked and uses no budget. So sixty outputs that share a changed schema of hundreds of nodes each read only the part that changed.

   Inside a keyword compared whole, each `$ref` is replaced by what it names, unless that `$ref` is already being replaced further up. Every object and array this reads counts against the same budget.

### 4. Breaking or safe

An input is what an app accepts: accepting less breaks the calls that rules make. An output or a payload is what an app gives: giving more breaks whoever reads it. So the same change has opposite effects at the two ends.

| Code                                                   | In an input                           | In an output or payload                |
| ------------------------------------------------------ | ------------------------------------- | -------------------------------------- |
| `action_removed`, `event_removed`                      | breaking                              | breaking                               |
| `action_added`, `event_added`                          | safe                                  | safe                                   |
| `field_removed`                                        | breaking                              | breaking                               |
| `field_added`                                          | safe when optional, breaking required | safe                                   |
| `required_added`                                       | breaking                              | safe                                   |
| `required_removed`                                     | safe                                  | breaking                               |
| `type_changed`, `values_changed`, `constraint_changed` | safe when wider, otherwise breaking   | safe when narrower, otherwise breaking |
| `schema_changed`                                       | breaking                              | breaking                               |

- **Wider and narrower** compare the sets of values allowed. For types, values and each bound, after ⊇ before is wider and after ⊆ before is narrower. A `constraint_changed` is wider only when every bound in it is wider or equal, and narrower likewise. `string → integer`, a mixed change of bounds, a new `pattern` or a changed `multipleOf` is neither, so it is breaking at both ends.
- **When the checker can't tell, the change is breaking.** A rule paused for nothing is a visible nuisance that a person clears. A rule left running on a broken contract fails silently, and that is what Koopla exists to prevent.
- **The issue's "narrower types are breaking, wider types are safe"** holds for inputs. For outputs and payloads it is the other way round, by §6's own definition: a payload field that may now be `null` breaks a rule that maps it into a required string.

README §6's table grows from seven rows to fifteen, so each row of this table, in each direction, has a name and a fixture. Each `description` still starts with its row.

### 5. What rules use

A rule uses the app being compared when its `on` or its `call` names it, and it may name it at both ends. For each finding, `Compare` decides which rules use it, and through which map entries:

| The finding is at             | A rule uses it when                                                                                                                                                                                            | `Fields`                                               |
| ----------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------ |
| `/events/<e>`                 | its `on` is the app's `<e>`                                                                                                                                                                                    | empty                                                  |
| `/actions/<a>`                | its `call` is the app's `<a>`                                                                                                                                                                                  | empty                                                  |
| `/events/<e>/payload`, path P | its `on` is the app's `<e>`, and an entry of its map reads a path Q where P starts with Q or Q starts with P, or the entry's reads are incomplete                                                              | the entries that read it                               |
| `/actions/<a>/input`, path P  | its `call` is the app's `<a>`, and P is empty, or P's first name is an entry of its map, or the finding makes a top-level field required (`required_added`, or a breaking `field_added`, with a one-name path) | P's first name when the map has that entry, else empty |
| `/actions/<a>/output`         | never: in spec 0.1 no rule reads an action's output                                                                                                                                                            |                                                        |

- **"Starts with" covers both directions.** A rule that reads `customer.email` uses a change to `customer` (its type, or it becoming optional) and to `customer.email`. A rule that reads `customer` as a whole uses a change to `customer.email`. `ReferencedPaths` ends a path where an expression reads the whole value, so `a.*.c` reads `a`, and everything below `a` is used. An empty path is the whole payload.
- **Paths go through loops.** A finding in a recursive schema is at its shortest path (§3.5), so a path a rule reads is also taken through each loop it passes: where a loop from `children` to the root starts the path, the rest continues from the root. `children.children.name` is also `children.name` and `name`, so a rule that reads it uses a change at `name`, and a change to `children` itself. An input entry is matched the same way: a rule that sets `children` uses a change anywhere in the schema `children` holds.
- **An incomplete read uses the whole payload.** `$keys($)`, `$string($)` or `**` may read anything, so every payload finding is used by that entry.
- **A rule with an empty map** uses only its event and its action as wholes, and new required input fields.
- **A newly required input field is used by every rule that calls the action,** whether or not its map sets it. One that doesn't set it fails every call. One that does may get nothing from its expression on some events, which §9 calls `value_missing`. Telling those apart needs the samples of §9, and §4's rule applies: it is breaking. A nested field that becomes required is used through its parent's map entry, by the first row's "P's first name".
- **Safe findings list their rules too,** so the Contracts page can say which rules a safe change touches. Only breaking ones make a rule affected.

README §6 gains "Which rules a change affects", which states this table in prose, so another hub computes the same.

### 6. The fixtures

A compat case gains `rules` and `findings`. Every member is required:

```json
{
  "description": "Remove a field (§6): create_invoice's input loses currency, which invoice-on-order maps.",
  "rules": [
    {
      "rule": "invoice-on-order",
      "on": "shop.order.paid",
      "call": "invoicer.create_invoice",
      "map": {
        "billTo": "$.customer.email",
        "amount": "$.total",
        "currency": "$.currency"
      }
    }
  ],
  "findings": [
    {
      "code": "field_removed",
      "effect": "breaking",
      "at": "/actions/create_invoice/input",
      "path": ["currency"],
      "rules": [{ "rule": "invoice-on-order", "fields": ["currency"] }]
    }
  ],
  "before": "<a whole manifest at 1.2.0>",
  "after": "<the same manifest at 2.0.0>"
}
```

- **`rules`** are valid rule documents that name `before.app` at `on`, `call` or both. The other app needs no manifest: what a rule uses of this app doesn't depend on it.
- **`findings`** are the exact report, in its order (§2). `reason` is left out, because its words are for people. The runner checks that each reason is one non-empty line instead.
- **The folder is the change's verdict:** `breaking/` when any finding is breaking, `safe/` when none is.
- **Every case uses the same four rules,** so the files read alike and each shows used and unused findings side by side. `invoice-on-order` calls `create_invoice`, `void-on-refund` calls `void_invoice`, `receipt-on-paid` reads `id` and `amount` of `invoice.paid`, and `void-on-paid` names `invoicer` at both ends. One case adds `ledger-on-paid`, whose `$string($)` reads the whole payload.
- **The 21 cases** cover every row of §6, every code, both ends of each wider and narrower row, a used and an unused breaking change, a used safe change, a change in a shared schema, and a new required input field.

| Case                                    | The change                                         | Used by                                |
| --------------------------------------- | -------------------------------------------------- | -------------------------------------- |
| `breaking/add-required-input-field`     | `create_invoice` gains a required `dueDate`        | `invoice-on-order`, as a whole         |
| `breaking/change-input-field-type`      | `void_invoice`'s `id`: string → integer            | `void-on-paid`, `void-on-refund`       |
| `breaking/change-schema-another-way`    | `void_invoice`'s `id` gains a `not`                | `void-on-paid`, `void-on-refund`       |
| `breaking/change-type-in-shared-schema` | `Invoice.amount`: number → string, in three places | `receipt-on-paid`, on the payload only |
| `breaking/make-input-field-required`    | `create_invoice`'s `dueDate` becomes required      | `invoice-on-order`, as a whole         |
| `breaking/make-payload-field-optional`  | `Invoice` no longer requires `id`                  | `receipt-on-paid`, `void-on-paid`      |
| `breaking/narrow-input-field`           | `create_invoice`'s `amount`: number → integer      | `invoice-on-order`                     |
| `breaking/remove-action`                | `void_invoice` is removed                          | `void-on-paid`, `void-on-refund`       |
| `breaking/remove-event`                 | `invoice.paid` is removed                          | `receipt-on-paid`, `void-on-paid`      |
| `breaking/remove-field-a-rule-may-read` | `Invoice.currency` is removed                      | `ledger-on-paid`, through `$string($)` |
| `breaking/remove-input-field`           | `create_invoice`'s `currency` is removed           | `invoice-on-order`                     |
| `breaking/remove-output-field`          | `Invoice.currency` is removed                      | nothing: breaking and harmless         |
| `breaking/widen-payload-field`          | `Invoice.amount` may be `null`                     | `receipt-on-paid`                      |
| `safe/add-action`                       | `send_reminder` is added                           | nothing                                |
| `safe/add-event`                        | `invoice.voided` is added                          | nothing                                |
| `safe/add-optional-input-field`         | `create_invoice` gains an optional `dueDate`       | nothing                                |
| `safe/add-output-field`                 | `Invoice` gains `paidAt`                           | nothing                                |
| `safe/make-input-field-optional`        | `create_invoice` no longer requires `currency`     | `invoice-on-order`, and stays safe     |
| `safe/make-payload-field-required`      | `Invoice` now requires `amount`                    | `receipt-on-paid`, and stays safe      |
| `safe/narrow-payload-field`             | `Invoice.status` can no longer be `draft`          | nothing                                |
| `safe/widen-input-field`                | `amount`'s `exclusiveMinimum: 0` → `minimum: 0`    | `invoice-on-order`                     |

**The JSON form** of a finding is the fixture's, with `reason`: `{ code, effect, at, path, reason, rules: [{ rule, fields }] }`, and a report is `{ breaking, affected, findings }`. The first endpoint that returns one, in BORG-408 or BORG-409, adds `CompatReport` and `CompatFinding` to `hub-api.schema.json` with exactly these names.

### 7. The runners

**Go.** `Subject.Compare` becomes:

```go
// Compare compares two versions of a manifest and checks the change
// against rules, each a rule document (README §6).
Compare func(before, after []byte, rules [][]byte) (compat.Report, error)
```

- `conformance.Verdict` goes: the folder is checked against `Report.Breaking()`.
- A compat case checks that the findings equal the fixture's, in order, without `reason`, and that each reason is one non-empty line.
- `Checker().Compare` checks both manifests with `validate.Manifest`, each rule with `validate.Rule`, compiles its map with `mapping.Compile`, and calls `compat.Compare`. It is the spec's own subject, and the hub's stand-in.

**Both languages** check each case's form when the subject has `Manifest`: the members, every rule valid and naming the app, every finding's code and effect known, its `at` naming an action, event or schema in `before` or `after`, its `rules` naming rules of the case and `fields` naming their map entries, everything sorted, the folder agreeing with the effects, and the version bump. TypeScript's `compare` goes, as no TypeScript code compares manifests (§1), and TypeScript checks the form only, as it does for `mappings/`.

**Who runs it** (ADR-0004 §5):

| Package | Compat subject                                                                                             |
| ------- | ---------------------------------------------------------------------------------------------------------- |
| spec    | `Checker().Compare`, which is `compat.Compare`                                                             |
| hub     | the hub's publish step: the report it stores, read back from `GET /api/v1/apps/{app}/check` (ADR-0022 §12) |
| SDK     | the form only, through `manifest`                                                                          |
| CLI     | the form only, through `manifest`. The CLI never compares: `koopla test` asks the hub                      |

### 8. What later issues do with it

- **BORG-408** calls `Compare` in the shared publish step, inside the transaction, with the previous manifest and the active rules, and pauses `Affected()`. It stores the report beside the version, for the Contracts page. `Access.Pair`'s rules report then comes from the same step (ADR-0016 §4). It switches the hub's subject and decides how a paused rule resumes: re-applying a rule runs §9's check against the current manifest, which is how a person clears a rule that §4's caution paused for nothing. [ADR-0022 §4](0022-auto-pause-paused-queue-and-pinning.md#4-how-a-pause-ends) decided otherwise: an unchanged apply stores nothing, so a person resumes a rule with `POST /api/v1/rules/{rule}/resume`, which runs §9's check.
- **BORG-409** adds `POST /api/v1/manifests/check`, which `koopla test` calls with a `kpl_ci_` token, as [ADR-0021](0021-koopla-test-the-check-endpoint-ci-tokens-and-output.md) decides. It exits 1 when `Affected()` isn't empty, and suggests the next major version when `Breaking()` is true. The artboard's "Rules this would break" line is a rule's `Use.Fields` with its map entries' expressions.
- **BORG-413** reads stored reports. Findings group by `At` into the artboard's tabs, and "breaking only" filters on `Effect`. [ADR-0023](0023-contracts-page-comparisons-diffs-and-rule-use.md) adds `GET /api/v1/apps/{app}/compare`, which compares any two stored versions with the rules as they are now, and draws the findings over a schema diff.

### 9. Build order and tests

One PR. The first two commits are this ADR, then README §6, `fixtures/README.md` and the 21 cases. CI fails after the second commit until the runners read the new members: that is the failing test the build starts from.

1. **Runners**, Go and TypeScript: the case form of §6 and §7, and `Subject.Compare`'s new signature.
2. **`validate.CheckedManifest.Document`** and **`mapping.Mapping.Reads`**, each with unit tests. `Mapping.Check` reads through `Reads`.
3. **`spec/compat`**, test first: table tests for each code at an input and at an output, wider, narrower and neither; `integer` inside `number`; the combined lower and upper bounds; `allOf` and `$ref` flattening, a property declared in two parts, `true` and `false` schemas; arrays and merged findings; a recursive schema, changed and unchanged; annotations and non-schema members ignored; each row of §5, including incomplete reads, a rule at both ends, an empty map and a rule of another app; `ErrDifferentApps`; and that two runs give equal reports.
4. **`Checker().Compare`**, then the hub's subject with its marker.
5. **Docs:** `spec/AGENTS.md` (the package, its imports), the root `AGENTS.md` (the spec's job names the compatibility checker), `hub/AGENTS.md` (the conformance paragraph), and the `cli/` and `hub/` conformance comments that name BORG-407 or BORG-409.

## Options considered

**Where it lives**

- **In `hub/internal/domain`.** It would be AGPL, out of the spec's conformance run, and no other hub could use it. Rejected.
- **A method on `validate.CheckedManifest`.** `validate` checks documents; comparing versions is a second job, and it would need `mapping`, which imports `validate`. Rejected.
- **A TypeScript twin, so `koopla test` can compare offline.** ADR-0010 rejected a second checker, and an offline compare has neither the rules nor the live manifest, which the artboard says it compares against. Rejected.

**The verdict**

- **Re-run §9's apply-time check on the new manifest, and call a rule broken when it fails.** It is precise about structure: a rule that wraps a changed field in `$string()` still passes. But its problems point into the rule, not at the field that changed, so it can't name the field or report an unused change. It also drops what constrains values (`enum`, bounds, `pattern`), so a narrowed `enum` would pass. Rejected as the verdict. It stays the apply-time gate, and BORG-408 can use it to resume a rule.
- **Compare only the paths rules use.** Unused breaking changes have to be reported, and §6's major version depends on every change. Rejected: compare everything, then mark use.
- **Any type change is breaking,** as §6's table says today. It would flag every widened input and every narrowed output, which are the safe ways to evolve. Rejected for §4's two ends.
- **Full JSON Schema containment,** deciding whether one schema accepts a subset of another. Undecidable in general and a large dependency. Rejected for a closed list of compared keywords and "breaking when unsure".

**The finding**

- **Findings at schema pointers,** such as `/schemas/Invoice/properties/amount`. One finding per shared-schema change is shorter, but rules use the values of actions and events, and the CLI and the Contracts page show actions and events. Rejected.
- **A marker in `path` for array items,** such as `lines/[]/qty`. Any string can be a property name, and rules read arrays implicitly. Rejected for merging (§3.4).
- **A per-rule report** (`rule → findings`) instead of findings that list rules. The artboards show both; one is the other inverted, and findings are what the Contracts page and the CLI's change lines show. Rejected: consumers invert `Rules`.
- **A `needs` field with the version bump.** `Breaking()` gives it, and whether a hub refuses a version that doesn't bump is BORG-408's policy. Rejected.

**The fixtures**

- **Rules in a separate file per folder.** Two files per case can drift, as ADR-0004 found. Rejected.
- **Expecting reasons word for word.** Words change with copy reviews, and other implementations word them their own way. Rejected, as with problems' messages.

## Consequences

- **README §6 changes in place** (spec 0.1 is a draft, ADR-0003 §2): fifteen rows, the two ends, what is compared, and "Which rules a change affects". `spec_test.go`'s row check needs no change.
- **ADR-0004 §2 and §5** point here: findings and rules are in the format, the hub's compat subject moves to BORG-408, and the CLI never compares.
- **`conformance.Verdict` is removed** and `Subject.Compare`'s signature changes. Only the spec and hub tests use them.
- **`validate` and `mapping` each gain one method,** and `Mapping.Check` reads through `Reads`.
- **Accepted risks:**
  - False positives, by design: a changed `anyOf`, a new `pattern`, or a newly required input field that every rule already maps flags the rules that use it. A person clears them by re-applying (BORG-408).
  - A changed input, output or payload whose changed part reaches more than 10,000 nodes gets one coarse `schema_changed` instead of its findings, and pauses every rule that uses its root. So does every changed one walked after a `Compare` has read 50,000 nodes in all. Real manifests are far below both. The budgets can grow if one isn't.
  - Outputs are unused until rules can read them. A caller outside rules isn't seen, which is why unused breaking changes still need a major version.
  - Reasons are English only, like problems' messages.

# ADR-0010: Events and rules: event intake, the rule model, JSONata maps and the apply-time check

- **Status:** Accepted
- **Date:** 2026-12-06
- **Issue:** BORG-396

## Context

BORG-396 connects an event from one app to an action in another. The hub:

- takes in events from apps and matches them to rules
- reads rules as documents with `rule`, `on`, `call`, `map` and `retry`, as in the docs quickstart
- maps fields with JSONata expressions
- checks every mapped field against both apps' schemas when a rule is applied, and refuses incompatible rules

It is done when:

- `shop.order.paid` → `invoicer.create_invoice` works end to end in a test with fixture apps
- a rule that maps a missing field is refused, and the refusal names the field
- every call the hub sends for a rule carries `meta.rule` and `meta.event`, as spec §7 requires. `call.schema.json` keeps them optional, so a test asserts they are there

Earlier ADRs left these parts to this one:

- **[ADR-0004 §3](0004-conformance-fixtures-checker-and-runner.md#3-kinds-in-spec-01)**: rules and event messages get schemas in `spec/` before any code reads them, at the latest in BORG-396's PR. They get `rules/` and `events/` fixtures, plus new codes for what JSON Schema can't express, "such as a mapping that names a field the event doesn't have".
- **[ADR-0005 §4](0005-hub-core-storage-and-registry-api.md#4-the-store-port)**: the store port grows with rules, so one use case can change apps, manifests and rules in one transaction.
- **[ADR-0007 §5](0007-hub-authentication-pairing-tokens-and-scopes.md#5-scopes)**: taking in an event checks `events:publish`.
- **[ADR-0008 §3](0008-dashboard-serving-live-updates-and-theming.md#3-live-updates-one-server-sent-events-stream)**: BORG-396 adds the `rules` topic. `activity` stays reserved for BORG-405.
- **[ADR-0009](0009-hub-calls-to-apps.md)**: rules are the first caller of `core.Calls`. A rule's call carries `meta.rule` and `meta.event`, and acts with the authority of whoever applied the rule. In v0.1 that is always the operator.

The designs this has to serve:

- **Quickstart** ("Write a rule" in `design/source/Docs.dc.html`, and `Main.dc.html`): `rules/invoice-on-order.yaml`, then `koopla rules apply rules/` prints `✓ invoice-on-order  4 fields match shop@2.4.1 → invoicer@1.2.0`.
- **"koopla rules apply"** (`CliRules.dc.html`, BORG-402): it reads the files in `rules/` and checks every mapping against the live contracts. It then prints a plan of added, changed, removed and unchanged rules, and applies the set so that rules "switch over between two events".
- **Rules** (`Rules.dc.html`, P2): "Defined in rules/invoice-on-order.yaml · deployed 2 h ago from main@4f2a91c", a mapping table with a type for each field, and "Expressions are JSONata. Every field is checked against both apps' schemas when the rule is deployed."
- **Events** (`Events.dc.html`, BORG-405): each event's id, app, rule count and status. Its detail is a timeline: "Received from Invoicer · schema ✓", "Matched 1 rule", then the call with its outcome and attempt.

This ADR does not decide:

- retries, backoff, the offline queue, dead letters or idempotency keys (BORG-397). §11 names the seam.
- the Events API, its `activity` messages or its indexes (BORG-405). §11 names the seam.
- the plan's wording, `koopla rules rollback` or the audit record of an apply (BORG-402, BORG-411)
- pausing rules or pinning them to a contract version (BORG-408)
- conditions on rules, such as a `when` expression. `rule.schema.json` can add one later

## Decision

### 1. Packages

```text
spec/
├── event.schema.json    new: the message an app sends to publish an event (§2)
├── rule.schema.json     new: a rule (§3)
├── validate/            + Event, Rule; CheckedManifest gains Lookup, Samples, CheckShape (§5)
├── mapping/             new, Go only: compiles, applies and checks a rule's map, with gnata (§4, §5)
└── fixtures/            + events/, rules/, mappings/ (§10)

hub/internal/
├── domain/              + EventID, EventMessage, EventRecord, Rule, RuleSetRecord, Delivery, their errors
├── core/                + Events (intake), Rules (read, plan, apply), Dispatcher (§2, §6, §7)
├── store/sqlite/        + migrations/0005_rules_events.sql (§8)
└── transport/httpapi/   + the routes in §9
```

```mermaid
flowchart LR
  app["app (SDK)"] -- "POST /apps/{app}/events" --> httpapi["transport/httpapi"]
  cli["koopla rules apply"] -- "POST /rules/plan, PUT /rules" --> httpapi
  httpapi --> events["core.Events"]
  httpapi --> rules["core.Rules"]
  events -- "Notify" --> dispatcher["core.Dispatcher"] --> calls["core.Calls (ADR-0009)"]
  events --> domain
  rules --> domain
  domain --> mapping["spec/mapping"] --> gnata["recolabs/gnata"]
  mapping --> validate["spec/validate"]
```

- **`spec/mapping` is the only package that imports gnata.** The implementation PR adds a depguard rule for it, like the rules that confine the JSON Schema validator and the SQLite driver. `domain` may import it, because the `domain` rule already allows `github.com/koopla-dev/koopla/spec`.
- **Why `spec/` and not the hub.** What an expression reads, what it gives and when a rule is refused are part of the contract. README §9 writes them down, and the `mappings/` fixtures test them. ADR-0004 §4 keeps rules like these next to the schemas, and ADR-0009 §8 did the same for call signatures.
- **Go only, for now.** In P1 only the hub reads maps, so `spec/mapping` has no TypeScript twin. The first TypeScript reader, such as the Rules page's "Test run" (P2), ports it with the `mappings/` fixtures as its test. [ADR-0026 §4](0026-rules-page-drafts-preview-and-read-model.md#4-the-preview-runs-on-the-hub) runs the Rules page's preview on the hub instead, so no port is planned.
- **`spec/validate` is still the only package that compiles JSON Schemas.** Its three new `CheckedManifest` methods are the parts of the check that read a manifest's schemas (§5). They are Go only for the same reason.

### 2. Publishing an event

An app publishes an event with one request:

```http
POST /api/v1/apps/shop/events HTTP/1.1
Authorization: Bearer kpl_live_3f9a…
Content-Type: application/json

{"event":"order.paid","payload":{"customer":{"email":"ana@example.com"},"total":129.9,"currency":"EUR"}}
```

```http
HTTP/1.1 202 Accepted
Content-Type: application/json

{"id":"evt_01M95W1M3YKGZ538QGFD6HHSN1","receivedAt":"2026-12-06T14:27:37.214Z"}
```

- **The message** follows `event.schema.json`. It has `event`, the name the manifest declares without the app id (`manifest.schema.json#/$defs/eventName`), and `payload`, any JSON value. Other members are errors. It carries no id or time, because the hub assigns both.
- **The app comes from the path,** as it does for the heartbeat (ADR-0005 §7).
- **Who may publish:** a token for `{app}` with `events:publish` (ADR-0007 §5), or the operator. The operator may publish any app's events, which tests and `koopla test` use.

`core.NewEvents(store, now, random, wake)` takes `wake`, which `cmd` sets to the dispatcher's `Notify`. **`core.Events.Publish(ctx, who, app, doc)`** runs these steps:

1. **Authorise.** `who` needs `events:publish` and must act for `app`. Otherwise `Publish` returns a `*ForbiddenError` and records nothing.
2. **Check the message** with `validate.Event`. A body that isn't JSON is `not_json`. A message that breaks the schema is an `*InvalidEventError` without an id. Neither is recorded, because each is a bug in the client, not a breach of the app's contract.
3. **Read**, in one `View`, the app, its current manifest record and the active rule set's revision (§6), and the active set itself when the cache (§6) doesn't hold that revision. A missing app is `app_not_found`.
4. **Check the event** outside any transaction, against the cached contract (ADR-0009 §3), with `Contract.CheckMessage`:
   - The current manifest must declare the event. Otherwise the problem is `event_not_found` at `/event`.
   - The payload must match the event's `payload` schema. Otherwise the problems point into `/payload`.
5. **Match,** if step 4 passed. From the compiled rule set (§6), take every rule whose `on` is `<app>.<event>`. `domain.Match` applies each rule's map to the payload (§4). The result is the call's input, or the map's `mapping_error` problems.
6. **Draw ids** before the transaction: the event's id, and one call id for each matched rule.
7. **Record**, in one `Update`:
   - the event, with the version it was checked against, the revision it was matched against, and its problems if step 4 failed
   - one delivery per matched rule (§7): `pending` with the call's input, or `done` with the map's problems
   - deleting up to 10 events past retention (§8)
   - marking the app as seen, as a heartbeat does. The `Update` reads the app again, as `Calls` does.
8. **After the commit,** wake the dispatcher (§7). Then return the receipt, or an `*InvalidEventError` with the id and problems when step 4 failed.

The rules:

- **An event that breaks the app's contract is still recorded,** with its problems and no deliveries. The Events page then shows "schema ✗", so the developer sees why nothing happened. The app gets `422 event_invalid` with the problems and the event's `id`.
- **Event ids** are `evt_` followed by a [ULID](https://github.com/ulid/spec): 26 Crockford base32 characters made from the receive time in milliseconds and 80 random bits, such as `evt_01M95W1M3YKGZ538QGFD6HHSN1`.
  - They sort by time, so BORG-405 can page the Events list by id alone.
  - `domain.NewEventID(t, random)` builds one in about 20 lines, with no library.
- **The payload is stored as the app sent it,** compacted. The Events page shows its members in the app's order.
- **An event counts towards presence,** as a publish, a heartbeat and an answered call do (ADR-0005 §2).
- **Publishing never waits for a call.** The `202` means the event and its deliveries are stored. If an action downstream takes 300 seconds, the publisher's request doesn't wait for it.

> [ADR-0035 §6](0035-team-hub-link-linked-apps-link-credential-and-dropped-links.md#6-no-loops-events-cross-once-upward): a publish may send `Idempotency-Key`. A repeat with the same key for the same app answers `202` with the first event's receipt and records nothing. On a daemon with a link, a shared app's event also gets an outbox row in the same `Update` ([ADR-0035 §5](0035-team-hub-link-linked-apps-link-credential-and-dropped-links.md#5-events-go-up-calls-come-down)).

### 3. Rules

A rule wires one event to one action. Rules live in git, one rule per YAML file, conventionally under `rules/`:

```yaml
# rules/invoice-on-order.yaml
rule: invoice-on-order
on: shop.order.paid
call: invoicer.create_invoice
map:
  billTo: $.customer.email
  amount: $.total
  currency: $.currency
retry:
  attempts: 5
```

| Field   | Required | Holds                                                                                                                                      |
| ------- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| `rule`  | yes      | The rule's id, unique on the hub. It follows the app id pattern: lowercase letters, digits and hyphens, starting with a letter, at most 63 |
| `on`    | yes      | The event, as `<app>.<event>`: `shop.order.paid` (spec §4)                                                                                 |
| `call`  | yes      | The action, as `<app>.<action>`: `invoicer.create_invoice` (spec §3)                                                                       |
| `map`   | no       | For each input field to set, the field's name and a JSONata expression (§4). Leaving it out means `{}`                                     |
| `retry` | no       | `attempts`, from 1 to 10 with 5 as the default, and `backoff`, whose one value `exponential` is the default. BORG-397 gives them meaning   |

- **`rule.schema.json`** checks the document.
  - As in a manifest's actions and events, unknown fields are errors, so a typo like `retries:` is caught.
  - `$schema` is allowed and ignored, for editors.
  - `rule` takes the app id pattern from `manifest.schema.json` through `$ref`. For that, the app id pattern moves into its `$defs`.
  - `on` and `call` join an app id and a name in one string, and JSON Schema can't join two patterns. So they write the joined pattern out, and a test in `spec/` keeps it in step with the manifest's patterns.
- **YAML is for people, JSON travels.** The CLI converts each file to JSON before sending it, as it does with `koopla.yaml` (spec §2). The hub never parses YAML.
- **The CLI parses YAML 1.2,** where `on` is an ordinary key. A YAML 1.1 parser reads `on` as `true`.
- **Every `map` value is a string,** because it is an expression. A YAML number such as `quantity: 1` is a schema problem; write `quantity: "1"`.
- **A literal string needs JSONata's quotes inside YAML's:** `type: '"support_ticket"'`. Written as `type: support_ticket`, it is a path. The check then refuses it because the event has no field `support_ticket` (§5). README §9 says this, with this example.
- **A rule names apps by id, never by version.** It is checked against each app's current manifest when it is applied. Pinning a version is BORG-408.
- **The hub keeps `retry` and doesn't use it yet.** It stores the field with the rule, and every delivery gets one attempt until BORG-397. That way the quickstart's rule is valid today, and `rules apply` can show `retry.attempts 3 → 5` as a change.

### 4. Maps: JSONata through gnata

**The library is [gnata](https://github.com/RecoLabs/gnata)** (`github.com/recolabs/gnata` v0.6.3, released 27 November 2026, MIT, maintained by RecoLabs). The options we compared:

| Library                                                 | JSONata | For and against                                                                                                                                                                                                                                                                                                                               |
| ------------------------------------------------------- | ------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **`recolabs/gnata` v0.6.3**                             | 2.x     | Carries the jsonata-js 2.2.2 test suite and passes all of it. Evaluation takes a `context.Context` and has timeout, sequence and depth limits. `ReferencedPaths` lists the fields an expression reads. Pure Go, one MIT dependency (`tidwall/gjson`). Pre-1.0, first released March 2026, and by its authors' account written largely with AI |
| `darius-lesch/jsonata-go/v2` v2.3.0                     | 2.2.2   | A fork of blues/jsonata-go with a public AST (`jparse`). One maintainer. No context and no evaluation limits                                                                                                                                                                                                                                  |
| `blues/jsonata-go` v1.5.4, `xiatechs/jsonata-go` v1.8.8 | 1.5.4   | A public AST, but behind JSONata 2.x, and their README says some reference tests fail. blues has had no release since 2021                                                                                                                                                                                                                    |
| jsonata-js in a JavaScript VM such as goja              | 2.x     | The reference itself, at the cost of a JavaScript engine in the hub for one feature, and a slow call per expression                                                                                                                                                                                                                           |

Why gnata:

- **It matches the reference.** It passes jsonata-js's own tests, and jsonata-js is what the docs and any browser-side Test run would use.
- **It bounds every evaluation.** The hub needs that, because expressions run on payloads that apps send.
- **`ReferencedPaths` is the analysis the check needs** (§5), and it is what BORG-407 needs to compare only the fields that rules use. With a library that only exposes an AST, we would write that analysis ourselves.

We tried v0.6.3 on the quickstart's expressions:

- `$.customer.email` reads `[customer email]`.
- `$.amount & " " & $.currency` reads `[amount]` and `[currency]`.
- A literal reads nothing.
- `$keys($)` reports its list as incomplete.
- A misspelled `$.customer.emial` reads `[customer emial]` and gives nothing.

The risks, and what limits them:

- **It is young and pre-1.0.** Only `spec/mapping` imports it, so a breaking API change or a switch of library touches one package. The `mappings/` fixtures and `spec/mapping`'s tests pin the behaviour we rely on. If gnata stalls, darius-lesch/jsonata-go is the fallback, and we would write `ReferencedPaths` over its AST.
- **It documents 36 deliberate differences from jsonata-js,** in dates, regular expressions, large numbers and function identity. None of them changes reading fields, building objects or joining strings, which is what maps do.

**`spec/mapping`:**

```go
package mapping

// Compile compiles a rule's map. An expression that doesn't parse is a
// mapping_syntax problem at /map/<field>, in a *validate.InvalidError.
func Compile(fields map[string]string) (*Mapping, error)

// Apply evaluates each expression with payload as its input. It returns the
// action's input: a JSON object with one member for each field whose
// expression gave a value. An expression that fails is a mapping_error problem.
func (m *Mapping) Apply(ctx context.Context, payload []byte) ([]byte, error)

// Check checks the map against an event's payload schema in from and an
// action's input schema in to (§5). Problems point into the rule.
func (m *Mapping) Check(ctx context.Context, from *validate.CheckedManifest, event string,
	to *validate.CheckedManifest, action string) (Report, error)

type Report struct {
	Fields    []string // the mapped fields, sorted
	Unchecked []string // fields whose type couldn't be checked (§5)
}
```

A `*Mapping` is safe for concurrent use. Domain code holds it inside `domain.Rule`, as `domain.Contract` holds a `*validate.CheckedManifest`.

**How a map runs** (README §9):

- **The input** of every expression is the event's payload. `$` and `$$` are the payload.
- **A field whose expression gives nothing** (JSONata's undefined) is left out of the call's input. JSON `null` is a value, and it stays.
- **The input holds exactly the map's fields.** Nothing else is added.
- **An expression that fails,** such as `$.total + "x"` (T2002), fails the delivery with a `mapping_error` problem at `/map/<field>` that quotes the JSONata error. No call is sent.
- **Limits.** Each expression is compiled with `WithTimeout(100 * time.Millisecond)` and `WithSequence(100_000)`, and keeps gnata's default call-depth limit of 100. A map on a 1 MiB payload needs far less, and these stop a runaway expression long before it ties up a worker.
- **Numbers are float64,** as in jsonata-js. An integer above 2^53 loses precision when an expression computes with it, so README §9 advises sending ids as strings.
- **A path over a one-item array gives the item, not an array.** `$.items.sku` gives `"A"` for one item and `["A","B"]` for two. That is JSONata's sequence rule. `[]` keeps an array: `$.items[].{"sku": sku, "qty": qty}` gives an array for one item too. The check tries both sizes (§5). A rule that would send an object where the action wants an array is refused when it is applied, instead of failing on the first one-item order.

### 5. The apply-time check

The check runs when a rule set is planned or applied (§6), against each app's current manifest. It reports every problem at once, so the CLI can print them all. The hub reports `app_not_found` in step 1, because it knows which apps exist, and `Mapping.Check` reports the rest of step 1, since it reads the manifests anyway. `Compile` does step 2 when the rule is parsed, and `Mapping.Check` does steps 3 to 6.

1. **The two ends.**
   - `on`'s app must exist, and its current manifest must declare the event.
   - `call`'s app must exist, and its current manifest must declare the action.
   - Otherwise the problem is `app_not_found`, `event_not_found` or `action_not_found`, at `/on` or `/call`.

2. **Syntax.** Every expression must compile (`mapping_syntax`).
3. **Target fields.**
   - Every field in `map` must be declared in the `properties` of the action's input, read through `$ref` and `allOf` (`field_not_found` at `/map/<field>`).
   - Every field in the input's `required` must have an entry in `map` (`field_required` at `/map`, naming the field).
4. **Source fields.** Every path an expression reads (`ReferencedPaths`) must be declared in the event's payload schema. Otherwise the problem is `source_not_found` at `/map/<field>`, and its message names the path, such as `customer.emial`. A path steps into arrays without saying so, as JSONata does.
5. **Types.** Each expression is evaluated on three samples of the payload, built from its schema by `Samples`:
   - **`one`:** every declared property, and every array with one item
   - **`two`:** every declared property, and every array with two items
   - **`least`:** only required properties, every array with its `minItems` or one item, and `null` wherever the type allows it

   The input built from each sample is checked against the shape of the action's input with `CheckShape`:
   - A field with the wrong shape is `type_mismatch` at `/map/<field>`. The message names the sample, such as "lines is an object when items has one item, and create_invoice wants an array".
   - A required field that is missing on any sample is `value_missing` at `/map/<field>`. On `least`, that means the expression reads something the event may leave out. A JSONata default fixes it, such as `$exists($.customer.email) ? $.customer.email : "unknown@example.com"`.
   - An expression that fails on a sample is `mapping_error`.

6. **Fields that can't be checked** are reported, not refused. Step 5 is skipped for a field, which `Report.Unchecked` then lists, when any of these holds:
   - `ReferencedPaths` says its list is incomplete, as for `$keys($)` or `**`
   - a path it reads reaches a value whose schema has no `type`
   - the payload is too large to sample (below): then every field is unchecked

   The call's input check still applies at runtime (ADR-0009 §2).

**Samples.** Each value in a sample comes from the first of these whose type fits:

1. the schema's `const`
2. its first `enum` value
3. its first `examples` value
4. its `default`
5. a placeholder: `"text"` for a string, `1` for an integer, `true` for a boolean, and `1.5` for a number, so a number sent to an integer field is caught

Three more rules apply. `oneOf` and `anyOf` take their first branch. A value whose schema has no `type`, `const` or `enum` is left out, and the fields that read it are unchecked. Nesting stops at depth 8.

**Samples are bounded by the manifest's size, not by its paths** (BORG-480), as the compatibility walk is ([ADR-0020 §3.5](0020-compatibility-checker-findings-and-rule-use.md#3-what-is-compared)). Without bounds, a small manifest whose `Tree` has ten properties that are each a `Tree` builds 10^8 values, and stalls the hub when a rule is applied.

- **A recursive `$ref` unrolls once.** On one path, each `$ref` is expanded at most twice: where it first appears and once more inside itself. Where it would recur a third time, the value is left out, and an array there has no items. A recursive `Category` gives `{"name": "text", "children": [{"name": "text", "children": []}]}`, so a map that reads `children.name` is still checked. Expanding only once, as the compatibility walk does, would leave `children` empty and refuse that map as `value_missing`. A map that reads two levels into a recursion, such as `children.children.name`, gets nothing on every sample: rare, and the operator can write a default.
- **Each sample reads at most 10,000 schema objects,** counting every part a value's schema collects through `$ref`, `allOf` and the first branch of `anyOf` and `oneOf`, and each array item on its own. Shared schemas that fan out reach millions of paths with no recursion at all. Past the budget, `Samples` returns no samples and an error wrapping `ErrSampleTooLarge`, and the check reports every field unchecked (step 6).
- **One value's parts read each `$ref` once.** An `allOf` that repeats a `$ref` adds nothing the first one didn't, so `Lookup` reads it once too.

**Shapes.** A schema's shape keeps only what decides a value's structure. That is `type`, `properties`, `required`, `additionalProperties`, `patternProperties`, `items`, `prefixItems`, `$ref`, `allOf` and `anyOf`, with `oneOf` read as `anyOf`.

Everything that constrains values is dropped: `const`, `enum`, `pattern`, `format`, bounds, lengths, `multipleOf`, `uniqueItems`, `not`, `if`/`then`/`else`, the `dependent` keywords and `contains`. A placeholder can't satisfy another app's pattern, and a source schema rarely promises one. So the check covers types and presence. The runtime check covers values, and a breach shows on the Events page as `input_invalid`.

**The codes.** They are added to ADR-0004 §1's table and the fixtures README:

| Code               | At             | The rule breaks                                                                                         |
| ------------------ | -------------- | ------------------------------------------------------------------------------------------------------- |
| `app_not_found`    | `/on`, `/call` | The hub has no app with that id                                                                         |
| `event_not_found`  | `/on`          | The app's current manifest doesn't declare the event. An event message uses it too, at `/event` (§2)    |
| `action_not_found` | `/call`        | The app's current manifest doesn't declare the action                                                   |
| `mapping_syntax`   | `/map/<field>` | The expression isn't JSONata                                                                            |
| `field_not_found`  | `/map/<field>` | The action's input doesn't declare the field                                                            |
| `field_required`   | `/map`         | A field the input requires has no entry                                                                 |
| `source_not_found` | `/map/<field>` | The expression reads a field the event's payload doesn't declare                                        |
| `type_mismatch`    | `/map/<field>` | On some sample, the value has a shape the field doesn't accept                                          |
| `value_missing`    | `/map/<field>` | The field is required, and the expression gives nothing when the event leaves out what it may leave out |
| `mapping_error`    | `/map/<field>` | The expression fails on a sample, or on an event at runtime                                             |

The second "done when" is `source_not_found`: a rule that maps `billTo: $.customer.emial` is refused at `/map/billTo`, and the message names `customer.emial`. `field_not_found` covers the other meaning of "a missing field", a field the action doesn't have.

**`spec/validate` gains three Go methods on `*CheckedManifest`,** which now keeps the manifest document as well as its compiled schemas:

```go
// Lookup reports whether the schema at pointer declares path, stepping into
// arrays implicitly. A member is declared by properties, a matching
// patternProperties, or an additionalProperties schema. Anything below a
// value with no type, const or enum counts as declared, and unchecked.
// Field says whether the value is typed and which members it requires.
func (m *CheckedManifest) Lookup(schema string, path []string) (Field, bool)

// Samples builds the one, two and least samples of the schema at pointer,
// each named. It fails with ErrSampleTooLarge, and no samples, when a sample
// would read more than 10,000 schema objects.
func (m *CheckedManifest) Samples(schema string) ([]Sample, error)

// CheckShape checks a value against the shape of the schema at pointer. It
// returns nil or an *InvalidError whose problems point into value.
func (m *CheckedManifest) CheckShape(schema string, value []byte) error
```

`CheckShape` compiles a schema's shape the first time it is used, and keeps it.

### 6. Rule sets: plan and apply

**The hub holds one active rule set,** the whole set the operator applied last. `koopla rules apply` sends every rule file in the repo, and anything it doesn't send is removed. That is how the plan can list removed rules, and how git stays the source of truth.

**Revisions.**

- Every apply that changes something stores a new revision of the whole set. Revisions are numbered from 1 and never change once stored. The active set is the highest revision.
- A revision records when it was applied, the token id of who applied it, and the `commit` the CLI sends, such as `main@4f2a91c`. The Rules page shows that commit.
- An apply that changes nothing stores nothing, and returns the active revision.
- A rollback (BORG-402) applies an older revision's rules again, as a new revision.

**`core.Rules`:**

```go
func NewRules(store Store, feed *Feed, now func() time.Time) *Rules

func (r *Rules) Active(ctx context.Context, who domain.Principal) (domain.RuleSetRecord, error)
func (r *Rules) Plan(ctx context.Context, who domain.Principal, req domain.RuleSetRequest) (domain.RulePlan, error)
func (r *Rules) Apply(ctx context.Context, who domain.Principal, req domain.RuleSetRequest) (domain.RulePlan, error)
```

**`Plan`** checks every rule and compares the set with the active one:

1. **Authorise.** Only the operator may plan or apply (`RequireOperator`, ADR-0009 §5).
2. **Parse** every rule with `domain.ParseRule`, which runs `validate.Rule`, decodes the rule and compiles its map. Ids must be unique within the set: a repeat is `rule_duplicate` at `/rules/<i>/rule/rule`. That code is the hub's own, in `domain`: only a set can break it, and sets exist only on the hub.
3. **Read**, in one `View`, the active revision with its rules, and each named app with its current manifest.
4. **Check** every rule against those manifests (§5), with the cached contracts.
5. **Classify** each rule by id. It is `changed` when its document's digest or its `source` differs, and otherwise `added`, `removed` or `unchanged`.

Problems point into the request, such as `/rules/3/rule/map/billTo`. If any rule has one, `Plan` returns an `*InvalidRulesError` with every problem.

**`Apply`** runs the same steps, then one `Update`:

- The active revision must still be `req.BasedOn`, and the one the plan read. Otherwise it returns a `*RulesChangedError` (409 `rules_changed`): someone applied after this plan, and the CLI plans again.
- Each app's current manifest must still be the one checked. Otherwise it returns `ErrContractsChanged` (409 `contracts_changed`): an app published during the check.
- If the set differs from the active one, it adds the new revision.

After the commit it publishes `rules` on the Feed (ADR-0008 §3).

**Switching between events.** An event is matched against exactly one revision: the one its `View` read in §2 step 3.

- The event is recorded with that revision, and each delivery names the rule version it runs.
- An apply that commits while an event is being taken in doesn't change that event's matches.
- No event sees half of the old set and half of the new one. Nothing in flight is dropped or run twice, as the CLI artboard promises.

**The compiled set** is cached in `core`, like the contract cache. The cache holds one entry, keyed by revision, with each rule's compiled map indexed by its `on`. A revision never changes, so the entry is never stale. The first event after an apply compiles the new revision, outside any transaction.

**Authority.** A revision records `applied_by`, the token id of the principal that applied it. In v0.1 only the operator applies rules, so the dispatcher calls as the operator. When the hub has members (BORG-427, Later), that issue decides whose authority a rule keeps.

### 7. Delivering: from a match to a call

A **delivery** is one rule matched by one event. It is what BORG-397 retries, and each one is a row in an event's timeline on the Events page.

| Field           | Holds                                                                                                     |
| --------------- | --------------------------------------------------------------------------------------------------------- |
| `Event`, `Rule` | The event and the rule. Together they are the key                                                         |
| `RuleSet`       | The revision the rule came from, so the exact rule version is known. BORG-410 replays against it          |
| `Call`          | The call's id, drawn when the event is taken in. Every attempt uses it (spec §7)                          |
| `Params`        | The call's input, made by the map at intake. A later apply or a retry sends the same input                |
| `Problems`      | The map's `mapping_error` problems, when it failed. Then no call is made                                  |
| `State`         | `pending` until an attempt is recorded, then `done`. A delivery whose map failed is `done` from the start |

**`core.Dispatcher`** sends pending deliveries through `core.Calls`:

```go
func NewDispatcher(store Store, calls *Calls, log *slog.Logger, workers int) *Dispatcher

// Run sends pending deliveries until ctx ends, then waits for the sends in progress.
func (d *Dispatcher) Run(ctx context.Context)

// Notify wakes Run. It never blocks.
func (d *Dispatcher) Notify()
```

- **The queue is the table.** `Run` reads pending deliveries from the store, oldest event first, one for each free worker. It skips deliveries it is already sending. It wakes on `Notify`, when a send finishes, and every 5 seconds. A hub that restarts therefore sends what was pending when it stopped, with no recovery step of its own.
- **Workers.** By default 8 sends run at once. Deliveries have no order, even for one app, and README §9 says apps must not rely on one.
- **Each send** is one `Calls.Call` (ADR-0009 §2), as the operator (§6, "Authority"):

  ```go
  rec, err := calls.Call(ctx, operator, domain.CallRequest{
  	ID:     d.Call,
  	App:    rule.Call.App,
  	Action: rule.Call.Action,
  	Params: d.Params,
  	Meta:   domain.CallMeta{Rule: string(d.Rule), Event: string(d.Event), Attempt: 1},
  })
  ```

  - `Call` already accepts a first attempt's id from its caller, and ADR-0009 §2 now says so.
  - Everything ADR-0009 decides applies unchanged: authorisation, the refusals, the input and output checks, the call log and the outcomes.
  - `meta.rule` and `meta.event` are always set, so the JSON-RPC adapter always sends them.

- **After the attempt,** one `Update` sets the delivery's next state. One function, `domain.NextState(delivery, record)`, decides it. In BORG-396 it returns `done` whatever the outcome. That function is BORG-397's seam (§11).
- **The rule a delivery runs** is read with `Store.Rule(revision, id)`, since a pending delivery may name an older revision than the active one.
- **After a crash.** If the hub stops after the call is recorded but before the delivery is `done`, the delivery is still `pending` and the log already has the record. Before sending, a worker reads `CallRecords(call)`. If there is a record, it sets the delivery to `done` without sending again. A crash before the record is written can send the same first attempt twice. BORG-397 decides how to handle that (§11).
- **Shutdown.** `cmd` cancels `Run`'s context when the server stops. Sends in progress end as `interrupted` (ADR-0009 §2), and their deliveries become `done`.

### 8. Storage

`migrations/0005_rules_events.sql`. BORG-444 takes `0004`, and whichever PR merges second takes the next free number.

```sql
CREATE TABLE rule_sets (
  revision   INTEGER PRIMARY KEY CHECK (revision >= 1),
  applied_at INTEGER NOT NULL,            -- Unix milliseconds, UTC
  applied_by TEXT    NOT NULL,            -- the token id of the principal
  commit_ref TEXT    NOT NULL DEFAULT ''  -- as the CLI sent it, such as main@4f2a91c
) STRICT;

CREATE TABLE rules (
  revision INTEGER NOT NULL REFERENCES rule_sets (revision),
  id       TEXT    NOT NULL,
  source   TEXT    NOT NULL,              -- the file's path in the repo, as the CLI sent it
  digest   TEXT    NOT NULL,              -- sha256:<hex> of document
  document TEXT    NOT NULL,              -- the rule, in the canonical form of ADR-0005 §2
  PRIMARY KEY (revision, id)
) STRICT;

CREATE TABLE events (
  id          TEXT    PRIMARY KEY,        -- evt_<ULID>
  app         TEXT    NOT NULL REFERENCES apps (app),
  event       TEXT    NOT NULL,           -- the name without the app id: order.paid
  version     TEXT    NOT NULL,           -- the manifest version checked against
  received_at INTEGER NOT NULL,
  payload     TEXT    NOT NULL,           -- as the app sent it, compacted
  problems    TEXT,                       -- a JSON array, set when the event broke the contract
  rule_set    INTEGER REFERENCES rule_sets (revision),  -- NULL when no set was active or the event broke the contract
  CHECK (problems IS NULL OR rule_set IS NULL)
) STRICT;

CREATE INDEX events_by_received ON events (received_at);

CREATE TABLE deliveries (
  event    TEXT    NOT NULL REFERENCES events (id) ON DELETE CASCADE,
  rule     TEXT    NOT NULL,
  rule_set INTEGER NOT NULL,
  call     TEXT    NOT NULL UNIQUE,       -- call_<16 hex>, the id in the calls table
  params   TEXT,                          -- the call's input; NULL when the map failed
  problems TEXT,                          -- the map's problems, set exactly when params is NULL
  state    TEXT    NOT NULL CHECK (state IN ('pending', 'done')),
  CHECK ((params IS NULL) = (problems IS NOT NULL)),
  CHECK (problems IS NULL OR state = 'done'),
  PRIMARY KEY (event, rule),
  FOREIGN KEY (rule_set, rule) REFERENCES rules (revision, id)
) STRICT;

CREATE INDEX deliveries_pending ON deliveries (event) WHERE state = 'pending';
```

- **Event ids sort by time,** so ordering pending deliveries by `event` gives the oldest event first, with no join.
- **The calls table doesn't change.** A delivery names its call, and the call's records hold every attempt (ADR-0009 §6). No foreign key joins them: call records are pruned on their own schedule, and a pending delivery has no record yet.
- **Retention is 7 days,** as for calls. Every `Update` that records an event also deletes up to 10 events received more than 7 days ago that have no pending delivery. Their deliveries go with them. Rule sets are kept, because they are small and rollback and replay need them.
- **Size.** An event row is mostly its payload. At the Events artboard's 512 events an hour with 2 KiB payloads, 7 days is about 170 MB, the same as the call log.
- **Every revision stores every rule,** at about 1 KiB each. Applying 200 rules every day adds about 70 MB a year. If that ever matters, rules can be stored once by digest, with no change to the API.

**The store port** grows by these methods:

```go
// ReadTx
ActiveRuleSet(ctx context.Context) (domain.RuleSetRecord, error) // the highest revision and its rules; revision 0 when none
RuleSetRevision(ctx context.Context) (int, error)                // only the number, for the cache
Rule(ctx context.Context, revision int, id domain.RuleID) (domain.RuleRecord, error) // for the dispatcher (§7)
PendingDeliveries(ctx context.Context, limit int) ([]domain.Delivery, error) // oldest event first
Event(ctx context.Context, id domain.EventID) (domain.EventRecord, []domain.Delivery, error)

// Tx
AddRuleSet(ctx context.Context, s domain.RuleSetRecord) error
AddEvent(ctx context.Context, e domain.EventRecord, ds []domain.Delivery) error
SetDeliveryState(ctx context.Context, call domain.CallID, s domain.DeliveryState) error
DeleteEvents(ctx context.Context, receivedBefore time.Time, limit int) error
```

`Event` serves the tests now and BORG-405 later.

### 9. The API

The routes follow ADR-0005 §7's conventions and ADR-0007's authentication:

| Method and path                  | Who                                                        | Does                                                  | Success            |
| -------------------------------- | ---------------------------------------------------------- | ----------------------------------------------------- | ------------------ |
| `POST /api/v1/apps/{app}/events` | a token for `{app}` with `events:publish`, or the operator | Publish an event (§2)                                 | 202 `EventReceipt` |
| `GET /api/v1/rules`              | the operator                                               | The active rule set                                   | 200 `RuleSet`      |
| `POST /api/v1/rules/plan`        | the operator                                               | Check rules and compare them with the active set (§6) | 200 `RulePlan`     |
| `PUT /api/v1/rules`              | the operator                                               | Apply a rule set (§6)                                 | 200 `RulePlan`     |

**Plan and apply take the same body,** `RuleSetRequest`:

```json
{
  "commit": "main@4f2a91c",
  "basedOn": 7,
  "rules": [
    {
      "source": "rules/invoice-on-order.yaml",
      "rule": {
        "rule": "invoice-on-order",
        "on": "shop.order.paid",
        "call": "invoicer.create_invoice",
        "map": {
          "billTo": "$.customer.email",
          "amount": "$.total",
          "currency": "$.currency"
        },
        "retry": { "attempts": 5 }
      }
    }
  ]
}
```

- `basedOn` is the revision the plan was made against, 0 when the hub has no rules. Plan ignores it. Left out, it is 0, so a `PUT` without it applies only on a hub that has no rules yet.
- The hub checks the body against `RuleSetRequest` in `hub-api.schema.json` (`domain.ParseRuleSetRequest`), so its limits come from the spec. Each rule is then checked by `rule.schema.json`, with problems under `/rules/<i>/rule`.
- `commit` is optional, at most 100 characters.
- `source` is required, at most 1024 characters.
- `rule` follows `rule.schema.json`.
- The 1 MiB body limit holds about a thousand rules. The designs show 212.

**Both answer with `RulePlan`.** A `PUT` adds `revision` and `appliedAt`:

```json
{
  "basedOn": 7,
  "revision": 8,
  "appliedAt": "2026-12-06T15:20:15.091Z",
  "rules": [
    {
      "rule": "invoice-on-order",
      "change": "changed",
      "from": "shop@2.4.1",
      "to": "invoicer@1.2.0",
      "fields": ["amount", "billTo", "currency"],
      "unchecked": []
    },
    { "rule": "old-weekly-digest", "change": "removed" }
  ]
}
```

- `change` is `added`, `changed`, `removed` or `unchanged`. Rules are ordered by id.
- `from` and `to` are the versions checked against, which the quickstart prints as `shop@2.4.1 → invoicer@1.2.0`. A removed rule has neither, nor `fields` or `unchecked`. Other rules always have all four, with empty lists when there is nothing to list.
- How to word each change, such as "adds map.lines" or "retry.attempts 3 → 5", is the CLI's job. It compares documents from `GET /api/v1/rules` with its files.

**`RuleSet`** is `{ "revision", "appliedAt", "commit", "rules": [...] }`. Each rule holds `rule`, `on`, `call`, `source`, `digest` and `definition`, the rule document. When nothing has been applied, `revision` is 0 and `appliedAt` is `null`.

**Errors** extend ADR-0005 §6 and ADR-0007 §8:

| Go error (package `domain`)          | From                                    | HTTP | API `code`                                                             |
| ------------------------------------ | --------------------------------------- | ---- | ---------------------------------------------------------------------- |
| `*InvalidEventError{ID, Problems}`   | `Events.Publish`                        | 422  | `event_invalid`, with `problems`, and `id` when the event was recorded |
| `ErrEventNotJSON`, `ErrRulesNotJSON` | `Events.Publish`, `ParseRuleSetRequest` | 400  | `not_json`                                                             |
| `*InvalidRulesError{Problems}`       | `Rules.Plan`, `Rules.Apply`             | 422  | `rules_invalid`, with `problems`                                       |
| `*RulesChangedError{Revision}`       | `Rules.Apply`                           | 409  | `rules_changed`, with the active `revision`                            |
| `ErrContractsChanged`                | `Rules.Apply`                           | 409  | `contracts_changed`                                                    |

- Publishing to an app the hub doesn't have is the existing `404 app_not_found`. Inside `rules_invalid`, `app_not_found` is a problem code (§5), not a status.
- `Problem` in `hub-api.schema.json` gains `id` and `revision`, and its `problems` describe every code in §5.
- `Topic` gains `rules`.

### 10. What goes into `spec/`

All of this lands in the implementation PR, before the code that reads it (ADR-0004 §3):

- **`event.schema.json` and `rule.schema.json`**, with `$id` `https://koopla.dev/spec/0.1/<name>.schema.json`.
- **The README.**
  - §4 gains "Publishing an event": the message, what the hub checks and the receipt.
  - A new §9, "Rules", holds §3's format, §4's semantics of a map, §5's checks and codes, and the absence of order between deliveries.
  - §7's example event ids follow the format here. Its call id `call_8f2k1` stays: the signature example and its fixtures are built on it.
  - §8's table gains the new bodies.
- **`hub-api.schema.json`** gains `EventReceipt`, `RuleSetRequest`, `RulePlan` and `RuleSet`, the new `Problem` members, and `rules` in `Topic`.
- **The TypeScript types** for the two new schemas are generated (ADR-0003 §4), for the SDK (BORG-398) and the CLI (BORG-402).
- **Fixtures** in ADR-0004's format:

| Folder                               | Holds                                    | Checked by                            |
| ------------------------------------ | ---------------------------------------- | ------------------------------------- |
| `events/valid`, `events/invalid`     | event messages                           | `event.schema.json`, in both checkers |
| `rules/valid`, `rules/invalid`       | rules                                    | `rule.schema.json`, in both checkers  |
| `mappings/valid`, `mappings/invalid` | a rule and the manifests of its two apps | §5, in Go only (`spec/mapping`)       |

A mapping case:

```json
{
  "description": "A map that reads a field the event doesn't declare is refused, and the problem names it (§9).",
  "manifests": ["manifests/valid/shop.json", "manifests/valid/invoicer.json"],
  "rule": {
    "rule": "invoice-on-order",
    "on": "shop.order.paid",
    "call": "invoicer.create_invoice",
    "map": {
      "billTo": "$.customer.emial",
      "amount": "$.total",
      "currency": "$.currency"
    }
  },
  "error": { "code": "source_not_found", "at": "/map/billTo" }
}
```

- **Coverage.** There is at least one case for each code in §5 and for each sample: a one-item array, a two-item array and a missing optional field. There is also a case with an unchecked field.
- **The quickstart's rule is a valid case.** For that, `shop.json`'s `order.paid` payload gains the quickstart's required fields: `customer.email`, `total` and `currency`. Payload fixtures that the change breaks are updated in the same commit.
- **The runners.**
  - The Go `Subject` gains `Event func(doc []byte) error`, `Rule func(doc []byte) error` and `Mapping func(rule []byte, manifests [][]byte) error`. Go's `Checker()` fills all three, from `spec/validate` and `spec/mapping`.
  - Before a mapping case runs, the Go runner checks its rule and manifests with the checker, not the subject. The hub's `Rule` also compiles the map, so it would refuse the `mapping_syntax` case before its `Mapping` ran.
  - The TypeScript `Subject` gains `event` and `rule`. It checks that `mappings/` cases are well formed, but has no subject for them until a TypeScript reader exists.

**Who runs which kind** (ADR-0004 §5):

| Package | `events`                    | `rules`                    | `mappings`                | event payloads                   |
| ------- | --------------------------- | -------------------------- | ------------------------- | -------------------------------- |
| spec    | the checker                 | the checker                | `spec/mapping`            | the checker                      |
| hub     | `domain.ParseEventMessage`  | `domain.ParseRule`         | `POST /api/v1/rules/plan` | `POST /api/v1/apps/{app}/events` |
| SDK     | the checker, until BORG-398 | none                       | none                      | the checker, until BORG-398      |
| CLI     | none                        | `rules/read.ts` (ADR-0017) | none                      | none                             |

- **The hub's `mappings` subject** publishes the case's manifests on a fresh store, then plans a set holding only the case's rule. On a 422, it removes `/rules/0/rule` from each problem's `at` and compares the result with the case.
- **The hub's event payload subject,** for payload cases whose schema is an event's `payload`, publishes the manifest and posts the value as that event's payload. Action inputs and outputs stay on `domain.Contract` (ADR-0009 §9). On a 422, it removes `/payload` from each `at`. This replaces the `TODO(BORG-396)` stand-in from ADR-0009 §9.

### 11. What later issues add

**BORG-397 (retries, idempotency, the offline queue)** works on deliveries. [ADR-0013](0013-delivery-retries-idempotency-and-the-offline-queue.md) decides it, and replaces the delivery states, `NextState`, `PendingDeliveries` and `SetDeliveryState` from §7 and §8:

- It replaces `domain.NextState`, which decides from an attempt's record whether a delivery is done, waits for another attempt, or is dead. The rule's `retry` is already stored for it.
- It adds the states and columns it needs, such as `next_attempt_at` and the attempt number, in a new migration.
- `PendingDeliveries` gains "due now". Holding deliveries for an offline app is a rule in the same place.
- A retry is `Calls.Call` with the delivery's call id and the next `Attempt` (ADR-0009 §2). The call id stays the same for a delivery, so it can serve as the idempotency key apps see.
- It decides which attempt number a send gets after a crash (§7).
- Retention already keeps every event that has a pending delivery.

**BORG-405 (the Events page)** reads three tables: events, their deliveries, and each delivery's call records. [ADR-0015](0015-events-feed-read-model-activity-and-filters.md) decides how. It adds:

- the read endpoints, with their bodies in `hub-api.schema.json`
- the `activity` messages that ADR-0008 reserves. `Events.Publish` publishes them after its commit, and the dispatcher after a delivery's state changes, never inside a transaction.
- the indexes its filters need. Event ids sort by time, so the list can page by id.

**BORG-402 (`koopla rules apply`)** works like this:

1. It reads the files and sends them to `POST /api/v1/rules/plan`.
2. It prints the plan, wording each change itself from `RulePlan` and the active `RuleSet`, and asks for confirmation.
3. It sends `PUT /api/v1/rules` with the plan's `basedOn`.

Rollback, "last ran" and the audit record are BORG-402's own: [ADR-0017](0017-koopla-rules-apply-rollback-audit-and-last-ran.md) decides them.

**P2.**

- **BORG-407** compares only the paths that `ReferencedPaths` lists for each rule.
- **BORG-408** pauses rules. A paused rule is skipped when matching, and its events wait as deliveries.

### 12. Tests

Tests come first, as in ADR-0005 §9:

| Package             | Tests                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `spec/validate`     | `Event` and `Rule` on their fixtures. `Lookup` through `$ref`, `allOf` and arrays. `Samples` for each source of a value and each type, `minItems`, `null`, `oneOf` and recursion. `CheckShape` ignores each dropped keyword and applies each kept one                                                                                                                                                                                                                                                                                                                                 |
| `spec/mapping`      | `Compile` reports syntax errors. `Apply` leaves out fields that give nothing, keeps `null`, reports `mapping_error`, and stops at the time and sequence limits. `Check` on the `mappings/` fixtures                                                                                                                                                                                                                                                                                                                                                                                   |
| `domain`            | `NewEventID` from a fixed time and bytes, and that ids sort by time. `ParseRule` and `ParseEventMessage`. How a plan classifies rules: added, changed by digest or by source, removed, unchanged. `NextState`                                                                                                                                                                                                                                                                                                                                                                         |
| `store/sqlite`      | Round trips of rule sets, events and deliveries, `NULL`s included. The `CHECK` constraints. Retention skips events with a pending delivery and deletes deliveries with their event. Migrating a database created by the previous migration                                                                                                                                                                                                                                                                                                                                            |
| `core`              | On SQLite in `t.TempDir()`, with a fake clock and a fake `Caller`. Publishing: an event with no rules, one rule and two rules; an undeclared event and a bad payload are recorded and refused; a forbidden publish records nothing; an apply between an event's `View` and `Update` doesn't change its matches. Applying: `rules_changed`, `contracts_changed`, and an identical apply stores nothing. Dispatching: each pending delivery is sent once; pending deliveries are sent after a restart; a delivery whose call is already recorded isn't sent again; `Notify` wakes `Run` |
| `transport/httpapi` | Golden files for every route and problem in §9, checked against `hub-api.schema.json`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| end to end          | In `transport/jsonrpc` (package `jsonrpc_test`), like ADR-0009's: `core` on SQLite with the real adapter and two `httptest` fixture apps. Apply the quickstart's rule, publish `shop.order.paid`, and the invoicer receives `create_invoice` with the mapped input, `meta.rule` = `invoice-on-order`, `meta.event` = the event's id and `meta.attempt` = 1. Applying the rule with `$.customer.emial` fails with `source_not_found` at `/rules/0/rule/map/billTo`, naming `customer.emial`                                                                                            |
| `conformance`       | §10                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |

The end-to-end tests prove the three "done when" items.

## Options considered

**Where the check runs, and how**

- **The CLI checks maps itself, against manifests it downloads.** That needs two implementations of §5, in Go and TypeScript, two JSONata engines that agree, and a plan that races with publishes. Rejected: the hub checks, and the CLI asks it.
- **Inferring types statically from a JSONata AST.** It would catch branches that samples miss. But it means typing every operator and about 70 built-in functions, plus a second model of JSONata's sequence rules that could disagree with the evaluator. Rejected in favour of evaluating samples with the real evaluator, with `ReferencedPaths` for what each expression reads.
- **Checking values, not shapes.** A placeholder can't satisfy another app's pattern or enum, so every rule into a constrained field would be refused. Rejected (§5).
- **Typing bare paths only, such as `$.a.b`, and leaving the rest unchecked.** It is simpler, but the Rules design shows types for joins, literals and built objects. Rejected.
- **Warning, not refusing, when a required field is fed by an optional one.** Spec §6 counts a change after which a working call can fail as breaking. A rule that sends nothing for a required field fails on the first event that leaves it out. Rejected: `value_missing` refuses it, and JSONata can supply a default.

**Events**

- **Delivering inside the publish request.** The publisher would wait for every action downstream, up to 300 seconds each, and a crash would lose the call. Rejected: deliveries are stored with the event.
- **Keeping deliveries in memory until BORG-397 makes them durable.** BORG-397 would then rebuild the dispatch path. A stored delivery costs one row, gives restart recovery now, and makes switching between events exact. Rejected.
- **Mapping when sending instead of at intake.** An apply between intake and sending would change what an already matched event sends, and a retry could send different input. Rejected.
- **Refusing invalid events without recording them.** The Events page couldn't show why nothing happened, and its timeline has a "schema ✓" step for this. Rejected.
- **`POST /api/v1/events` with the app in the body.** The path names the app as the heartbeat does, and the operator can publish for any app. Rejected.
- **Random hex ids, like call ids.** ULIDs sort by time, so the Events list can page by id. Rejected.
- **An id chosen by the app, for publishing exactly once.** No SDK retries a publish in P1, and the message can gain the member later. Deferred.

**Rules**

- **One rule per request (`PUT /api/v1/rules/{id}`).** Git is the source of truth, and the CLI applies a whole folder. Rule-by-rule requests can't remove what git deleted, or switch the set at once. Rejected for whole sets.
- **One table holding only the current set.** Rollback, replay against the version that ran, and the Rules page's "deployed from" all need history. Rejected for revisions.
- **Planning in the CLI from `GET /api/v1/rules`.** The CLI can't check maps (above). The hub plans, and the CLI words the plan.
- **Writing literals as YAML scalars, and marking expressions some other way (`=$.total`).** It saves quotes for literals, but makes the common case, a path, noisier, and departs from the designs. Rejected: a literal without JSONata quotes is caught by `source_not_found`.

**The library:** see §4.

## Consequences

- **Apps publish events with one `POST`.** The hub records every event and matches it against one revision of the rule set. It delivers each match once through ADR-0009's `Calls`, with `meta.rule` and `meta.event`.
- **What the check refuses.** Applying a rule fails if the rule:
  - names a missing app, event, action or field
  - reads a field the event doesn't declare
  - sends a value of the wrong shape
  - may leave a required field empty

  What the check can't see is reported as unchecked, and the runtime check still guards it.

- **The hub depends on gnata,** a young library, through one package.
- **The Rules artboard's `$.items.{sku, qty, price}` isn't valid JSONata** (S0202): an object constructor needs `key: value` pairs. The implementation PR adds it to "Known issues in the canvas" in `design/README.md`, with `$.items[].{"sku": sku, "qty": qty, "price": price}`, which also keeps a one-item order an array. The Rules page (P2) builds to that.
- **`spec/` grows.** It gains two schemas, three fixture kinds and ten problem codes for rules. `spec/mapping` and the three new `spec/validate` methods are Go only until a TypeScript reader needs them.
- **Delivery is unordered,** and at least once if the hub crashes at the wrong moment. BORG-397 tightens the second. Nothing promises an order.
- **The database grows** by 7 days of events, about the size of the call log, plus every revision of the rule set.
- **The older ADRs point here:** ADR-0004 §3, ADR-0005 §4, ADR-0007 §5, ADR-0008 §3 and ADR-0009 §2.

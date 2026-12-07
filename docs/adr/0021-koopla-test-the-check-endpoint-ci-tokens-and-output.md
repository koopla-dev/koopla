# ADR-0021: koopla test: the check endpoint, CI tokens, exit codes and `--format github`

- **Status:** Accepted
- **Date:** 2026-12-07
- **Issue:** BORG-409

## Context

BORG-409 builds `koopla test`, which runs the contract check before a deploy, so a breaking change is caught in CI instead of in production. It takes the manifest in the working tree, compares it with the one live on the hub, prints each safe and breaking change with the rules it affects and a suggested fix, and exits 1 when a rule uses a breaking change. It has `--json`, a `--format github` that writes pull-request annotations, and a ready-made GitHub workflow in the docs. It is done when it matches the "koopla test" session (`design/source/CliTest.dc.html`), including the failing case.

**What is already fixed elsewhere:**

- **[ADR-0020](0020-compatibility-checker-findings-and-rule-use.md)**: `spec/compat` is the only checker, in Go. "The CLI never compares: `koopla test` asks the hub." `koopla test` exits 1 when `Report.Affected()` isn't empty, suggests the next major when `Report.Breaking()` is true, and the artboard's "Rules this would break" line is a rule's `Use.Fields` with its map entries' expressions. The first endpoint that returns a report adds `CompatReport` and `CompatFinding` to `hub-api.schema.json` with exactly those names (§6).
- **[ADR-0007](0007-hub-authentication-pairing-tokens-and-scopes.md)**: the `kpl_ci_` prefix is kept for CI tokens with the `contracts:check` scope, which BORG-409 adds (§2, §5). "The token's app is the resource." `core` authorises every use case; the transport only authenticates (§6).
- **[ADR-0006](0006-cli-structure-output-kit-and-errors.md)**: exit codes 0, 1, 2 and 3; `failed(result, …)` for a check that found problems; `--json` is one object on stdout; secrets are never printed. "`koopla test --format github` adds it to the kit as another renderer of the same blocks rather than printing on its own" (§9).
- **[ADR-0011 §2](0011-js-sdk-public-api.md#2-schemas-types-at-build-time-the-contract-in-kooplajson-parsers-in-code)**: `koopla.json` is the contract. `koopla pair` publishes it and the SDK publishes the same document on every connect.
- **[ADR-0016](0016-koopla-pair-finding-the-hub-contract-check-and-the-token.md) and [ADR-0017 §2](0017-koopla-rules-apply-rollback-audit-and-last-ran.md#2-the-hub-and-the-operator-token)**: `HubClient`, `candidateOf` for `--hub`, `KOOPLA_HUB` and `.env.local`, `W-PLAIN-HTTP`, and "nothing is asked, no probe" for commands that run in CI.
- **[ADR-0022](0022-auto-pause-paused-queue-and-pinning.md) §3** (BORG-408): the shared publish step compares the previous and the new version with `domain.CompareContracts` and every active rule that uses the app, stores that report as the app's check, and pauses the affected rules, each from its own baseline (`domain.HoldChanges`).

**The artboard** shows the session in five parts: a header (`budget@3.1.0  against hub.local · 2 rules use this app`), one step ("Fetching the live contract", then `✓ Comparing with v3.0.2, live on hub.local`), one line per action input, action output and event payload, "Rules this would break" with each rule's map entry, "Two ways to fix it", and a summary (`✕ 4 breaking changes · 2 passed · 0.6s`, `exit code 1`).

This ADR decides where the comparison runs and its endpoint, how the CLI finds the hub and authenticates, what a CI token is and how one is made, the exit codes, the `--json` result and the `--format github` contract.

## Decision

### 1. The hub compares: `POST /api/v1/manifests/check`

```mermaid
sequenceDiagram
  participant CLI as koopla test
  participant API as httpapi
  participant Core as core.Contracts
  participant Dom as domain.CheckContract
  CLI->>API: POST /api/v1/manifests/check (koopla.json, Bearer kpl_ci_… or kpl_live_…)
  API->>Core: Check(ctx, who, doc)
  Note over Core: authorise, ParseManifest, authorise the app
  Note over Core: one View: the current manifest, the stored one with doc's version, the active rule set
  Core->>Dom: CheckContract(m, live, same, rules)
  Dom-->>Core: ContractCheck (CompareContracts inside)
  Core-->>CLI: 200 ContractCheck
```

- **It is the dry run of `POST /api/v1/manifests`,** as `POST /api/v1/rules/plan` is of `PUT /api/v1/rules`. The body is the manifest document, exactly as `POST /api/v1/manifests` takes it. Nothing is stored, no audit entry is written and nothing is published on the `Feed`: a check changes nothing.
- **A new use case, `core.Contracts`,** holds `Check` and its own compiled rule-set cache, as `Access` and `Rules` have. BORG-413's Contracts page reads stored reports and is the natural next method on it.
- **The decision is one pure function in `domain`,** whose report is the publish step's own `CompareContracts` (ADR-0022 §3), so the check and a publish reach the same verdict:

```go
// CheckContract decides what publishing m would do. live is the app's
// current manifest and same the stored manifest with m's version, each nil
// when there is none. rules is the active rule set; those that name m's app
// at either end are compared (ADR-0020 §5). Pure.
func CheckContract(m Manifest, live, same *ManifestRecord, rules []Rule) (ContractCheck, error)

type ContractCheck struct {
	App         AppID
	Version     string
	Live        *ManifestRecord // nil: the app has no manifest on this hub yet
	Publish     PublishOutcome
	NextVersion string        // "" unless a breaking change needs a major version (§2)
	Using       int           // active rules whose on or call names the app
	Report      CompatReport  // CompareContracts(live, m, rules); empty when Live is nil
	Rules       []RuleUse     // every rule a finding lists, sorted by id
}

type PublishOutcome string

const (
	PublishNew       PublishOutcome = "new"       // the version isn't stored: publishing adds it
	PublishUnchanged PublishOutcome = "unchanged" // stored, with the same contract
	PublishConflict  PublishOutcome = "conflict"  // stored with another contract: version_conflict
)

// RuleUse is a rule that a finding lists, with the map entries the findings
// name, each as its expression is written in the rule.
type RuleUse struct {
	ID      string
	On      EventAddress
	Call    ActionAddress
	Entries map[string]string
}
```

- **The publish step and the check share `CompareContracts`.** `CheckContract` builds both versions' contracts with `NewContract` and calls it with the rules that use the app, exactly as the publish step does with its previous and new version, and `TestCheckPredictsThePublish` holds the check's report and `Affected()` equal to the stored app check and the rules the publish pauses. The publish's decisions use `HoldChanges`' per-baseline compares, so a rule pinned at this app, or already paused by it, is compared from its pin or its last good version there; `koopla test` compares from the live version and still lists such a rule when it uses a changed field, as ADR-0022 §3 says. The publish step's app check is `domain.AppCheck` (the API's `AppCheck`), so `domain.ContractCheck` stays this check's name.

### 2. What the check answers

`200` with `ContractCheck` in `hub-api.schema.json`:

```json
{
  "app": "budget",
  "version": "3.1.0",
  "hub": { "name": "hub.local" },
  "live": {
    "app": "budget",
    "version": "3.0.2",
    "digest": "sha256:…",
    "…": "…"
  },
  "publish": "new",
  "nextVersion": "4.0.0",
  "using": 2,
  "report": {
    "breaking": true,
    "affected": ["invoice-to-budget"],
    "findings": [
      {
        "code": "field_removed",
        "effect": "breaking",
        "at": "/actions/add_row/input",
        "path": ["amount"],
        "reason": "removed",
        "rules": [{ "rule": "invoice-to-budget", "fields": ["amount"] }]
      }
    ]
  },
  "rules": [
    {
      "rule": "invoice-to-budget",
      "on": "invoicer.invoice.paid",
      "call": "budget.add_row",
      "map": { "amount": "$.total" }
    }
  ]
}
```

- **`live`** is ADR-0005's `ManifestSummary` of the app's current manifest, or `null`. With no live manifest there is nothing to compare and no rule can use the app (applying a rule needs both apps' manifests), so `report` is empty and `using` is 0.
- **`report`** is ADR-0020 §6's JSON form, `CompareContracts(live, m, rules)`, in its order: the same `CompatReport` and `CompatFinding` as the app check of ADR-0022 §9.
- **`publish`** says what deploying this document would do. The stored manifest with `m`'s version is compared with `m` without `transport`, as canonical JSON: equal is `unchanged`, different is `conflict`, none is `new`. `transport` is left out because its URL comes from the deploy's `KOOPLA_APP_URL` (ADR-0011 §3), which CI can't know. So `conflict` means "the contract changed and the version didn't", which is the mistake this catches.
- **`nextVersion`** is set when `report.breaking` is true and `m`'s major version isn't above the live one's: the live major plus one, `.0.0`. README §6 requires it. Whether a hub refuses a version that doesn't bump stays BORG-408's policy (ADR-0020 §2).
- **`rules`** lists every rule that some finding's `rules` names, with `on` and `call` as in rule documents, and `map` holding only the entries that those findings' `fields` name. A rule used as a whole has an empty `map`. That is all the CLI needs for "Rules this would break", and all a CI token learns about rules: the ids, ends and expressions of the rules that use its own app.
- **`hub.name`** is there because a CI or app token can't read `GET /api/v1/hub`, as in the pairing response (ADR-0016 §4).
- **Errors** are the existing ones: `401 unauthenticated`, `403 forbidden` with `scope` or `app`, `422 manifest_invalid` with the checker's problems, `not_json`. A manifest too large to compare node by node is a finding, not an error (ADR-0020 §3.5).

### 3. Who may check, and CI tokens

| Principal                                                        | May check                                |
| ---------------------------------------------------------------- | ---------------------------------------- |
| the operator                                                     | any app                                  |
| an app token with `contracts:check` or `contracts:publish`       | its own app                              |
| a CI token (`kpl_ci_`, scope `contracts:check`, bound to an app) | its own app, and nothing else on the hub |

- **`contracts:publish` is enough for an app token.** A check is a dry run of what that token may already do. So `koopla test` on a laptop works with the app token `koopla pair` saved in `.env.local`, and no second token is needed there.
- **`contracts:check` is no longer refused** by `ParseScope` (ADR-0007 §5). An operator may grant it on a pairing code too; it only allows checks.
- **Before parsing**, `Check` requires `contracts:check` or `contracts:publish`, so a token with neither can't use the hub as a free validator; the `ForbiddenError` names `contracts:check`. **After parsing**, it requires the principal to be for `m.App`.

**A CI token** is a new kind of credential, so a leaked CI secret can check contracts and do nothing else:

| Credential | Format                       | Example        | Lives         |
| ---------- | ---------------------------- | -------------- | ------------- |
| CI token   | `kpl_ci_` + 64 lowercase hex | `kpl_ci_55f1…` | until revoked |

- **`domain.TokenCI`,** with the app it belongs to and the scopes `["contracts:check"]`, always. Its principal is a new `PrincipalCI` with that app and scope. `ActsFor` is false for it: a CI token doesn't act as its app. So it can't publish, send events or heartbeats, or be the token that lets the hub call the app (ADR-0007 §7). Only `Check` names `PrincipalCI`.
- **One app per token,** because "the token's app is the resource". A monorepo with three apps holds three CI secrets, and revoking one doesn't touch the others.
- **Making one:** `POST /api/v1/tokens` (operator) with `TokenRequest` `{ "kind": "ci", "app": "budget" }`. `kind` is required and `ci` is its only value today, so another kind of token can come through the same route. An app the hub doesn't have is `404 app_not_found`. The answer is `201` with `CreatedToken`, `{ secret, token }`, like the pairing response. The secret appears only there.
- **Listing and revoking** are ADR-0007's: `GET /api/v1/tokens` lists app and CI tokens, and the `Token` resource gains `kind` (`app` or `ci`), which is additive. `DELETE /api/v1/tokens/{id}` revokes either. The Settings page lists CI tokens with no change, under their app, with their `kpl_ci_` prefix.
- **Audit:** creating one appends `token.ci_created` (`{ app, token, prefix }`) in the same `Update`, beside `token.code_created` and `token.operator_created` (ADR-0019).
- **Storage:** migration `0013_ci_tokens.sql` rebuilds `tokens` (SQLite can't alter a `CHECK`) so `kind` accepts `ci` and `app` is required exactly when `kind` is `app` or `ci`, following SQLite's documented table-rebuild steps.
- **The dashboard button** to create one is BORG-482 (§9). Until it lands, the docs give the one `curl` with the operator token.

### 4. The CLI

```text
cli/src/
├── commands/test/
│   ├── index.ts        the defineCommand: the session (§4.3)
│   ├── copy.ts         what test says, built from facts (the Designer's spec)
│   ├── errors.ts       test's own CliErrors (§5)
│   ├── token.ts        KOOPLA_TOKEN from the environment, then .env.local, and its format. Pure
│   ├── lines.ts        the check → one line per action input, action output and event payload. Pure
│   └── locations.ts    each finding → file, line and column in koopla.json (§7). Pure
├── locate.ts           moved from rules/: a pointer → line and column in a parsed YAML or JSON document
└── hub/client.ts       + check(document): POST /api/v1/manifests/check
```

Imports point inward as before: `commands/test` → `hub`, `manifest`, `locate` and the kit. `rules/` imports `locate.ts` from its new place.

#### 4.1 What it reads

Nothing is asked, so a run in CI and a run on a laptop take the same path:

| What         | Read from, first that is set                                                   | When none is                                                         |
| ------------ | ------------------------------------------------------------------------------ | -------------------------------------------------------------------- |
| The manifest | `koopla.json` in the current folder, through `manifest/file.ts`'s read path    | `E-MANIFEST-MISSING`; a YAML-only or invalid file fails as in `pair` |
| The hub      | `--hub`, `KOOPLA_HUB` in the environment, then in `.env.local` (`candidateOf`) | `http://localhost:7400`                                              |
| The token    | `KOOPLA_TOKEN` in the environment, then in `.env.local`                        | `E-TOKEN-MISSING`                                                    |

- **The manifest is `koopla.json` as it is,** the document the SDK publishes on deploy and the hub's own check compares (ADR-0011 §2). `KOOPLA_APP_URL` isn't applied: `transport` is neither compared nor part of `publish`.
- **One variable for the token.** `KOOPLA_TOKEN` holds the app token on a laptop and the CI token in CI. The format is checked before any request: `kpl_live_` or `kpl_ci_`, then 64 hex characters. Anything else, such as an operator token, is `E-TOKEN-INVALID`, naming what it looks like without printing it. `KOOPLA_OPERATOR_TOKEN` is never read: the hub's master credential doesn't belong in an app's CI. No flag takes a token (ADR-0017 §2).
- **No probe.** The check's answer tells a hub from anything else (`E-NOT-A-HUB`) and an unreachable address (`E-HUB-UNREACHABLE`, exit 3).
- **`W-PLAIN-HTTP`** is reused when the hub is `http:` and not loopback.
- **Timeout 30 s, no retry,** as the other `POST`s. A check is safe to repeat, but CI reruns a job more simply than the CLI retries.

#### 4.2 What it prints

The Designer's spec, `design/specs/cli-test.md`, sets the layout and copy of every state. The data for each part:

| Part                   | From                                                                                                                                               |
| ---------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| Header                 | `koopla.json`'s `app` and `version`, the response's `hub.name` and `using`                                                                         |
| The step's result      | `live.version`, or that the app isn't on this hub yet                                                                                              |
| One line per part      | every action's input and output and every event's payload in `koopla.json` or `live`, with the findings `at` it                                    |
| Rules this would break | `report.affected`, each with its `rules` entry: `on`, `call` and the map entries                                                                   |
| Ways to fix it         | when `report.affected` isn't empty: keep the old shape beside the new one, or release `nextVersion` and update the rules with `koopla rules apply` |
| Summary                | breaking findings, parts with no breaking finding ("passed"), the time                                                                             |

- **"Passed" counts parts,** the artboard's `✓` lines: an action's input or output or an event's payload with no breaking finding. `lines.ts` derives them from `koopla.json`, `live` and the findings, since the report lists only changes.
- **The header prints after the step returns,** because `hub.name` and `using` come from the response. The final screen is the artboard's end state; while the request runs, only the spinner shows.

#### 4.3 The session

1. Read `koopla.json`, the hub and the token (§4.1). A failure here prints only its error.
2. One step, "Fetching the live contract": `POST /api/v1/manifests/check`.
3. Print the header and the step's result, then the parts, the rules, the fixes and the summary (§4.2).
4. Return `done(result)`, or `failed(result, …)` as §5 says.

### 5. Exit codes and failures

| Outcome                                                      | Exit      | How                                                                                                      |
| ------------------------------------------------------------ | --------- | -------------------------------------------------------------------------------------------------------- |
| `report.affected` isn't empty: a rule uses a breaking change | 1         | `failed(result, { code: "E-RULES-INCOMPATIBLE", message: "4 breaking changes" })`                        |
| `publish` is `conflict`, and no rule is affected             | 1         | `failed(result, VersionConflictError)`: bump `version` in `koopla.json`, to `nextVersion` when it is set |
| breaking changes that no rule uses                           | 0         | `W-MAJOR-VERSION-NEEDED` when `nextVersion` is set                                                       |
| only safe changes, no change, or no live manifest            | 0         |                                                                                                          |
| anything that stops the command                              | 1, 2 or 3 | ADR-0006 §5                                                                                              |

- **Exit 1 is exactly the issue's rule,** plus the version conflict. A conflict would fail the deploy itself: the SDK's next `connect()` gets `version_conflict`, so CI is the place to catch it.
- **Both at once** fails with `E-RULES-INCOMPATIBLE`, and the conflict still prints as its own line and is in the result.
- **New codes:** `E-TOKEN-MISSING` (its tries: `koopla pair` on a laptop, or a CI token in CI, with the docs link), `E-TOKEN-INVALID` (a malformed token, or the hub's `401`, with "it may have been revoked" as the cause), `E-TOKEN-OTHER-APP` (`403` with `app`: the token belongs to another app than `koopla.json`'s) and `W-MAJOR-VERSION-NEEDED`.
- **Reused:** `E-RULES-INCOMPATIBLE`, `E-VERSION-CONFLICT`, `E-SCOPE-MISSING` (`403` with `scope`), `E-MANIFEST-MISSING`, `E-MANIFEST-INVALID` (also the hub's `manifest_invalid`), `E-MANIFEST-YAML`, `E-HUB-UNREACHABLE`, `E-NOT-A-HUB`, `E-HUB-ERROR` and `E-BAD-ARGUMENT`.

### 6. `--json`

`TestResult`, the `--json` result, with ADR-0006 §6's envelope:

```json
{
  "ok": false,
  "app": "budget",
  "version": "3.1.0",
  "hub": { "url": "https://hub.example.com", "name": "hub.local" },
  "live": "3.0.2",
  "publish": "new",
  "next_version": "4.0.0",
  "rules": {
    "using": 2,
    "affected": [
      {
        "rule": "invoice-to-budget",
        "on": "invoicer.invoice.paid",
        "call": "budget.add_row",
        "map": { "amount": "$.total" }
      }
    ]
  },
  "findings": [
    {
      "code": "field_removed",
      "effect": "breaking",
      "at": "/actions/add_row/input",
      "path": ["amount"],
      "reason": "removed",
      "rules": [{ "rule": "invoice-to-budget", "fields": ["amount"] }],
      "location": { "file": "koopla.json", "line": 18, "column": 9 }
    }
  ],
  "error": {
    "code": "E-RULES-INCOMPATIBLE",
    "message": "1 breaking change",
    "docs": "https://koopla.dev/docs/errors/rules-incompatible"
  },
  "warnings": [],
  "next": []
}
```

- `live` is the live version or `null`. `next_version` is `null` when no bump is needed.
- `findings` are the report's, in its order, each with the `location` §7 computes, so other CI systems can annotate without `--format github`. `location` is `null` only when `koopla.json` can't be parsed for positions, which the read path already refused.
- `rules.affected` holds the hub's `rules` entries for the affected ids only. Rules that use only safe or unused findings are named by the findings themselves.

### 7. `--format github`

**The router and the kit gain output formats,** as ADR-0006 §9 asks:

```ts
// router: a command declares the formats it supports
defineCommand({ path: ["test"], group: "contracts", formats: ["github"], … });

// kit: what a command reports for a file and line
export interface Annotation {
  readonly level: "error" | "warning" | "notice";
  // none: an error with no file, shown on the run's summary page
  readonly location?: {
    readonly file: string; // relative to the repository root (below)
    readonly line: number; // 1-based
    readonly column?: number;
  };
  readonly title: string;
  readonly message: readonly Text[]; // one item per line, joined with %0A
}
export interface Ui {
  // …
  annotate(annotation: Annotation): void; // collected; written only in the github format
}
```

- **`--format <text|github>`** is added by the router to a command that declares `formats`, and only to it, so help lists it only there and other commands get `E-UNKNOWN-FLAG`. `text` is the default. `--format github` with `--json` is `E-BAD-ARGUMENT` (exit 2): one machine format per run.
- **The rest of the output is unchanged:** the mode table of ADR-0006 §2 still decides pretty or plain, so the job log reads like a terminal.
- **Workflow commands can't be injected.** Field names, rule ids and map expressions are data, some of them from the pull request itself, and GitHub reads a workflow command from any line that starts with `::` after its leading spaces. So in the github format the kit writes `::stop-commands::<token>` first, with a random token from the `Host`, renders the run as usual, then writes `::<token>::` and the annotations at the end. This is GitHub's documented way to print untrusted text. `Host` gains `randomToken()`: `crypto.randomUUID()` in `main.ts`, fixed in the fake host.
- **Escaping:** a message escapes `%`, CR and LF as `%25`, `%0D` and `%0A`; a property value also escapes `:` and `,` as `%3A` and `%2C`. Text is plain, with ANSI and control characters removed.
- **What becomes an annotation:**

| What                                        | Level     | Where                                   |
| ------------------------------------------- | --------- | --------------------------------------- |
| a breaking finding that a rule uses         | `error`   | the finding's location (below)          |
| a breaking finding that no rule uses        | `warning` | the finding's location                  |
| `publish` is `conflict`                     | `error`   | `/version` in `koopla.json`             |
| a thrown error, or a failed outcome's error | `error`   | no file: the code as title, the message |

Safe findings are not annotated. GitHub shows at most 10 errors and 10 warnings per step; all are written, and the summary line counts all.

- **Locations** (`locations.ts`): the finding's `at` and `path` are walked through `koopla.json`, through `properties`, schema-valued `items` and local `$ref`s into `schemas`, so a change in a shared schema points at the property in `schemas` that someone would edit. Anything not in the document, such as a removed field or action, lands on its closest parent, the rule `locate.ts` already follows. `koopla.json` is re-parsed for positions with the `yaml` package's `LineCounter`, as `rules/` does.
- **`file`** is `koopla.json`'s path relative to `GITHUB_WORKSPACE` when that is set and contains it, so an app in `apps/budget/` annotates `apps/budget/koopla.json`. Otherwise it is relative to the current folder.

### 8. The GitHub workflow in the docs

`cli/README.md`, the CLI package's first README, gains "Contract tests in CI": how to make a CI token, where to put it, and the workflow:

```yaml
name: Koopla contracts
on: pull_request
jobs:
  koopla-test:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with:
          node-version: 22
      - run: npx --yes @koopla/cli test --format github
        env:
          KOOPLA_HUB: ${{ vars.KOOPLA_HUB }}
          KOOPLA_TOKEN: ${{ secrets.KOOPLA_CI_TOKEN }}
```

- **No install step:** `koopla.json` is the whole input, so the job needs neither the app's dependencies nor a build.
- **The hub must be reachable from the runner.** A hub on a laptop or a LAN isn't reachable from GitHub's hosted runners; the README says so, and points at a self-hosted runner or a hub with a public address. Exit 3 tells that apart from a failed check.
- **A test keeps it honest:** `cli/test/docs.test.ts` reads the README's `yaml` block, parses it and checks that it runs `test --format github` with `KOOPLA_TOKEN` from a secret.
- **The P3 docs site** (BORG-416) renders this on its "Contract tests" page. The package name is BORG-473's to settle, and the README follows it.
- **No published Action.** A `uses: koopla-dev/…@v1` Action is a release artifact with its own tags, which is the release pipeline's call (BORG-418). The step is one line without it.

### 9. Not in this issue

- **Drift between the code and `koopla.json`.** ADR-0011 §2 and ADR-0014 said `koopla test` would also report when `koopla.json` is behind the code, through `koopla init`'s scan. It is a second signal with its own cost: loading the TypeScript compiler and the app's dependencies in CI. It is BORG-481, blocked by this one, and both ADRs point to it.
- **A "Create CI token" button** on Settings › Pairing and tokens. It needs a Designer spec, since no artboard has one, and it uses §3's endpoint. It is BORG-482, blocked by this one.
- **The hub's compat conformance subject** is BORG-408's publish step (ADR-0022 §12), which `CheckContract` shares its comparison with.

### 10. Build order and tests

One PR, this ADR first. Tests first at every step.

1. **`spec/`:** `ContractCheck`, `ContractCheckRule`, `CompatReport` and `CompatFinding` (BORG-408 added them first, and the check reuses them), `TokenRequest`, `CreatedToken` and `Token.kind` in `hub-api.schema.json`; README §8's table; the regenerated types.
2. **`hub/internal/domain`:** `ScopeContractsCheck`, `TokenCI` and its prefix, `PrincipalCI`, the check's authorisation, and `CheckContract`. Its table tests cover no live manifest, unchanged, a conflict and a transport-only difference (`unchanged`), `nextVersion` with and without a major bump, and `rules` with only the named entries. They also run every `spec/fixtures/compat` case through it, `before` as live and `after` as `m`, and expect the fixture's findings.
3. **Store and `core`:** the migration, `Contracts.Check` on SQLite (each principal row of §3, a token for another app, a scope-less token before parsing), `Access.CreateToken` with its audit entry, and a CI token refused by `Publish`, `Heartbeat` and event intake.
4. **`httpapi`:** both routes, golden files, every body checked against the schema.
5. **CLI kit and router:** `formats` and `--format`, `annotate`, the escaping, `::stop-commands::` around the output, data containing `::error::` and newlines, and `--json --format github`.
6. **`koopla test`:** `locate.ts` moved; `token.ts`, `lines.ts` and `locations.ts` as unit tests; then `pretty`, `no-color` and `json` snapshots of every state in the Designer's spec, the artboard's failing case first, and a `github` snapshot of the failing case. The registry gains the command under "contracts".
7. **e2e:** in the quickstart, `koopla test` in an example app with no change exits 0; with a field a rule maps removed from its `koopla.json` it exits 1 and names the rule, in `--json`.
8. **Docs:** `cli/README.md` and its test; `cli/AGENTS.md`, `hub/AGENTS.md` and the root `AGENTS.md`; the ADR index; and the updates in Consequences.

## Options considered

**Where the comparison runs**

- **In the CLI, with a TypeScript or WebAssembly copy of `spec/compat`.** A second checker drifts (ADR-0010, ADR-0020), and an app or CI token can't read rules. Rejected.
- **The CLI fetches the live manifest and the rules, then asks the hub to compare.** Two requests for what one answers, and it would widen what a CI token can read. Rejected.
- **`POST /api/v1/manifests?dryRun=true`.** One handler with two behaviours, where a dropped parameter publishes. Rejected for a route of its own, as `rules/plan`.
- **`POST /api/v1/apps/{app}/contract-check`.** The app id is in the document already, and two ids could disagree. Rejected.

**Authentication**

- **The app's own token in CI.** It can publish manifests and be called, far more than CI needs. It stays allowed, for laptops, where it already is. Rejected as the CI answer.
- **The operator token in CI.** The hub's master credential in every app's repository settings. Rejected.
- **One CI token for the whole hub.** One leaked secret would reveal every app's rules. Rejected for ADR-0007's "the token's app is the resource".
- **CI tokens from a pairing code.** The exchange publishes a manifest. Rejected.
- **A CLI command that creates CI tokens.** The CLI never prints a secret (ADR-0006 §6), and a CI secret has to be copied somewhere. Rejected for the dashboard, with `curl` until its button lands.
- **A CI token as an app token with one scope.** Its principal would act for the app, so it could send heartbeats and fake presence. Rejected for `PrincipalCI`.

**What the check decides**

- **Exit 1 on any breaking change, used or not.** No rule breaks and the hub pauses nothing; README §6 asks only for a major version. Rejected for a warning with the version.
- **Exit 0 on a version conflict.** The deploy itself would fail. Rejected.
- **A conflict by digest, as `POST /api/v1/manifests` decides it.** CI can't know the deploy's `KOOPLA_APP_URL`, so every app whose `koopla.json` URL differs from production's would fail. Rejected for "the same contract apart from `transport`".
- **Compare what `koopla init` would build from the code, not `koopla.json`.** The deploy publishes `koopla.json`, so that would predict a publish that doesn't happen. Drift is its own signal (§9). Rejected.
- **Compare the rules in the working tree's `rules/`.** Rules live in their own repository and reach the hub through `rules apply`; the hub's active set is what a deploy meets. Rejected.

**Output**

- **The command prints `::error` lines itself.** ADR-0006 §9 puts formats in the kit, where escaping and injection are handled once. Rejected.
- **`--format` as a global flag.** One command uses it. Rejected for formats declared per command.
- **The Checks API instead of workflow commands.** It needs a token with `checks: write`; workflow commands need nothing. Rejected.
- **Sanitising lines that start with `::` instead of `::stop-commands::`.** GitHub trims leading spaces and wrapped lines can start with data, so every case would need its own rule. Rejected for the documented mechanism.

## Consequences

- **The hub gains** `POST /api/v1/manifests/check` (any credential the table in §3 allows) and `POST /api/v1/tokens` (operator), `core.Contracts`, `domain.CheckContract`, CI tokens and a migration. `GET /api/v1/tokens` lists CI tokens, and the Settings page shows them with no change.
- **ADRs updated in the build PR:**
  - ADR-0007: §1 and §2 gain the CI token, §5 accepts `contracts:check`, §9 gains both routes, §10 the migration, and the "kept for P2's CI tokens" line points here.
  - ADR-0006: §3.2 gains `annotate`, §4 gains `formats` and `Host.randomToken`, and §9's `--format github` sentence points here.
  - ADR-0011 §2 and ADR-0014's Consequences: drift points to its own issue (§9).
  - ADR-0020 §8's BORG-409 bullet points here.
- **Public API from P3:** `TestResult`, the four new codes, `--format github` and `TokenRequest`.
- **Accepted risks:**
  - The check is advice. A rule applied, or a version published, between the test and the deploy isn't in it. BORG-408's publish step is the gate that holds.
  - A difference only in `transport` under the same version passes, and still conflicts at deploy if the deployed URL differs from the stored one.
  - CI needs a hub its runner can reach.
  - A monorepo holds one CI secret per app.
  - GitHub shows only the first 10 error and 10 warning annotations of a step.
- **The Designer's spec covers** every state: no live manifest, no change, safe changes only, unused breaking changes with `W-MAJOR-VERSION-NEEDED`, a version conflict, the artboard's failing case, collapsed unchanged parts for a large manifest, each error, and the github format. It adds these to "Known issues in the canvas":
  - `npx koopla rules update --app budget` isn't a command; the fix names `koopla rules apply`.
  - The board lists output changes under "Rules this would break", but no rule reads an action's output (ADR-0020 §5), so they are breaking and unused.
  - `✓ add_row input matches` and `✕ add_row input.category now required` contradict each other.
  - Settings' "CI contract tests" token row: a CI token is listed under its app.

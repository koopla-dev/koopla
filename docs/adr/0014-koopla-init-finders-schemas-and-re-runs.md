# ADR-0014: koopla init: finders, schemas from TypeScript types and safe re-runs

- **Status:** Accepted
- **Date:** 2026-12-06
- **Issue:** BORG-400

## Context

BORG-400 builds `koopla init`, which makes an existing app Koopla-ready. It detects the framework and package manager, finds routes and server actions and asks which ones other apps may call, finds events and asks the user to confirm them, builds JSON Schemas from TypeScript types, writes `koopla.json` and `AGENTS.md`, adds `@koopla/sdk` and prints the next steps. It is done when running it twice is safe and shows a diff instead of overwriting, and when it matches the "koopla init" session on the CLI page (`design/source/CliInit.dc.html`).

**What is already fixed elsewhere:**

- **[ADR-0006](0006-cli-structure-output-kit-and-errors.md)** decides how the command prints, asks and fails. `init` is one `defineCommand`. It prints only through the kit's blocks and asks only through `ui.choose`, `ui.confirm` and `ui.input`, each answerable by a flag. It loads the TypeScript compiler inside `run`, and its errors live in `commands/init/errors.ts`. ADR-0006 also planned a `manifest/` folder beside `commands/`.
- **[ADR-0011 §2](0011-js-sdk-public-api.md#2-schemas-types-at-build-time-the-contract-in-kooplajson-parsers-in-code)** makes `koopla.json` the one contract, kept in git. Building schemas from types is init's job, done at build time with the TypeScript compiler, and it includes output schemas. On connect, the action and event names the code declares must equal the ones in `koopla.json`.
- **Spec §2 to §6** fix the manifest. Every `$ref` points into `#/schemas/`, `$id` and `$schema` are not allowed, inputs are objects, and a breaking change bumps the major version.
- **[ADR-0005](0005-hub-core-storage-and-registry-api.md)** answers `409 version_conflict` when the same version is published with a different document.

This ADR decides what those leave open:

- how the code that finds actions and events plugs in for each framework
- how a TypeScript type becomes a JSON Schema, and what happens when it can't
- how a second run merges into the files the first run wrote

## Decision

### 1. Layout

```text
cli/src/
├── commands/init/
│   ├── index.ts        the defineCommand: the session (§7). It asks, prints and calls manifest/ in order
│   ├── errors.ts       init's CliErrors (§8)
│   ├── agents-md.ts    the managed block in AGENTS.md (§6)
│   └── install.ts      the package manager's add command, run through Host.exec
└── manifest/           turns an app's code into koopla.json. No Ui, no prompts, no process. BORG-481 reuses it
    ├── index.ts        the public API: the only file that other folders import
    ├── project.ts      package.json, lockfile and tsconfig → Project (§2)
    ├── program.ts      the only file that loads typescript at run time (§3)
    ├── finders/        one Finder per framework or library, and the registry (§2)
    ├── schema.ts       ts.Type → JSON Schema, and the gaps (§4)
    ├── merge.ts        generated entries × koopla.json → document and plan. Pure; imports no TypeScript (§5)
    └── file.ts         reads and checks koopla.json, and writes it atomically
```

- **Imports point inward:** `commands/init` → `manifest` → `@koopla/spec/validate`. `manifest/` may import the kit's codes and error classes, never `Ui`.
- **`typescript` becomes a runtime dependency** of `@koopla/cli`, pinned to the repo's exact version. `program.ts` loads it with `await import()` and hands it to the finders and the builder in the `Scan`. Every other file imports it with `import type`. An ESLint `no-restricted-imports` rule with `allowTypeImports` enforces this, so `koopla --help` never loads the compiler.
- **`@koopla/spec` moves to `dependencies`,** because init checks manifests at run time.
- **Conformance:** the CLI's `manifest` subject switches from the spec's checker to `file.ts`'s read path, and `TODO(BORG-400)` in `cli/test/conformance/conformance.test.ts` goes ([ADR-0004 §5](0004-conformance-fixtures-checker-and-runner.md#5-who-runs-the-suite)).

> Python projects (FastAPI and Flask) add detection from `pyproject.toml` and `requirements*.txt`, a scan that runs in the app's own Python (`cli/python/koopla_scan`), and `uv add`, `poetry add` or `pdm add`. Everything after the scan stays as this ADR decides ([ADR-0033 §12](0033-python-sdk-api-schemas-transports-packaging-and-init.md#12-koopla-init-for-python-projects)).

### 2. Finders: how frameworks plug in

A **finder** knows one framework or library. It finds candidate actions or events in the app's code, and says where each one's types are. It never builds a schema and never asks anything.

```ts
// manifest/finders/finder.ts
export interface Finder {
  readonly id: string; // "next-routes"
  applies(project: Project): boolean; // reads package.json and files only, before TypeScript loads
  find(scan: Scan): Promise<readonly Candidate[]>;
}

export interface Scan {
  readonly project: Project;
  readonly ts: typeof import("typescript");
  readonly program: Program;
  readonly checker: TypeChecker;
  readonly files: readonly SourceFile[]; // the app's own files, in path order: no node_modules, no .d.ts
}

export type Candidate = ActionCandidate | EventCandidate;
export interface ActionCandidate {
  readonly kind: "action";
  readonly name: string; // matches the spec's actionName: refund_order
  readonly origin: Origin;
  readonly suggested: boolean; // chosen by default on a first run (§5)
  readonly idempotent?: true; // GET routes
  readonly input: TypeSource;
  readonly output: TypeSource;
}
export interface EventCandidate {
  readonly kind: "event";
  readonly name: string; // matches the spec's eventName: order.paid
  readonly origin: Origin;
  readonly suggested: boolean;
  readonly payload: TypeSource;
}
export interface Origin {
  readonly kind: "sdk" | "route" | "server-action" | "db-write";
  readonly label: string; // "POST /api/orders/[id]/refund", "server action"
  readonly file: string; // relative to the app root, with "/"
  readonly line: number;
}
export type TypeSource =
  | { readonly kind: "type"; readonly type: Type; readonly node: Node }
  | { readonly kind: "object"; readonly properties: readonly PropertySource[] } // path params + body
  | {
      readonly kind: "missing";
      readonly reason: GapReason;
      readonly node: Node;
    }; // e.g. an untyped request body
```

`Project` holds the app root, the parsed `package.json`, the package manager, the language, the tsconfig path and the frameworks found, each with an id, a display name, a version and a detail (`Next.js` `15.2.4` `app router`). It is read without TypeScript, so the "Detected" line prints before the compiler loads.

**The registry** (`finders/index.ts`) lists every finder in precedence order. P1 ships these five:

| Finder                | Applies when                                           | Finds                                                                                                                                                                                                                                               | Input                                                                                                                                                                                                            | Output or payload                                                                 |
| --------------------- | ------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------- |
| `sdk`                 | `@koopla/sdk` is a dependency                          | `app.action(name, S, handler)` and `app.event(name, S)` on a value whose type is the SDK's `App`                                                                                                                                                    | `S`'s Standard Schema input type, `S["~standard"]["types"]["input"]`                                                                                                                                             | the handler's awaited return type; for events, `S`'s output type                  |
| `next-routes`         | `next` is a dependency and `app/` or `src/app/` exists | `GET`, `POST`, `PUT`, `PATCH` and `DELETE` exported from `app/**/route.ts`                                                                                                                                                                          | path params (`[id]` is a string, `[...slug]` a string array, or the declared `params` type), merged with the body's type: the binding of `await request.json()`, typed by an annotation, an `as` or a parse call | the argument types of `NextResponse.json(x)` and `Response.json(x)`, as one union |
| `next-server-actions` | as `next-routes`                                       | exported async functions in `"use server"` modules                                                                                                                                                                                                  | one object parameter is the input; several parameters become one object with a property per parameter                                                                                                            | the awaited return type                                                           |
| `express`             | `express` is a dependency                              | `get`, `post`, `put`, `patch` and `delete` on an app or router, known by its types or, without `@types/express`, by how it was made (`express()`, `Router()`), with the prefix from `use(prefix, router)` when the router is an imported identifier | `:param`s as strings, merged with `req.body`'s type, from `Request<P, Res, Body>` or an annotated binding                                                                                                        | the argument types of `res.json(x)`, or `Res`                                     |
| `drizzle`             | `drizzle-orm` is a dependency                          | `insert(t)`, `update(t).set(…)` and `delete(t)` on a Drizzle database, inside webhook handlers or anywhere else                                                                                                                                     | none                                                                                                                                                                                                             | `t.$inferSelect`                                                                  |

- **Names are derived, never asked.** For routes: a `GET` on a collection is `list_<plural>`, a `GET` on an item is `get_<singular>`, a `POST` on a collection is `create_<singular>`, `PUT` or `PATCH` on an item is `update_<singular>` and `DELETE` on an item is `delete_<singular>`. A `POST` to `/<plural>/[id]/<verb>` is `<verb>_<singular>`. Server actions use the function's name in snake_case. Database writes are `<singular>.created`, `.updated` or `.deleted`. An update that sets `status` to a string literal is `<singular>.<literal>`, so `set({ status: "paid" })` on `orders` is `order.paid`.
- **Duplicates.** When two candidates of the same kind share a name, the one from the earlier finder in the registry wins. So an `app.action("refund_order", …)` replaces the route that suggested `refund_order`. Inside one finder, later candidates in path order get `_2`, `_3` and so on. Database writes are the exception: every write of the same kind to the same table is one event, `refund.created`, found at the first write in path order, because they all report the same change.
- **SDK calls init can't read yet** (BORG-503). While `@koopla/sdk` isn't a dependency or isn't installed, the `sdk` finder can't read `app.action` and `app.event`. `sdk-unread.ts` then finds them by syntax, on a value made by a `koopla(…)` imported from `@koopla/sdk`, and returns them as `Found.unread`: named, never offered, since their schemas need the SDK's types. Their `koopla.json` entries count as found, so they aren't stale. Init words them as `W-SDK-UNRESOLVED` ([`cli-init.md`](../../design/specs/cli-init.md) §1.1).
- **The SDK's own endpoint is not a candidate:** the route that exports `app.fetch`, and the Express route mounted with `expressHandler`.
- **Webhook routes are not actions:** a route with a `webhook` or `webhooks` path segment, or one that reads its body with `request.text()` or `request.arrayBuffer()` to check a signature. Another service calls them with its own payload, so they aren't a contract other apps could call. Their database writes are still events.
- **`suggested`** is each finder's guess for a first run. The Designer's spec sets the rule; the artboard leaves `list_products` out. SDK declarations are always suggested.
- **Adding a framework** means one finder file, a registry entry, a fixture app and its snapshots. Nothing else changes. The Next.js pages router, Prisma and Supabase come later this way.

### 3. The TypeScript program

- `program.ts` reads the app's `tsconfig.json`, following `extends`, with the CLI's pinned TypeScript, and ignores compiler options that version doesn't know. With no tsconfig, it builds a program with `allowJs` over the app's files. That mostly gives gaps, and init still works.
- **Type errors in the app don't stop init.** It uses whatever the checker resolves, and anything unresolved becomes a gap (§4).
- The program is built once, and the finders and the builder share its checker. Building the program is synchronous. Finders run file by file and `await` between files, so the spinner keeps turning while types are resolved.

### 4. JSON Schema from TypeScript types

`schema.ts` walks the checker's `ts.Type` for each `TypeSource` and writes JSON Schema 2020-12 within spec §5's rules.

| TypeScript                                                            | JSON Schema                                                                                                                                                                                                                                                                                                               |
| --------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `string`, `number`, `boolean`, `null`                                 | `{ "type": … }`                                                                                                                                                                                                                                                                                                           |
| a literal; a union of literals                                        | `{ "const": … }`; `{ "enum": […] }`                                                                                                                                                                                                                                                                                       |
| a union of primitives; any other union                                | `{ "type": […] }`; `{ "anyOf": […] }`. Members are sorted, so the order never depends on the checker                                                                                                                                                                                                                      |
| an optional property, or `T \| undefined` on a property               | the property is left out of `required`                                                                                                                                                                                                                                                                                    |
| an array; a tuple                                                     | `items`; `prefixItems` with `minItems` and `maxItems`                                                                                                                                                                                                                                                                     |
| an object type: interface, type literal, intersection, class instance | `"type": "object"`, `properties` in declaration order and `required`. `additionalProperties` is left open, so adding an output field stays safe (spec §6). Function-valued properties are left out, as `JSON.stringify` does                                                                                              |
| an index signature or `Record<string, T>`                             | `additionalProperties: T`                                                                                                                                                                                                                                                                                                 |
| a type with `toJSON()`                                                | the schema of what `toJSON()` returns. `Date` is `{ "type": "string", "format": "date-time" }`                                                                                                                                                                                                                            |
| a TypeScript `enum`                                                   | `enum` of its values                                                                                                                                                                                                                                                                                                      |
| a named, non-generic type: interface, type alias, class or enum       | an entry in `schemas` under its name, referenced as `#/schemas/Name`. Only types declared in the app's own files get an entry; library types, such as Drizzle's `$inferSelect`, are inlined. When two declarations share a name, both are inlined, so no name depends on another file. Generic instantiations are inlined |
| `Promise<T>` or `NextResponse<T>` as an output; `void` as an output   | `T`; `{ "type": "null" }`, since the SDK sends `undefined` as `null` (ADR-0011 §1)                                                                                                                                                                                                                                        |
| a doc comment                                                         | `description`                                                                                                                                                                                                                                                                                                             |

**A gap is any type init can't describe:** `any`, `unknown`, `bigint`, `symbol`, `never`, a function, `Map` or `Set`, recursion through an anonymous type, or a `TypeSource` the finder marked `missing`, such as `await request.json()` with no type.

- **The builder never fails on a type.** It returns the schema and a list of gaps. Each gap has `at` (an RFC 6901 pointer into `koopla.json`), a reason and the source file and line.
- **At a gap it writes `{}`,** which accepts any value. At the root of an action's input it writes `{ "type": "object" }`, because spec §5 requires inputs to be objects.
- **Each gap is a `W-SCHEMA-ANY` warning** with its `at`, its reason and its source line. The copy says how to fix it: type the value in code, or edit `koopla.json`. The run goes on.
- **No guessing.** The artboard and the style guide say "set to string for now". A guessed type would reject real calls with `-32602` until someone fixes it. `{}` accepts what the code accepts today, which is what `W-SCHEMA-ANY`'s catalogue summary already says. The Designer's spec updates the copy, and adds the change to "Known issues in the canvas".
- **Output is deterministic.** The same program always builds the same bytes, so a re-run with no code change finds nothing to change (§5).

### 5. Re-runs: merge, plan and confirm

A re-run starts from the `koopla.json` already there, whether init wrote it or a person did. It is checked first. A file that isn't JSON, or that fails the spec's checker, stops init with `E-MANIFEST-INVALID`, carrying the checker's problems unchanged (ADR-0006 §5). Init never merges into a document it can't read. No state file is kept: the existing `koopla.json` and the code are the only inputs.

**What the questions offer, and what they choose by default.** Candidates from the finders and entries already in `koopla.json` are offered together. Each is labelled with its origin, or as only in `koopla.json`.

| Offered item                                                  | Chosen by default                                             |
| ------------------------------------------------------------- | ------------------------------------------------------------- |
| An entry already in `koopla.json` that a finder found         | yes                                                           |
| An entry in `koopla.json` that no finder found (**stale**)    | no. Under `--yes`, yes                                        |
| An entry in `koopla.json`, when the scan found nothing at all | yes                                                           |
| A candidate declared with `app.action` or `app.event`         | yes                                                           |
| Any other candidate                                           | its `suggested` on a first run; no later. Never under `--yes` |

- So `koopla init --yes` never removes an entry and never adds an endpoint the code hasn't declared, on a first run too: it takes no suggestion, and its choose lists what it leaves out, as the question shows it (BORG-502). Interactive, a first run still chooses the suggestions. Unchoosing an existing entry, or leaving it out of `--actions`, removes it. A question whose items don't all default to chosen must be a `choose`, because `--yes` answers every confirm with yes. On a first run every found event is suggested, so the artboard's list with a confirm stays; under `--yes` an event the SDK doesn't declare makes it a choose.
- **A stale entry** is an action or event in `koopla.json` that no finder traces back to the code: its route was deleted or its `app.action` removed. The app declares something it may not serve, so it is offered unchosen with the detail `only in koopla.json`, and the plan removes it as `- refund_order  action · no code found`. A finder can miss code that exists, so the plan's confirm decides, and choosing the entry keeps it.
- **`--yes` is the one exception to "the default".** It answers every other question with its default, but it never removes an entry, so it keeps each stale entry. The command reads `ctx.yes` for this one case (ADR-0006 §4). `--actions` and `--events` decide as usual.
- **A scan that finds nothing at all** means init can't read this app's code, not that every entry is stale. Then no entry counts as stale, every entry is chosen, and nothing is warned about, so Enter can't empty a hand-written `koopla.json`.
- When the written `koopla.json` keeps a stale entry, init warns with `W-MANIFEST-STALE`, one line per entry. A dry run warns about the entries its plan keeps.
- When the code declares anything through the SDK and the final names differ from what it declares, init warns with `W-MANIFEST-MISMATCH`. That is the check `connect()` would fail on (ADR-0011 §2). Stale entries are left out of it: `W-MANIFEST-STALE` already names them.
- **Found counts the choices.** Its line counts every action the question offers, by origin, stale entries included as `only in koopla.json`, so its total always equals the number of choices (spec cli-init §1).

**Who owns each part of `koopla.json`:**

| Part                                                                                                                                                                     | First run                                                  | Later runs                                                                           |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| `koopla`, `app`, `version`, `transport`                                                                                                                                  | from the project (§7)                                      | the file's, never changed                                                            |
| an action's `description`, `idempotent` and `timeoutMs`; an event's `description`                                                                                        | from the code: the doc comment, and `idempotent` for `GET` | the file's                                                                           |
| schema shape: `type`, `properties`, `required`, `items`, `prefixItems`, `minItems` and `maxItems` of tuples, `additionalProperties`, `enum`, `const`, `anyOf` and `$ref` | the code's                                                 | the code's                                                                           |
| every other schema keyword: `description`, `format`, `pattern`, `minimum` and the rest                                                                                   | the code's, where it sets them                             | the file's where present, otherwise the code's                                       |
| a schema at a gap                                                                                                                                                        | `{}`                                                       | the file's, whole                                                                    |
| an entry no finder found, but chosen                                                                                                                                     | n/a                                                        | the file's, unchanged                                                                |
| entries in `schemas`                                                                                                                                                     | one per named type                                         | one per named type. File entries that nothing references after the merge are removed |

The merge goes down both schemas together. Properties are matched by name, and `prefixItems` and `anyOf` members by position. So the edits that the artboard tells people to make survive every run, such as a filled gap or an added `format` or `description`. Changing a type in code still reaches `koopla.json`.

**Showing the diff:**

- **A first run** has no file to compare against. It writes `koopla.json` without a plan, as the artboard shows.
- **A later run** shows the plan through `ui.plan`: `+`, `~` and `-` for each action, event and shared schema, with a detail saying what changed. If nothing changed, it says so, and writes nothing.
- **When there are changes,** it asks `confirm` (default yes, answered by `--yes`) and writes only on yes. `--dry-run` prints the plan and writes nothing.
- **"Nothing changed" compares parsed values, not bytes,** so reformatting by Prettier doesn't count.
- **Writing keeps the file's indentation, line endings and key order,** and new keys go at the end. The write is atomic: a temp file in the same folder, then a rename, so Ctrl-C never leaves half a file.
- **Re-running is a fixed point:** with the same code and the same answers, the second run finds no changes. Formally, `merge(g, merge(g, f))` equals `merge(g, f)`, and a test checks this on every merge fixture.
- **`version` is never bumped.** Init can't tell which version a hub already has, and the classifier for spec §6 comes in P2. When the plan has changes, `W-VERSION-UNCHANGED` says to bump `version` if this one was already published, by a major version for a breaking change. Otherwise the next publish gets `version_conflict`.

### 6. AGENTS.md

Init owns one marked block, and never the file:

```md
<!-- koopla:begin -->

…the block…

<!-- koopla:end -->
```

| AGENTS.md                               | Init                                                       |
| --------------------------------------- | ---------------------------------------------------------- |
| doesn't exist                           | creates it with the block                                  |
| exists, without the markers             | appends the block after one blank line                     |
| has exactly one pair of markers         | replaces what is between them, if it differs               |
| anything else: one marker, or two pairs | leaves the file alone and warns with `W-AGENTS-MD-MARKERS` |

- **The block depends only on the CLI version and the frameworks found,** never on app data. So a re-run changes it only when a new CLI changes the text, and the plan shows that.
- **The Designer's spec writes the copy.** It must cover these points:
  - `koopla.json` is the contract other apps rely on.
  - Each action is served with `app.action`, and each event is published with `app.publish`, mounted as ADR-0011 §5 shows for the framework.
  - After adding an endpoint or changing a handler's types, declare it through the SDK and run `npx koopla init --yes`.
  - Fix a `W-SCHEMA-ANY` by typing the value in code or by editing `koopla.json`.
  - Bump `version` when the contract changes, by a major version for a breaking change.
- **CLAUDE.md is never edited.** If one exists without `@AGENTS.md`, init adds a note that Claude Code won't read the block.

### 7. The session, flags and effects

The session follows the artboard:

1. Detect the project.
2. Scan.
3. Choose the actions.
4. Confirm or choose the events.
5. Build the schemas, and warn about each gap.
6. On a later run, show the plan and confirm.
7. Write `koopla.json`.
8. Write `AGENTS.md`.
9. Add the SDK.
10. Show the Next block.

Every question comes before the first write. Ctrl-C before step 7 leaves nothing behind.

- **The first run takes values from the project.**
  - `app` is `package.json`'s `name` without its scope, made to fit the spec's app id. When it can't fit, `ui.input` asks for it, answered by `--app`.
  - `version` is `package.json`'s `version` when it is valid semver, and `0.1.0` otherwise.
  - `transport` is `{ "kind": "http", "url": … }`, at the mount path ADR-0011 §5 uses. For Next.js that is `http://localhost:<port>/api/koopla`, and for Express `http://localhost:<port>/koopla`. The port comes from the dev script's `-p` or `--port`, or a literal in `listen()`, and is `3000` otherwise. Production sets `KOOPLA_APP_URL`.
- **The flags:**
  - `--actions <names>` answers the actions question
  - `--events <names>` answers the events question when it is a `choose`
  - `--app <id>` gives the app id when it can't be derived
  - `--dry-run` prints the plan and writes nothing
  - `--no-install` skips adding the SDK and puts the add command in the Next block

  The Designer may rename them in the spec, before the build.

- **The package manager** comes from `package.json`'s `packageManager`. Without it, init looks for a lockfile, walking up to the workspace root: `pnpm-lock.yaml`, `bun.lock`, `yarn.lock` or `package-lock.json`. With none, it uses npm.
- **Adding the SDK** is skipped when `@koopla/sdk` is already a dependency. Otherwise init runs `<pm> add @koopla/sdk` (`npm install` for npm) in the app root and captures its output. A non-zero exit is `E-INSTALL-FAILED`, after the files are written, with the command to run by hand.
- **`Host` and `Context` gain `exec`.** It is the only effect tests can't do for real. `main.ts` implements it with `node:child_process`, and the fake host scripts its results. ADR-0006 §4 is updated in this PR. Files are read and written with `node:fs` relative to `ctx.cwd`, so tests run against fixture apps copied to a temp folder.

```ts
readonly exec: (
  command: string,
  args: readonly string[],
  options: { readonly cwd: string; readonly signal: AbortSignal },
) => Promise<{ readonly exitCode: number; readonly output: string }>;
```

- **`InitResult`,** the `--json` result, holds:
  - `app` and `version`
  - `frameworks`
  - `package_manager`
  - `files`: `koopla.json` and `AGENTS.md`, each `created`, `updated` or `unchanged`
  - `changes`: the plan items, with `kind`, `name` and `change`
  - `counts`
  - `sdk`: `added`, `present` or `skipped`

  Gaps are reported in `warnings`, as ADR-0006 §6 sets.

### 8. Errors and warnings

| Code                      | Exit | When                                                                                                                  |
| ------------------------- | ---- | --------------------------------------------------------------------------------------------------------------------- |
| `E-NO-PACKAGE-JSON`       | 1    | There is no `package.json` in the current folder. Init runs in the app's root                                         |
| `E-FRAMEWORK-UNSUPPORTED` | 1    | No `koopla.json` exists and neither `next-routes` nor `express` applies. The `why` lists what is supported            |
| `E-MANIFEST-INVALID`      | 1    | The existing `koopla.json` isn't JSON or fails the spec's checker. `details.problems` are unchanged                   |
| `E-MANIFEST-YAML`         | 1    | `koopla.yaml` exists and `koopla.json` doesn't. YAML isn't read (ADR-0011 §3), and init won't write a second document |
| `E-INSTALL-FAILED`        | 1    | The package manager exited non-zero                                                                                   |
| `W-SCHEMA-ANY`            | n/a  | A schema has a gap that still holds `{}` (§4). A gap the user has filled is not warned about again                    |
| `W-MANIFEST-MISMATCH`     | n/a  | The names differ from what the code declares through the SDK (§5)                                                     |
| `W-MANIFEST-STALE`        | n/a  | The written `koopla.json` keeps an action or event no finder traces to the code (§5)                                  |
| `W-VERSION-UNCHANGED`     | n/a  | `koopla.json` changed and `version` didn't (§5)                                                                       |
| `W-AGENTS-MD-MARKERS`     | n/a  | AGENTS.md's markers are broken, so it was left alone (§6)                                                             |

Each code gets its catalogue row, its class and its snapshots in the build PR, as ADR-0006 §5 requires.

### 9. Tests

Tests come first, as for every package.

| Test          | Covers                                                                                                                                                                                                                                                                                                                              |
| ------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `merge`       | Plain JSON, table-driven. Each ownership row of §5, gaps filled and unfilled, removals, unreferenced `schemas`, indentation, line endings and key order, and the fixed point on every case                                                                                                                                          |
| `schema`      | One fixture type per row of §4, and each kind of gap with its `at`. Every built document passes `checkManifest`                                                                                                                                                                                                                     |
| finders       | Fixture apps in `cli/test/fixtures/apps/`, with real types from `next`, `express`, `@types/express`, `drizzle-orm` and `@koopla/sdk` as dev dependencies. Names, origins, duplicates, the SDK's own endpoint left out                                                                                                               |
| `project`     | Each package manager signal, the frameworks, the app id and version rules                                                                                                                                                                                                                                                           |
| `agents-md`   | Each row of §6                                                                                                                                                                                                                                                                                                                      |
| command       | `pretty`, `no-color` and `json` snapshots of the artboard's session, run on a `next-shop` fixture that reproduces it: four candidates, two events and the gap at `refund_order.input.reason`. Also a second run with no change, a second run after a code change (the diff), `--dry-run`, `--yes` with no TTY, and each error of §8 |
| `conformance` | The manifest subject is `file.ts`'s read path (§1)                                                                                                                                                                                                                                                                                  |

## Options considered

**Building schemas**

- **ts-json-schema-generator or typescript-json-schema.** Both start from named types, not from the type of an expression, such as a handler's return type, a parse call's result or `z.infer`. They write `definitions`, `$schema` and `$id`, which spec §5 forbids. They also handle `any` their own way, by failing or by writing `{}` silently. We would post-process their output and still need our own gaps. Rejected: a walker over the checker's types is a few hundred lines that we control.
- **Using the app's own TypeScript.** The compiler API differs between versions, and TypeScript 7's native compiler has no JavaScript API. Rejected for a pinned TypeScript 6.
- **Running the app's code to read its schemas,** for example Zod's `toJSONSchema`. That would import app modules, with their side effects, environment and database connections. It only works for actions declared through the SDK, and it can't see outputs. Rejected. It could later add refinements such as `.email()` for SDK-declared inputs.
- **Guessing `string` for an unknown type, as the artboard does.** Rejected (§4).

**Re-runs**

- **Code owns every schema,** so each run regenerates and overwrites. Simplest, but every run would undo the edits the artboard asks for ("edit it in koopla.json"). Rejected.
- **The file owns every existing entry,** so init only adds new ones. Type changes in code would never reach `koopla.json`, so the diff could never show drift. Rejected.
- **A state file holding the last output, as the base for a three-way merge.** It tells hand edits from code changes exactly. But it is a second file to keep in git and in sync, and a deleted or stale state file needs two-way rules anyway. Rejected: ownership by keyword handles the edits people make, with one file.
- **Bumping `version` automatically.** Init can't tell what a hub already has, and without P2's classifier every change would have to count as major. Rejected for `W-VERSION-UNCHANGED`.

**Other**

- **Scanning in a worker thread,** so the spinner turns while the program is built. TypeScript's types can't cross threads, so the scan, the questions and the build would have to talk through messages. Rejected until scans take seconds on real apps.
- **Owning all of AGENTS.md.** Apps often have their own. Rejected for a marked block.
- **Generating the glue code,** a `lib/koopla.ts` with the `app.action` calls. That isn't in the issue's scope, and the AGENTS.md block tells the coding tool how. It can be its own issue.

## Consequences

- **`@koopla/cli` gains runtime dependencies:** `typescript`, which only init loads, and `@koopla/spec`. Its dev dependencies gain `next`, `express`, `@types/express`, `drizzle-orm` and `@koopla/sdk`, for the fixture apps.
- **`Host` and `Context` gain `exec`,** and ADR-0006 §4 says so.
- **The app can't connect until it is wired.** After the first run, `koopla.json` lists actions and events that the code doesn't declare yet, so `connect()` fails with `ManifestMismatchError` until each is wired (ADR-0011 §2). The AGENTS.md block and the Next block lead there.
- **Copy changes on two artboards.** "set to string for now" changes on the init and style guide artboards, and the Designer's spec lists it under "Known issues in the canvas".
- **`@koopla/sdk` isn't on npm until P3.** Until then, adding it fails outside this repo; `--no-install` skips that step.
- **BORG-481 reuses `manifest/`:** scan, build, and merge as a plan without writing, with `--yes`'s choices, so `koopla test` reports drift in CI as `W-MANIFEST-DRIFT` ([ADR-0021 §11](0021-koopla-test-the-check-endpoint-ci-tokens-and-output.md#11-drift-kooplajson-behind-the-code-borg-481)). Drift is exactly what `koopla init --yes` would change in `koopla.json`.
- **New frameworks and ORMs are new finders,** with no change anywhere else.

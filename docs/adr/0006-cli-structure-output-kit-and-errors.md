# ADR-0006: CLI structure, output kit and errors

- **Status:** Accepted
- **Date:** 2026-12-06
- **Issue:** BORG-399

## Context

Every `koopla` command prints the same way, so the CLI needs that built once, before the first real command, `koopla init` (BORG-400), lands. Two artboards set the target:

- **CLI style guide** (`design/source/CliStyle.dc.html`): one meaning per symbol, a 16-colour palette, results on stdout and progress on stderr, exit codes 0 to 3, no prompts without a TTY, `--yes` and `--json` everywhere, and one result shown three ways: in a terminal, as `--json` and with `NO_COLOR`.
- **koopla --help and errors** (`design/source/CliHelp.dc.html`): help grouped by job, "did you mean" for typos, and errors in three parts (what happened, why, what to try) with a stable code and a docs link.

The Designer's output spec on BORG-399 sets the values: glyphs and their plain words, colours per role, indents, spacing, wrapping and copy. The build PR commits it as `cli/OUTPUT.md`. This ADR sets the structure that holds those values, so each one lives in one place and every command gets it for free.

Today `cli/` has `src/cli.ts` with a synchronous `run(args, version, io)`, and `src/main.ts`, the only file that touches `process`. That split stays.

## Decision

### 1. Package layout

```text
cli/
├── OUTPUT.md        the Designer's output spec: the values the kit implements
└── src/
    ├── main.ts      the only file that touches process: builds the Host, signals, exit code
    ├── host.ts      Host: what main.ts hands to run(), and what tests fake (§4)
    ├── cli.ts       run(): global flags, modes, routing, rendering the outcome or error
    ├── kit/         the output kit. Knows nothing about commands or the hub.
    │   ├── index.ts     its public API: the only kit file other folders import
    │   ├── text.ts      Text, spans, roles and the format helpers (§3.1). Imports nothing.
    │   ├── symbols.ts   the symbol table: glyph, colour, plain word
    │   ├── style.ts     the SGR codes, and which role uses which
    │   ├── codes.ts     ExitCode and the catalogue of error and warning codes (§5)
    │   ├── errors.ts    CliError and the errors the kit and router throw
    │   ├── mode.ts      each stream's mode, and whether the run is interactive (§2)
    │   ├── render.ts    Text to a string: width, alignment, dropping details, wrapping, escaping
    │   ├── blocks.ts    the blocks of OUTPUT.md §9, each rendered in every mode
    │   ├── ui.ts        the Ui every command prints and asks through (§3.2)
    │   ├── spinner.ts
    │   ├── prompt.ts    confirm, input and choose on node:readline (§3.3)
    │   ├── runner.ts    how koopla was launched: npx koopla or koopla (§3.1)
    │   └── envelope.ts  the --json object (§6)
    ├── router/      defineCommand, routing, did-you-mean and help (§4)
    └── commands/
        ├── index.ts     the registry: every command, in help order
        └── <name>.ts    one module per command, from BORG-400 on
```

Imports point inward: `main` → `cli` → `router` and `commands` → `kit`. `router` never imports `commands`; `cli.ts` passes it the registry. Later folders such as `hub/` (the hub client, BORG-401) and `manifest/` (BORG-400) sit beside `commands/` and may use the kit.

### 2. Modes

**Each output stream has its own mode**, because stdout carries results and stderr carries progress, prompts and errors, and either can be piped on its own. For each stream, the first matching row wins:

| Condition                                                 | Mode                                        |
| --------------------------------------------------------- | ------------------------------------------- |
| `--json`                                                  | `json`: the object on stdout, stderr silent |
| `--no-color`, or `NO_COLOR` set and not empty             | `plain`                                     |
| `FORCE_COLOR` set and not `0`, and the stream isn't a TTY | `pretty`, not live                          |
| the stream isn't a TTY, or `TERM=dumb`                    | `plain`                                     |
| otherwise                                                 | `pretty`, live                              |

- **pretty**: symbols, colour and alignment. Laid out for 80 columns: when live, the terminal's width capped at 100; otherwise 80.
- **live** means the kit may rewrite the line: animate a spinner, redraw a prompt. A forced-colour log gets colour but no animation.
- **plain**: words instead of symbols, no colour, no spinner. Nothing is wrapped, shortened or dropped, so one record stays one line in a log.
- **json**: one object on stdout when the command ends (§6). Nothing else on either stream.
- **Glyphs need UTF-8.** In pretty mode, when the effective locale (the first set of `LC_ALL`, `LC_CTYPE` and `LANG`) isn't UTF-8 and `WT_SESSION` isn't set, symbols print as their plain words. Colour still follows the table.

The run is **interactive** when there is no `--json` and both stdin and stderr are TTYs.

| Output                                               | pretty and plain | json                          |
| ---------------------------------------------------- | ---------------- | ----------------------------- |
| Results, warnings, the Next block, help, `--version` | stdout           | in the object, on stdout      |
| Spinner, retries, prompts and answered prompts       | stderr           | none                          |
| Errors                                               | stderr           | `error` in the object, stdout |

**Commands never ask which mode they are in.** The `Ui` has no `mode` property. Every mode comes from the same calls.

### 3. The kit's public API

#### 3.1 Text says what things are, never what colour they are

```ts
export type Role =
  | "subject" // what the line is about: bold, never cut
  | "detail" // context nobody needs to act on: bright black
  | "advice" // what to do, after a separator like a detail: default fg (BORG-481)
  | "command" // a command to copy, printed as given: green, never cut
  | "koopla" // a koopla command, printed the way the user ran koopla: green, never cut
  | "path" // a file or document path outside the subject: blue, never cut
  | "link" // a URL: blue, never cut
  | "type" // a schema type: blue
  | "bad" // failed, breaking: red
  | "good" // passed, compatible: green
  | "attention"; // needs a look, such as a breaking change no rule uses: yellow

export interface Span {
  readonly role: Role | "symbol";
  readonly text: string;
}
export type Text = string | Span | readonly (string | Span)[];

export const t: {
  subject(text: string): Span;
  detail(text: string): Span;
  command(line: string): Span;
  koopla(...args: string[]): Span; // t.koopla("rules", "apply", "my rules/")
  path(text: string): Span;
  link(url: string): Span;
  type(text: string): Span;
  bad(text: string): Span;
  good(text: string): Span;
  attention(text: string): Span;
  symbol(name: SymbolName): Span; // inline, e.g. the → in a rule
};

export type SymbolName =
  | "done"
  | "failed"
  | "attention"
  | "retrying"
  | "live"
  | "offline"
  | "answer"
  | "flowsTo"
  | "next" // the style guide's nine
  | "added"
  | "changed"
  | "removed"; // plan markers + ~ -

export function count(n: number, noun: string, plural?: string): string; // "1 action", "2 actions"
export function duration(ms: number): string; // "<0.1s", "0.3s", "1m 12s"
```

- A plain string in a `Text` is body text in the terminal's default foreground.
- `style.ts` maps roles to `color.terminal.*` in `design/tokens.json` as OUTPUT.md §2 sets them. The SGR codes are green 32, red 31, yellow 33, blue 34 and bright black 90. **Bold-white is bold (SGR 1) in the default foreground, never white (37 or 97)**, because white is invisible on a light terminal theme. Spans don't nest: each span opens its style and resets before the next span and before every newline.
- `symbols.ts` holds each symbol's glyph, colour and plain word from OUTPUT.md §1. Plain mode prints the word in a fixed six-character column. The selection marks `◉` and `◯` belong to `choose` alone, and the spinner frames to `step` alone. A new glyph goes into OUTPUT.md and this table first.
- `t.koopla(...)` quotes its arguments for the shell where needed. It prints `npx koopla …` when the CLI was launched through `npx` or `pnpm dlx`, which the kit reads once from npm's and pnpm's environment variables, and `koopla …` otherwise. In JSON it is always `koopla …`. That is why the style guide shows `npx koopla dev` in the terminal and `"next": ["koopla dev"]` in `--json`.
- **Data is escaped.** Every string in a span is data, possibly from a manifest or the hub. In pretty and plain, the renderer strips ANSI and OSC sequences and shows other control characters (C0, DEL and C1) as visible escapes such as `\x1b`, so no data can move the cursor, change colours or forge a line. Only the kit writes escape sequences. JSON values are left as they are, since JSON escapes them.
- **Width.** Display width is measured in terminal cells with `string-width`, so wide characters, emoji and combining marks line up. Every span except body text and `detail` is atomic: never broken or shortened. When a pretty line is too wide, the renderer drops whole detail items from the end, marks the drop with `…`, and then wraps body text at a space with a hanging indent. An atomic span wider than the terminal is printed whole.
- An empty data value prints `none` in detail style, so columns don't collapse.

#### 3.2 Ui: the blocks a command prints

Each method is one of the blocks in OUTPUT.md §9. The kit owns their indents, spacing, alignment and separators; the command supplies only content.

```ts
export interface Ui<FlagName extends string = string> {
  // Results, on stdout.
  header(tagline: Text): void; // koopla 0.1.0 · wire your apps together
  line(
    symbol: SymbolName | null,
    text: Text,
    details?: readonly Text[],
    options?: {
      spaced?: boolean;
      joined?: boolean;
      separated?: boolean;
      indent?: number;
      fix?: Text;
    },
  ): void; // ✓ wrote koopla.json  3 actions · 2 events; indent is pretty only, plain lines keep column 0; fix is a line under it at indent 4
  section(
    title: Text | null,
    rows: readonly Row[],
    options?: {
      column?: number;
      indent?: number;
      gaps?: readonly number[];
      flush?: boolean;
    },
  ): void; // a bold title and aligned rows; column sets a minimum first-column width, as help's 17; gaps the gap after each column (4 by default); flush starts plain rows at column 0
  plan(title: Text, items: readonly PlanItem[], unchanged: number): void; // + ~ - rows and the "1 to add · …" summary
  changes(title: Text, items: readonly PlanItem[]): void; // a plan's rows right under their title, no summary: what another command would change (test's drift, ADR-0021 §11)
  fields(
    entries: readonly (readonly [
      key: string,
      value: Text | { list: readonly Text[] },
    ])[],
  ): void; // scopes      actions:serve · events:publish; a list joins with the separator
  note(text: Text, options?: { under?: boolean }): void; // the closing hint, in detail style; under: right under the line before, with no blank
  blank(): void; // one empty line; repeated and leading calls collapse

  // Printed, and also collected into the JSON object.
  warn(warning: Warning): void; // ! refund_order.input.reason is any · set to string for now
  next(steps: readonly NextStep[], options?: { said?: boolean }): void; // the ┃ Next block; at most once per run; said: the output already gave these commands (an error's tries, a warning's fix), so only --json's next gets them
  annotate(annotation: Annotation): void; // collected; written only in the github format (§4, ADR-0021 §7)

  // Progress, on stderr.
  step<T>(label: string, work: (step: Step) => Promise<T>): Promise<T>;

  // Prompts, on stderr (§3.3).
  confirm(prompt: ConfirmPrompt): Promise<boolean>;
  input(prompt: InputPrompt<FlagName>): Promise<string>;
  choose<T>(prompt: ChoosePrompt<T, FlagName>): Promise<readonly T[]>;
}

export interface Row {
  readonly symbol?: SymbolName | null; // null leaves the symbol's width blank, so the row continues the one above
  readonly cells: readonly [Text, ...Text[]]; // all but the last are padded to the block's widest, up to 32 cells
  readonly details?: readonly Text[]; // dim, after the last cell, dropped from the end when too wide
}
export interface Annotation {
  readonly level: "error" | "warning" | "notice";
  readonly location?: { file: string; line: number; column?: number }; // none: the run's summary page
  readonly title: string; // a subject and a verdict: "add_row input.amount breaks 1 rule"
  readonly message: readonly Text[]; // one item per line
}
export interface PlanItem {
  readonly change: "added" | "changed" | "removed";
  readonly name: string;
  readonly detail: Text;
}
export interface Warning {
  readonly code: WarningCode;
  readonly message: Text;
  readonly at?: string; // an RFC 6901 pointer into the document, like the spec's Problem
  readonly details?: JsonObject; // more facts for --json
}
export interface NextStep {
  readonly label?: string; // "Pair this app"
  readonly command: Span; // t.koopla("pair") or t.command("docker run -p 7400:7400 koopla/hub")
}
export interface Step {
  retrying(message: Text): void; // ↻ Can't reach the hub, trying again in 2s (2 of 5)
}
```

- `step` runs the spinner while `work` runs. The command prints the step's result itself, with `line`, when it returns, so the spinner line is replaced by the result. If `work` throws, the spinner line is cleared and the error propagates. A signal ends the step with a `CancelledError` even when `work` doesn't listen to `ctx.signal`. The spinner waits 100 ms before it appears, so fast steps don't flash.
- One spinner at a time. A line printed while a step runs clears the spinner, prints and redraws it. A step inside a step, or a prompt during one, throws, because it is a bug in the command.
- Besides colour, the kit writes only these control sequences: `\r`, erase line (`CSI 2K`), cursor up (`CSI nA`), cursor to column (`CSI nG`), erase down (`CSI 0J`), and hide and show the cursor. The last three are what `node:readline` uses for line editing; when the user edits in the middle of a line, readline also moves the cursor down, forward and back (`CSI nB`, `nC`, `nD`) and erases to the end of the line (`CSI 0K`). The test screen (§7) understands exactly these sequences and fails on anything else.
- The router builds `koopla --help` from the same blocks: `header`, then one `section` per group, then the footer as a `section` with no title, because help is indented like a page and `note` starts at column 0.

#### 3.3 Prompts never block a script

`confirm` is answered by `--yes`. Every other prompt names the command flag that answers it, and the `FlagName` type parameter limits that to the command's own flags. The prompt reads the flag itself, so a command can't forget it.

| Situation                    | `confirm`                        | `input` and `choose`                                                                                 |
| ---------------------------- | -------------------------------- | ---------------------------------------------------------------------------------------------------- |
| The flag was given           | (no flag)                        | The flag's value. A value that fails `validate`, or names no choice, is `E-BAD-ARGUMENT`.            |
| `--yes`                      | yes                              | The default: `input`'s `default`, or the choices marked `chosen`. With no default, `E-NEEDS-ANSWER`. |
| Interactive                  | Asks                             | Asks                                                                                                 |
| Not interactive, or `--json` | `E-NEEDS-ANSWER`, naming `--yes` | `E-NEEDS-ANSWER`, naming the flag, and `--yes` when there is a default                               |

A question is never given a silent default. `--yes` means "yes to every confirmation and the default everywhere else", so a confirmation that defaults to No, like `rules apply`, is applied under `--yes`, which is what CI needs.

```ts
export interface ConfirmPrompt {
  readonly message: Text;
  readonly default: boolean; // shown as (Y/n) or (y/N); anything that changes a hub defaults to false
}
export interface InputPrompt<F extends string> {
  readonly message: Text;
  readonly hint?: Text; // (found one running on localhost:7400)
  readonly default?: string;
  readonly flag: F; // "hub"
  readonly answer?: "link" | "path" | "subject"; // how the answer is shown once given
  readonly validate?: (value: string) => Text | undefined; // the reason it's invalid, or undefined
}
export interface ChoosePrompt<T, F extends string> {
  readonly message: Text;
  readonly choices: readonly {
    value: T;
    label: string;
    detail?: Text;
    chosen: boolean;
  }[];
  readonly flag: F; // a comma-separated list of labels: --actions refund_order,get_order
}
```

- `confirm` and `input` read a line through `node:readline`, which gives line editing for free. `choose` reads keypresses in raw mode, with the keys in OUTPUT.md §7. Ctrl-C in a prompt cancels the run (§5).
- The prompts are our own code. If `choose` outgrows about 200 lines or meets terminal quirks, it can move onto `@inquirer/core` behind the same signature.

### 4. Commands, the router and the host

```ts
// cli/src/router/command.ts
export function defineCommand<
  const F extends FlagSpecs,
  R extends Result,
>(spec: {
  readonly path: readonly [string, ...string[]]; // ["rules", "apply"]
  readonly group: "start" | "rules" | "contracts" | "hub"; // the help groups, in this order
  readonly summary: string; // its line in koopla --help
  readonly args?: readonly ArgSpec[]; // positionals, in order, each with a help line
  readonly flags: F; // node:util parseArgs options, each with a help line
  readonly formats?: readonly "github"[]; // output formats besides text: the router adds --format (ADR-0021 §7)
  run(ctx: Context<F>): Promise<Outcome<R>>;
}): Command;

export interface Context<F extends FlagSpecs> {
  readonly args: readonly string[];
  readonly flags: FlagValues<F>; // typed the way parseArgs types its values
  readonly ui: Ui<keyof F & string>;
  readonly cwd: string;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly now: () => number;
  readonly signal: AbortSignal; // aborted on Ctrl-C or SIGTERM
  readonly exec: Exec; // runs a program, such as the package manager (ADR-0014 §7)
  readonly fetch: Fetch; // the WHATWG fetch, handed only to the hub client (ADR-0016 §1)
  readonly version: string; // the CLI's version, such as for a generated file's "new text from koopla 0.2.0"
  readonly yes: boolean; // --yes was given. Prompts answer it themselves; a command reads it only where --yes's answer isn't the default (ADR-0014 §5)
}

export function done<R extends Result>(result: R): Outcome<R>; // exit 0
export function failed<R extends Result>(
  result: R,
  // a check found problems: "4 breaking changes", or a CliError when the
  // check explains itself with an error block, as a broken rule does (ADR-0016 §4)
  failure: CheckFailure | CliError,
): Outcome<R>; // exit with the code's exit code, 1 for every check

interface CheckFailure {
  code: ErrorCode;
  message: Text;
  // JSON only, for a check whose output already said why and what to do,
  // such as rules pull's "not written" group (BORG-484)
  why?: Text;
  tries?: JsonObject[];
}
```

A warning's `json` field replaces its JSON message when the printed line is a row that leans on the lines around it, such as one out-of-date draft under its group's line in `rules pull` (BORG-484).

- **Flags are parsed with `node:util` `parseArgs`** in strict mode. There is no CLI framework dependency.
- **Global flags** work on every command, before or after it: `--json`, `--no-color`, `--yes` (`-y`) and `--help` (`-h`). `--version` (`-v`) belongs to the root. A command can't define a flag with one of these names; the registry test checks it.
- **Output formats.** A command that declares `formats` gets `--format <text|github>` from the router, and only it: help lists the flag only there, and another command gets `E-UNKNOWN-FLAG`. `text`, the default, is the mode table of §2. A format the command lacks is `E-BAD-ARGUMENT` (`test has no format "xml"`), and so is `--format github` with `--json`, since a run prints one machine format. In `github`, the kit writes `::stop-commands::<token>` before anything else, with a token from `Host.randomToken()`, renders the run as usual, then writes `::<token>::` and the annotations collected by `ui.annotate`, so no data in the run can be read as a workflow command. A thrown error, or a failed check's failure, adds an annotation with its code as the title. Escaping and the annotations' words are in OUTPUT.md §4.1 and ADR-0021 §7.
- **Routing** matches the longest registered command path in the leading words, so `koopla rules apply rules/` runs `rules apply` with the argument `rules/`.
- **Did you mean** compares an unknown command with every command path, and an unknown flag with the command's flags. It suggests the single closest one at a Damerau-Levenshtein distance of 2 or less, or one that differs only by a plural `s`. Otherwise it points to `koopla --help`.
- **Help is generated** from the registry and the flag specs, never written by hand. `koopla --help` lists only registered commands, under their group, and hides empty groups. `koopla <command> --help` lists the command's arguments and flags. `koopla` alone prints the same as `koopla --help`, with exit code 0.
- **Startup stays fast.** The registry imports every command module, so a command module doesn't import a heavy library at the top. It loads it inside `run` with `await import()`, as `init` will for the TypeScript compiler.

```ts
// cli/src/host.ts
export interface Host {
  readonly stdout: OutputStream; // write(text), isTTY, columns
  readonly stderr: OutputStream;
  readonly stdin: InputStream; // a readable stream with isTTY and setRawMode, for node:readline
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly cwd: string;
  readonly now: () => number;
  readonly signal: AbortSignal;
  readonly exec: Exec; // node:child_process in main.ts; scripted by the fake host (ADR-0014 §7)
  readonly fetch: Fetch; // globalThis.fetch in main.ts; answered by URL by the fake host (ADR-0016 §1)
  readonly randomToken: () => string; // crypto.randomUUID() in main.ts; fixed in the fake host (ADR-0021 §7)
}

// cli/src/cli.ts
export function run(
  args: readonly string[],
  version: string,
  host: Host,
  commands?: readonly Command[], // defaults to the registry; tests pass their own
): Promise<ExitCode>;
```

`main.ts` builds the `Host` from `process` and aborts `signal` on SIGINT or SIGTERM. The kit then clears any spinner, shows the cursor again and prints nothing more. `main.ts` stops writing quietly when stdout closes early (`EPIPE`, as in `koopla … | head -1`). It sets `process.exitCode` rather than calling `process.exit()`, so output is flushed. The one exception is a second SIGINT, which exits at once.

### 5. Errors, error codes and exit codes

**Exit codes** are a closed set in `kit/codes.ts`:

| Code | Name             | When                                                                                                                                  |
| ---- | ---------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| 0    | `Ok`             | The command returned `done`, with or without warnings.                                                                                |
| 1    | `Failed`         | A check found problems (`failed`), or the command stopped with an error that maps to 1: the hub or the file system refused, or a bug. |
| 2    | `Usage`          | Unknown command or flag, a bad or missing argument, or a question with no TTY and no flag or `--yes`.                                 |
| 3    | `HubUnreachable` | No answer from the hub: connection refused, DNS, TLS or a connect timeout. A hub that answers with an error is not 3.                 |
| 130  | `Interrupted`    | SIGINT (Ctrl-C), by shell convention (128 + 2).                                                                                       |
| 143  | `Terminated`     | SIGTERM (128 + 15).                                                                                                                   |

The style guide names 0 to 3. Every failure that is not usage or an unreachable hub exits 1, and scripts that need more detail branch on `error.code` in `--json`.

**Error and warning codes** live in one catalogue. It keeps them unique, gives each error code exactly one exit code, and lets the P3 docs generate a page per code:

```ts
// cli/src/kit/codes.ts
export const errorCodes = {
  "E-UNKNOWN-COMMAND": { exit: ExitCode.Usage, summary: "…" },
  "E-UNKNOWN-FLAG": { exit: ExitCode.Usage, summary: "…" },
  "E-BAD-ARGUMENT": { exit: ExitCode.Usage, summary: "…" }, // a bad value, or a missing required argument
  "E-NEEDS-ANSWER": { exit: ExitCode.Usage, summary: "…" },
  "E-HUB-UNREACHABLE": { exit: ExitCode.HubUnreachable, summary: "…" },
  "E-INTERNAL": { exit: ExitCode.Failed, summary: "…" },
} as const satisfies Record<`E-${string}`, { exit: ExitCode; summary: string }>;

export const warningCodes = {
  "W-SCHEMA-ANY": { summary: "…" }, // the style guide's example; init emits it (BORG-400)
} as const satisfies Record<`W-${string}`, { summary: string }>;

export type ErrorCode = keyof typeof errorCodes;
export type WarningCode = keyof typeof warningCodes;
```

- A code is `E-` or `W-` followed by upper-case words joined by hyphens. It names the situation, not the command: `E-HUB-UNREACHABLE`, not `E-PAIR-FAILED`.
- The docs link is derived from the code, never stored: `E-HUB-UNREACHABLE` links to `https://koopla.dev/docs/errors/hub-unreachable`. Pretty mode shows it without `https://`, as on the artboard.
- Until the P3 release, codes can be renamed freely. From then on a code is never renamed or reused, and a new meaning gets a new code.
- A PR that adds a code adds its catalogue row, its error class and snapshots of its rendering.

**Errors are classes**, so callers branch with `instanceof`:

```ts
// cli/src/kit/errors.ts
export abstract class CliError extends Error {
  abstract readonly code: ErrorCode;
  readonly title: Text; // what happened, one line. Error.message is its plain text.
  readonly suggestion: Suggestion | undefined; // the one most likely fix, such as did-you-mean
  readonly why: Text | undefined; // the likely cause
  readonly list: readonly Text[]; // facts under the cause, such as each manifest problem
  readonly tries: readonly Try[]; // what to try, most likely first
  readonly details: JsonObject; // facts for --json: { hub: "http://localhost:7400" }
  constructor(parts: ErrorParts, options?: ErrorOptions); // options.cause
}
export interface Try {
  readonly label: Text; // "start one"
  readonly command?: Span; // t.command("docker run -p 7400:7400 koopla/hub")
}
export function exitCodeOf(error: CliError): ExitCode; // errorCodes[error.code].exit

// One class per code. Each takes facts and builds its own copy.
export class UnknownCommandError extends CliError {} // (input, suggestion?)
export class UnknownFlagError extends CliError {} // (flag, command?, { flag, argv }?): argv is the corrected command line
export class BadArgumentError extends CliError {} // (name, reason, command?, why?)
export class NeedsAnswerError extends CliError {} // (question, flag, hasDefault)
export class HubUnreachableError extends CliError {} // (hub, { cause })
export class InternalError extends CliError {} // ({ cause }, argv): suggests KOOPLA_DEBUG=1 and the same command
export class CancelledError extends Error {} // a signal: exit 130 or 143, prints nothing
```

- **The copy lives in the class.** A constructor takes facts, such as the hub's address or the closest command, and builds the title, why and tries from them, so an error reads the same wherever it is thrown.
- **A suggestion is what to try, not why.** `Suggestion` is `{ line, label, command }`. A terminal shows `line` under the title in the default foreground ("Did you mean koopla rules apply?"). Plain mode prints its `command` as the first `try:`, and JSON puts `{ label, command }` first in `error.try`, so a script can run `error.try[0].command` for any error. Unknown commands and flags always carry one: the closest match, or the help command when nothing is close. The kit renders every `CliError` in the layout of OUTPUT.md §5, with the code and docs footer on every error, usage errors included.
- **Command-specific errors** live beside their command, such as `commands/init/errors.ts`, and use a code from the catalogue.
- **`cli.ts` is the one place that catches.** A `CliError` is rendered and exits with its code. A `CancelledError` exits with 130 or 143. `parseArgs` errors become `UnknownFlagError` or `BadArgumentError`. Anything else becomes an `InternalError` whose `why` is the original message; its stack trace goes to stderr only when `KOOPLA_DEBUG` is set.
- **Spec problems pass through unchanged.** When the CLI refuses a manifest (BORG-400), the error has its own code, such as `E-MANIFEST-INVALID` (exit 1). It carries the spec checker's problems exactly as the checker returns them, `{ code, at, message }` (ADR-0004 §1), as `details.problems`, and lists them in `list`. The CLI never renames a code the spec defines.
- **The hub client** (BORG-401) is the only code that turns a network failure into `HubUnreachableError`, and a hub error response into a `CliError`. Commands don't catch `fetch` errors themselves.

### 6. JSON output

```json
{
  "ok": true,
  "app": "shop",
  "version": "2.4.1",
  "published": { "actions": 3, "events": 2 },
  "rules": { "using": 2, "compatible": 2 },
  "warnings": [
    {
      "code": "W-SCHEMA-ANY",
      "at": "/actions/refund_order/input/properties/reason",
      "message": "refund_order.input.reason is any, set to string for now"
    }
  ],
  "next": ["koopla dev"]
}
```

- `ok` comes first, and is `false` exactly when the exit code isn't 0. Then `error` is present too.
- Next comes the command's `Result`, with snake_case field names in the order the command builds them. `Result` is a JSON object whose type forbids the keys `ok`, `error`, `warnings` and `next`. Each command exports its `Result` type, which is public API from P3: adding a field is fine, renaming or removing one is breaking.
- `warnings` and `next` are always present, possibly empty. A warning is `{ code, at?, message, ...details }`. `next` holds command lines, with `koopla` commands in their canonical form.
- `error`, when present, is `{ code, message, why?, try: [{ label, command? }], docs, ...details }`. A `failed` outcome gives only `code`, `message` and `docs`, beside its `Result`, unless it failed with a `CliError`: then it gives the whole error, beside its `Result`, and a terminal shows the error block after the command's output. A thrown error gives the rest, and there is no `Result`.
- Text is plain in JSON: spans become their text, with no styles. Values are never escaped, wrapped or shortened beyond what JSON requires. Secrets, such as tokens, are never printed in any mode.
- The object is written once, when the command ends, as `JSON.stringify(object, null, 2)` and a newline.
- On SIGINT or SIGTERM nothing is written, in JSON as everywhere else.
- Commands that stream, such as `koopla dev` (BORG-423, P4), decide their `--json` shape in their own issue.

> [ADR-0033 §8, §11](0033-koopla-dev-dev-hub-live-model-terminal-renderer-and-rules-on-save.md#11-the-log-and-json-lines): `koopla dev` writes JSON Lines, one record per line, the last one `stopped`, and Ctrl-C there prints the stop line in every mode.

### 7. Snapshot tests

Tests run the real `run()` against a fake `Host`, so no test needs a terminal.

- `cli/test/support/host.ts` fakes the `Host`: captured streams, TTY flags and width per stream, env, scripted keypresses on stdin, a fixed clock and an `AbortController`.
- `cli/test/support/screen.ts` replays what was written to stdout and stderr, in order, through the control sequences of §3.2. It returns the final screen as the user sees it, so spinner frames and redrawn prompts collapse into their end state, the artboard's "Skip to end" state. It fails on any escape sequence outside the kit's list.
- `cli/test/support/modes.ts` runs one invocation in several modes and writes `cli/test/__snapshots__/<name>.<mode>.txt` with Vitest's `toMatchFileSnapshot`. Every file ends with the exit code.

| Mode       | Host                           | File holds                                                   |
| ---------- | ------------------------------ | ------------------------------------------------------------ |
| `pretty`   | every stream a TTY, 80 columns | the final screen, with colour as markup (below)              |
| `no-color` | TTYs, `NO_COLOR=1`             | stdout and stderr, separately                                |
| `json`     | `--json`                       | stdout; the helper checks it parses and that stderr is empty |
| `piped`    | no TTYs                        | stdout and stderr, separately                                |
| `forced`   | no TTYs, `FORCE_COLOR=1`       | stdout and stderr, separately, with colour as markup         |

Colour is written the way the artboard scripts write it: `{g}✓{/} wrote {w}koopla.json{/}`, with `g` green, `r` red, `y` yellow, `b` blue, `d` bright black and `w` bold. The Designer can then compare a pretty snapshot line by line with the artboard's `script()`. A separate unit test checks the raw SGR codes.

- **The kit's own tests** use all five modes for every block, plus the odd-data cases in OUTPUT.md §10: long paths, ANSI injection, wide characters, empty values, counts of 0, 1 and 2, long lists, widths 60, 80 and 200, and Ctrl-C during a spinner and during a prompt. Unit tests cover the mode table of §2, the prompt table of §3.3, every catalogued error's rendering, the catalogue's code format and docs slugs, and that the role styles cover exactly the keys of `color.terminal` in `@koopla/design/tokens.json`. That test makes `@koopla/design` a dev dependency; at runtime the CLI still doesn't depend on it (ADR-0002 §4).
- **Command tests** use `pretty`, `no-color` and `json`, the three audiences the style guide shows. The other two modes differ only in kit logic that the kit's tests already cover.

### 8. Enforcement

The root `eslint.config.js` gets a block for `cli/src/**`:

- `no-console`.
- `no-restricted-globals` for `process`, except in `cli/src/main.ts`.
- `no-restricted-imports`: `node:process` and `node:tty` only in `main.ts`, `node:readline` only in `main.ts` and `kit/`. Outside `kit/`, the kit is imported only through `kit/index.js`. Inside `kit/`, nothing from `router/` or `commands/`.
- `no-restricted-syntax` outside `kit/`: no string or template literal containing ESC (`\u001b`) or one of the glyphs `✓ ✕ ↻ ● ○ ┃ ◉ ◯`. Commands use `t.symbol()` and the blocks instead. `›`, `→`, `!` and `·` stay allowed because copy uses them too ("Settings › Pairing"), so review checks that a symbol meant as a symbol goes through `t.symbol()`.

A registry test fails when a registered command has no `pretty`, `no-color` and `json` snapshots, or defines a global flag.

### 9. What BORG-399 builds, and what every later command does

**BORG-399** builds, tests first:

1. `kit/` with the tests of §7, and `cli/OUTPUT.md`, a copy of the Designer's spec.
2. `router/`: `defineCommand`, routing, did-you-mean, generated help and `--version`.
3. `host.ts`, `cli.ts` with the async `run`, and `main.ts` as in §4.
4. Snapshots of the style guide's "one result, three audiences" sample, and of the help-and-errors states: `koopla --help`, `koopla rule apply` and the hub-unreachable error. Test-only commands in `cli/test/` stand in for the artboards' commands until each command's issue builds the real one.
5. The lint rules of §8, `cli/AGENTS.md` updated to this layout, and the Designer's canvas issues added to "Known issues in the canvas" in `design/README.md`.

The registry ships with no user commands.

**Every later command**, starting with `koopla init` (BORG-400):

1. Is one `defineCommand` in `src/commands/`, listed in `src/commands/index.ts` with its group and summary.
2. Prints only through `ctx.ui`'s blocks, saying what things are (roles and symbol names), never which colour, glyph or escape to use.
3. Returns `done(result)` or `failed(result, error)`, where `result` is its typed, exported JSON output. A successful run ends with a Next block or a closing note.
4. Throws a `CliError` subclass with a catalogued code for every failure the user can act on, and adds the code in the same PR.
5. Asks only through `ui.confirm`, `ui.input` and `ui.choose`, each answerable by a flag.
6. Loads heavy libraries inside `run`, and never passes a secret to the `Ui`.
7. Ships `pretty`, `no-color` and `json` snapshots for each artboard state it builds and each error it throws. The Designer reviews the pretty snapshots against the artboard before QA.

A command that needs another output format, such as `koopla test --format github` (BORG-409), adds it to the kit rather than printing on its own. [ADR-0021 §7](0021-koopla-test-the-check-endpoint-ci-tokens-and-output.md#7---format-github) decided how: the command declares `formats` (§4), reports what it found at a file and line with `ui.annotate` (§3.2), and the kit writes the rest of the run unchanged around it.

## Options considered

- **A CLI framework: commander, yargs, clipanion, citty or oclif.** Each brings its own help layout, error messages and exit handling, and we would override all three to match the artboards (`exitOverride`, `configureOutput`, custom help). oclif also brings plugins and a manifest step. `parseArgs` gives typed, strict parsing with no dependency, and the router around it is about 150 lines. Rejected.
- **chalk, picocolors or `util.styleText` for colour.** Each decides colour support from the environment by itself, which would compete with the per-stream modes of §2 and make tests depend on the machine. We need five colours and bold. Rejected in favour of a table of SGR codes.
- **A prompt library: `@inquirer/prompts`, `@clack/prompts` or `prompts`.** clack draws its own frame and symbols (`◆`, `│`), which the style guide doesn't use. Inquirer can be themed close to the artboards, but its layout and escape sequences are its own, so the test screen would need a full terminal emulator. All three would still need our non-interactive rules around them. Rejected for now; `choose` can move onto `@inquirer/core` behind the same API (§3.3).
- **One mode per run, decided by stdout.** Simpler, but `koopla init > init.log` would lose its prompts' colour and spinner, which are on a terminal, and `koopla pair 2> err.log` would put colour codes in the log. Rejected for a mode per stream.
- **Derive `--json` from the printed lines,** or **print the lines from the JSON result.** The first loses types and stable field names. The second can't express interactive commands, which print, ask and print again. Chosen instead: the command returns typed data, and warnings and next steps are collected from the same `Ui` calls that print them. Snapshots in both modes catch drift between the two.
- **Free-form lines (`ui.print(text)`) instead of blocks.** Fewer methods, but every command would choose its own indents, spacing and separators, and plain mode couldn't tell a detail it may drop from text it must keep. Rejected; the blocks are OUTPUT.md §9.
- **More exit codes, such as the `sysexits.h` range** (64 usage, 69 unavailable, 70 software). The style guide fixes 0 to 3, and scripts can branch on `error.code`. Rejected; 130 and 143 are only the shell's convention for signals.
- **`ok: false` without `error` for a failed check.** It would save a code per check, but scripts would need two ways to read a failure. Rejected: every non-zero exit has an `error.code`.
- **Errors as returned values instead of exceptions.** Commands are linear scripts with many `await` points, and returning a union at each one adds noise without catching more. Rejected: exceptions for failures that stop the command, `failed()` for checks that found problems.
- **Raw ANSI in snapshots.** Unreadable in review, and a designer can't compare it with an artboard. Rejected in favour of the artboard scripts' own markup.

## Consequences

- Every command gets pretty, plain and JSON output, `--yes`, `--no-color`, `FORCE_COLOR`, help and error rendering without writing any of them, and can be tested without a terminal.
- Design values sit in single tables (`symbols.ts`, `style.ts`, the blocks and the error classes), so a change on the canvas is a change in one place, and the snapshots show its effect on every command.
- The Designer reviews CLI work from snapshot files written in the artboard scripts' markup.
- The CLI gains one runtime dependency, `string-width` (MIT), and `@koopla/design` as a dev dependency.
- We own the prompt code: three prompts, one of them in raw mode.
- `run` becomes async, so tests await it.
- Error codes, warning codes and each command's JSON `Result` become public API at the P3 release. The P3 docs need a page per code, and a test can then check that every catalogued code has one.
- Plain output is never wrapped or shortened, so long lines stay long in logs.

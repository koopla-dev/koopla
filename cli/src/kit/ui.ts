// The Ui every command prints and asks through (ADR-0006 §3.2). Commands
// never see the mode: every mode comes from the same calls.
import {
  errorAnnotation,
  failureAnnotation,
  reported,
  resumeCommands,
  stopCommands,
  workflowCommand,
  type Annotation,
  type OutputFormat,
} from "./annotations.js";
import {
  asideLines,
  changesLines,
  errorLines,
  fieldsLines,
  fixLines,
  headerLines,
  lineLines,
  nextLines,
  noteLines,
  planLines,
  sectionLines,
  warningLines,
  type FieldValue,
  type NextStep,
  type PlanItem,
  type Row,
  type SectionOptions,
} from "./blocks.js";
import type { ErrorCode, WarningCode } from "./codes.js";
import {
  BadArgumentError,
  CancelledError,
  NeedsAnswerError,
  plainText,
  type CliError,
  type JsonObject,
  type Try,
} from "./errors.js";
import type { InputStream, Modes, OutputStream, StreamMode } from "./mode.js";
import {
  answerLines,
  choiceLines,
  promptPieces,
  promptRows,
  readChoices,
  readLine,
  rewriteAnswered,
  type Choice,
  type Terminal,
} from "./prompt.js";
import { logLines, type LogLine } from "./log.js";
import { escapeData, lookOf, paintPieces, type Look } from "./render.js";
import { Spinner } from "./spinner.js";
import { itemsOf, t, type Span, type SymbolName, type Text } from "./text.js";

export interface Warning {
  readonly code: WarningCode;
  readonly message: Text;
  /**
   * Dim details after two spaces, such as the source line of a gap. JSON
   * leaves them out of the message: details carries the facts.
   */
  readonly context?: readonly Text[];
  /**
   * What it is about, one dim line each at indent 4 before the fix, such as
   * the ids of the calls a replay skipped. JSON leaves them out: details
   * carries the facts.
   */
  readonly items?: readonly Text[];
  /**
   * How to fix it: a line of its own at indent 4 in the default foreground,
   * and the end of the message in JSON.
   */
  readonly fix?: Text;
  /** An RFC 6901 pointer into the document, like the spec's Problem. */
  readonly at?: string;
  /** More facts for --json. */
  readonly details?: JsonObject;
  /**
   * JSON's message, when the printed line leans on the lines around it,
   * such as a row under its group's line. Replaces message and fix there.
   */
  readonly json?: string;
}

export interface LineOptions {
  /**
   * Details follow two spaces even when the text doesn't end with its
   * subject, so they read as a column: "Found 3 routes  in 0.4s".
   */
  readonly spaced?: boolean;
  /**
   * The first detail finishes the sentence after one space, and the rest
   * follow separators: "token saved to .env.local as KOOPLA_TOKEN · already
   * in .gitignore".
   */
  readonly joined?: boolean;
  /**
   * Details follow a separator even when the text ends with its subject:
   * "Applied in 0.3s · no events dropped".
   */
  readonly separated?: boolean;
  /**
   * Where the line starts in pretty mode, such as 2 for the status line over
   * pair's fields. Plain lines start at column 0, so their word column holds.
   */
  readonly indent?: number;
  /**
   * What to do about it, on a line of its own under it at indent 4 in the
   * default foreground: "Set version to 4.0.0 in koopla.json, or …".
   */
  readonly fix?: Text;
}

export interface NoteOptions {
  /** Right under the line before it, with no blank line between. */
  readonly under?: boolean;
  /**
   * A link after the words, behind a separator when the line fits.
   * Otherwise the words stay whole and the link goes on its own line at
   * indent 2, with no separator (cli-replay.md §1).
   */
  readonly link?: string;
}

export interface AsideOptions {
  /** Bright black, for a note nobody needs in order to act. */
  readonly quiet?: boolean;
  /**
   * On stderr, with the prompts and spinners, when it's about the run's
   * progress rather than its result, such as why a wait stopped.
   */
  readonly stderr?: boolean;
}

export interface StepOptions {
  /**
   * Printed once instead, as a quiet aside on stderr, when no spinner can
   * show (plain, or forced colour on a non-TTY): a wait that lasts minutes
   * still says what it waits for. Nothing in JSON.
   */
  readonly still?: Text;
}

/** The first line over an address a person opens (Ui.browse). */
export interface BrowseLead {
  /** The browser opener started: it may have opened the address. */
  readonly opened: Text;
  /** It didn't, or the run isn't interactive: the person opens it. */
  readonly manual: Text;
}

export interface Step {
  /** ↻ Can't reach the hub, trying again in 2s (2 of 5) */
  retrying(message: Text): void;
  /**
   * Rewrites the spinner's label in place: "Waiting for 3 calls  1
   * delivered". Only the animation shows it, so nothing needed is only here.
   */
  progress(label: string): void;
}

export interface ConfirmPrompt {
  readonly message: Text;
  /** Shown as (Y/n) or (y/N). Anything that changes a hub defaults to false. */
  readonly default: boolean;
  /** What else to try when there is no terminal to ask in, after --yes. */
  readonly tries?: readonly Try[];
}
export interface InputPrompt<F extends string> {
  readonly message: Text;
  /** (found one running on localhost:7400) */
  readonly hint?: Text;
  readonly default?: string;
  /** The command flag that answers it, e.g. "hub". */
  readonly flag: F;
  /** How the answer is shown once given. */
  readonly answer?: "link" | "path" | "subject";
  /** The reason a value is invalid, or undefined. */
  readonly validate?: (value: string) => Text | undefined;
  /**
   * A valid answer in its canonical form, as it is shown and returned:
   * kpl-7q4m2x → KPL-7Q4-M2X.
   */
  readonly normalize?: (value: string) => string;
}
/**
 * A question whose answer is a secret, such as a token (ADR-0030 §8). It
 * echoes nothing, has no default, and no flag answers it: a command that
 * takes the secret another way, such as from a pipe, doesn't ask. Its
 * answered line says "entered", never the value or its length.
 */
export interface SecretPrompt {
  readonly message: Text;
  readonly hint?: Text;
  /**
   * The reason an answer is refused, or undefined: called with every answer,
   * the empty one included, trimmed of spaces and line breaks around it. The
   * reason is shown without the value.
   */
  readonly validate: (value: string) => Text | undefined;
  /**
   * Why the last answer was refused after it was given, such as by a server
   * that checked it: printed as the ✕ line before the question is asked
   * again in place.
   */
  readonly refused?: Text;
}

/**
 * Why a question no flag answers can't be asked: --json, --yes, or no
 * terminal to ask in (OUTPUT.md §7).
 */
export type Unaskable = "json" | "yes" | "no-terminal";

export interface ChoosePrompt<T, F extends string> {
  readonly message: Text;
  readonly choices: readonly Choice<T>[];
  /** Answered by a comma-separated list of labels: --actions a,b */
  readonly flag: F;
  /** Dim lines under the hint, such as what the list leaves out. */
  readonly footer?: readonly Text[];
  /**
   * Set when at least one choice must be selected: Enter with none keeps
   * the list open and shows this line under the hint.
   */
  readonly required?: Text;
}

export interface Ui<FlagName extends string = string> {
  // Results, on stdout.
  header(tagline: Text): void;
  line(
    symbol: SymbolName | null,
    text: Text,
    details?: readonly Text[],
    options?: LineOptions,
  ): void;
  section(
    title: Text | null,
    rows: readonly Row[],
    options?: SectionOptions,
  ): void;
  plan(
    title: Text,
    items: readonly PlanItem[],
    unchanged: number,
    ending?: string,
  ): void;
  /**
   * A plan's rows under a title, with no summary line: what another command
   * would change, such as koopla test's "What koopla init would change".
   */
  changes(title: Text, items: readonly PlanItem[]): void;
  fields(entries: readonly (readonly [key: string, value: FieldValue])[]): void;
  note(text: Text, options?: NoteOptions): void;
  /** A paragraph at indent 2, under the line before it. */
  aside(text: Text, options?: AsideOptions): void;
  blank(): void;

  // Printed, and also collected into the JSON object.
  warn(warning: Warning): void;
  /**
   * Warnings under a step's result line, at indent 2, then one fix line for
   * all of them. Each warning's own fix is still in its JSON message.
   */
  warnUnder(warnings: readonly Warning[], fix: Text): void;
  /**
   * Warnings of one kind, one line each at indent 0, then one fix line for
   * all of them. Each warning's own fix is still in its JSON message.
   */
  warnAll(warnings: readonly Warning[], fix: Text): void;
  /**
   * The Next block. said: the output already gave these commands, such as
   * an error's tries, so only --json's next gets them.
   */
  next(
    steps: readonly NextStep[],
    options?: {
      readonly said?: boolean;
      /**
       * One labelled step whose command is long: the label on the Next line
       * and the command whole on its own, "label: command" in plain mode.
       */
      readonly wide?: boolean;
    },
  ): void;
  /**
   * One line of a streaming command's log, such as a delivery in koopla
   * dev's (spec cli-dev §13): spec §13.1's format in plain mode, §13.2's in
   * pretty mode, nothing in --json, which writes a record() instead.
   */
  logLine(line: LogLine): void;
  /**
   * One JSON Lines record of a streaming command: JSON.stringify and a
   * newline on stdout in --json, nothing otherwise. Each call is one line,
   * and the last one ends the output (ADR-0036 §11).
   */
  record(value: object): void;
  /**
   * Something at a file and line, such as a breaking change in koopla.json.
   * Collected, and written only in the github format (ADR-0021 §7).
   */
  annotate(annotation: Annotation): void;

  // Progress, on stderr.
  /**
   * A spinner while work runs. The label may end with a quiet detail after
   * two spaces: ["Waiting for …", "  ", t.detail("Ctrl-C stops waiting")].
   */
  step<T>(
    label: Text,
    work: (step: Step) => Promise<T>,
    options?: StepOptions,
  ): Promise<T>;
  /**
   * Gives a person an address to open in a browser, such as a sign-in
   * page. An interactive run opens it with the system's opener first. On
   * stderr: the lead at indent 2, then the address whole on its own line,
   * since a person on another machine may need to copy it. With --json,
   * the address alone on one line, so a script can read it: the one thing
   * --json writes to stderr (OUTPUT.md §2).
   */
  browse(url: string, lead: BrowseLead): Promise<void>;

  // Prompts, on stderr.
  confirm(prompt: ConfirmPrompt): Promise<boolean>;
  input(prompt: InputPrompt<FlagName>): Promise<string>;
  choose<T>(prompt: ChoosePrompt<T, FlagName>): Promise<readonly T[]>;
  /** Asks only when unaskable() is undefined: the command checks first. */
  secret(prompt: SecretPrompt): Promise<string>;
  /**
   * Why a question that no flag or default answers can't be asked in this
   * run, or undefined when it can. The command words what to do instead.
   */
  unaskable(): Unaskable | undefined;
  /**
   * Whether a person can answer at a terminal: no --json, and stdin and
   * stderr are terminals. --yes doesn't change it: it answers for them.
   */
  interactive(): boolean;
}

export interface UiOptions {
  readonly stdout: OutputStream;
  readonly stderr: OutputStream;
  readonly stdin: InputStream;
  readonly modes: Modes;
  readonly version: string;
  /** "npx koopla" or "koopla": how the user ran koopla. */
  readonly runner: string;
  /** --yes: yes to every confirmation, the default everywhere else. */
  readonly yes: boolean;
  /** The command's parsed flags, which answer its prompts. */
  readonly flags: Readonly<Record<string, unknown>>;
  readonly signal: AbortSignal;
  /**
   * Opens an address in the system's browser (kit/browser.ts): whether the
   * opener started. Without it, browse() never opens anything.
   */
  readonly openBrowser?: (url: string) => Promise<boolean>;
  /**
   * The github format frames the run in stop and resume commands with this
   * token, then writes the annotations. Text by default.
   */
  readonly format?:
    | { readonly kind: "text" }
    | { readonly kind: Exclude<OutputFormat, "text">; readonly token: string };
}

/** What cli.ts needs besides the Ui: the collected JSON parts, errors, cleanup. */
export interface UiSession<F extends string = string> {
  readonly ui: Ui<F>;
  warnings(): readonly Warning[];
  nextSteps(): readonly NextStep[];
  /**
   * Prints an error block on stderr (nothing in JSON mode), and annotates
   * the run with it in the github format.
   */
  error(error: CliError): void;
  /**
   * A check that failed with a code and a summary line: prints nothing, as
   * the command said it, and annotates the run in the github format.
   */
  failed(failure: { readonly code: ErrorCode; readonly message: Text }): void;
  /** Prints a raw line on stdout, such as --version. */
  raw(text: string): void;
  /**
   * Clears any spinner and shows the cursor again. In the github format it
   * then resumes workflow commands and writes the annotations, once.
   */
  close(): void;
}

/** Blank-line state, shared by stdout and stderr when both are one terminal. */
interface Screen {
  started: boolean;
  lastBlank: boolean;
}

class Channel {
  readonly look: Look | null;
  constructor(
    readonly stream: OutputStream,
    readonly mode: StreamMode,
    runner: string,
    private readonly screen: Screen,
    private readonly around: (write: () => void) => void,
  ) {
    this.look = mode.kind === "json" ? null : lookOf(mode, runner);
  }

  print(lines: readonly string[], blankBefore = false): void {
    if (this.look === null) return;
    if (blankBefore) this.blank();
    this.around(() => {
      if (!this.screen.started && this.look?.pretty === true) {
        this.stream.write("\n");
        this.screen.lastBlank = true;
      }
      this.screen.started = true;
      for (const line of lines) {
        if (line === "" && this.screen.lastBlank) continue;
        this.stream.write(`${line}\n`);
        this.screen.lastBlank = line === "";
      }
    });
  }

  /** A prompt writes to the stream itself: the screen no longer ends blank. */
  prompted(): void {
    this.print([]);
    this.screen.lastBlank = false;
  }

  blank(): void {
    if (this.look === null || !this.screen.started || this.screen.lastBlank)
      return;
    this.around(() => {
      this.stream.write("\n");
      this.screen.lastBlank = true;
    });
  }
}

export function createUi<F extends string>(options: UiOptions): UiSession<F> {
  const { modes } = options;
  const shared: Screen = { started: false, lastBlank: false };
  const oneTerminal = options.stdout.isTTY && options.stderr.isTTY;
  let spinner: Spinner | undefined;
  const around = (write: () => void): void => {
    spinner?.clear();
    write();
    spinner?.redraw();
  };
  const out = new Channel(
    options.stdout,
    modes.stdout,
    options.runner,
    shared,
    around,
  );
  const err = new Channel(
    options.stderr,
    modes.stderr,
    options.runner,
    oneTerminal ? shared : { started: false, lastBlank: false },
    around,
  );
  const warnings: Warning[] = [];
  let nextSteps: readonly NextStep[] = [];
  let busy = false;
  // The github format: GitHub reads no workflow command until the resume
  // command, so data in the run can't inject one (ADR-0021 §7).
  const github =
    options.format?.kind === "github" && modes.stdout.kind !== "json"
      ? { token: options.format.token, annotations: [] as Annotation[] }
      : undefined;
  if (github !== undefined)
    options.stdout.write(`${stopCommands(github.token)}\n`);
  let closed = false;

  const terminal = (): Terminal => {
    if (err.look === null) throw new Error("no terminal to prompt on");
    err.prompted();
    return {
      stdin: options.stdin,
      stderr: options.stderr,
      look: err.look,
      signal: options.signal,
    };
  };
  const exclusive = async <T>(
    what: string,
    work: () => Promise<T>,
  ): Promise<T> => {
    if (busy)
      throw new Error(`${what} started while a step or prompt was running`);
    busy = true;
    try {
      return await work();
    } finally {
      busy = false;
    }
  };
  /** Prints an answered prompt, so logs show every decision. */
  const answered = (
    message: Text,
    hint: Text | undefined,
    answer: Text,
  ): void => {
    const look = err.look;
    if (look === null) return;
    err.print(answerLines(message, hint, answer, look));
  };
  const flag = (name: string): unknown => options.flags[name];
  const unaskable = (): Unaskable | undefined =>
    modes.stdout.kind === "json"
      ? "json"
      : options.yes
        ? "yes"
        : modes.interactive
          ? undefined
          : "no-terminal";

  const ui: Ui<F> = {
    header(tagline) {
      if (out.look) out.print(headerLines(options.version, tagline, out.look));
    },
    line(symbol, text, details = [], lineOptions = {}) {
      if (out.look)
        out.print([
          ...lineLines(
            symbol,
            text,
            details,
            out.look,
            out.look.pretty ? (lineOptions.indent ?? 0) : 0,
            lineOptions.joined === true
              ? "joined"
              : lineOptions.separated === true
                ? "separated"
                : lineOptions.spaced === true,
          ),
          ...(lineOptions.fix === undefined
            ? []
            : fixLines(lineOptions.fix, out.look)),
        ]);
    },
    section(title, rows, sectionOptions) {
      if (out.look)
        out.print(sectionLines(title, rows, out.look, sectionOptions));
    },
    plan(title, items, unchanged, ending) {
      if (out.look)
        out.print(planLines(title, items, unchanged, out.look, ending));
    },
    changes(title, items) {
      if (out.look) out.print(changesLines(title, items, out.look));
    },
    fields(entries) {
      if (out.look) out.print(fieldsLines(entries, out.look));
    },
    note(text, noteOptions = {}) {
      if (out.look)
        out.print(
          noteLines(text, out.look, noteOptions.link),
          noteOptions.under !== true,
        );
    },
    aside(text, asideOptions = {}) {
      const channel = asideOptions.stderr === true ? err : out;
      if (channel.look)
        channel.print(
          asideLines(text, channel.look, asideOptions.quiet === true),
        );
    },
    blank() {
      out.blank();
    },
    warn(warning) {
      warnings.push(warning);
      if (out.look) out.print(warningLines([warning], warning.fix, out.look));
    },
    warnUnder(list, fix) {
      warnings.push(...list);
      if (out.look && list.length > 0)
        out.print(warningLines(list, fix, out.look, true));
    },
    warnAll(list, fix) {
      warnings.push(...list);
      if (out.look && list.length > 0)
        out.print(warningLines(list, fix, out.look));
    },
    next(steps, nextOptions = {}) {
      if (nextSteps.length > 0) throw new Error("next() called twice");
      nextSteps = steps;
      if (out.look && steps.length > 0 && nextOptions.said !== true)
        out.print(nextLines(steps, out.look, nextOptions.wide === true), true);
    },
    logLine(line) {
      if (out.look) out.print(logLines(line, out.look));
    },
    record(value) {
      if (modes.stdout.kind === "json")
        options.stdout.write(`${JSON.stringify(value)}\n`);
    },
    annotate(annotation) {
      github?.annotations.push(annotation);
    },

    async step(label, work, stepOptions = {}) {
      return exclusive("a step", async () => {
        const look = err.look;
        if (
          look?.pretty === true &&
          modes.stderr.kind === "pretty" &&
          modes.stderr.live
        ) {
          spinner = new Spinner(
            (text) => {
              options.stderr.write(text);
            },
            look,
            label,
          );
        } else if (look !== null && stepOptions.still !== undefined) {
          err.print(asideLines(stepOptions.still, look, true));
        }
        try {
          // A signal ends the step even when its work doesn't listen for it.
          return await Promise.race([
            work({
              retrying(message) {
                if (err.look)
                  err.print(lineLines("retrying", message, [], err.look));
              },
              progress(text) {
                spinner?.relabel(text);
              },
            }),
            abortion(options.signal),
          ]);
        } finally {
          spinner?.stop();
          spinner = undefined;
        }
      });
    },

    async confirm(prompt) {
      return exclusive("a prompt", async () => {
        const hint = prompt.default ? "Y/n" : "y/N";
        const show = (yes: boolean): void => {
          answered(prompt.message, hint, t.command(yes ? "yes" : "no"));
        };
        if (options.yes) {
          show(true);
          return true;
        }
        if (!modes.interactive)
          throw new NeedsAnswerError(
            prompt.message,
            undefined,
            false,
            undefined,
            prompt.tries,
          );
        const term = terminal();
        const asked = promptPieces(prompt.message, hint, term.look);
        for (;;) {
          const typed = await readLine(term, asked);
          const rows = promptRows(asked, typed, term.look);
          const reply = typed.trim().toLowerCase();
          const yes =
            reply === ""
              ? prompt.default
              : ["y", "yes"].includes(reply)
                ? true
                : ["n", "no"].includes(reply)
                  ? false
                  : undefined;
          if (yes !== undefined) {
            rewriteAnswered(
              options.stderr,
              answerLines(
                prompt.message,
                hint,
                t.command(yes ? "yes" : "no"),
                term.look,
              ),
              rows,
            );
            return yes;
          }
          rewriteAnswered(
            options.stderr,
            answerLines(prompt.message, hint, t.bad(reply), term.look),
            rows,
          );
        }
      });
    },

    async input(prompt) {
      return exclusive("a prompt", async () => {
        const shown = (value: string): Span =>
          prompt.answer === undefined
            ? t.subject(value)
            : t[prompt.answer](value);
        const given = flag(prompt.flag);
        if (typeof given === "string") {
          const problem = prompt.validate?.(given);
          if (problem !== undefined)
            throw new BadArgumentError(`--${prompt.flag}`, problem);
          const value = prompt.normalize?.(given) ?? given;
          answered(prompt.message, prompt.hint, shown(value));
          return value;
        }
        if (options.yes) {
          if (prompt.default === undefined)
            throw new NeedsAnswerError(prompt.message, prompt.flag, false);
          answered(prompt.message, prompt.hint, shown(prompt.default));
          return prompt.default;
        }
        if (!modes.interactive) {
          throw new NeedsAnswerError(
            prompt.message,
            prompt.flag,
            prompt.default !== undefined,
          );
        }
        const term = terminal();
        const asked = promptPieces(prompt.message, prompt.hint, term.look);
        for (;;) {
          const raw = await readLine(term, asked);
          const rows = promptRows(asked, raw, term.look);
          const typed = raw.trim();
          const value = typed === "" ? (prompt.default ?? "") : typed;
          const problem =
            value === "" ? "needs an answer" : prompt.validate?.(value);
          const canonical =
            problem === undefined
              ? (prompt.normalize?.(value) ?? value)
              : value;
          rewriteAnswered(
            options.stderr,
            answerLines(
              prompt.message,
              prompt.hint,
              problem === undefined ? shown(canonical) : t.bad(value),
              term.look,
            ),
            rows,
          );
          if (problem === undefined) return canonical;
          const what =
            value === ""
              ? itemsOf(problem)
              : [t.subject(value), " ", ...itemsOf(problem)];
          err.print(lineLines("failed", what, [], term.look, 2, false, true));
        }
      });
    },

    async choose(prompt) {
      return exclusive("a prompt", async () => {
        const pick = (
          picked: readonly boolean[],
        ): readonly (typeof prompt.choices)[number]["value"][] =>
          prompt.choices
            .filter((_, i) => picked[i] === true)
            .map((choice) => choice.value);
        const summary = (picked: readonly boolean[]): Text => [
          `${String(picked.filter(Boolean).length)} of ${String(prompt.choices.length)} selected `,
          t.symbol("done"),
        ];
        const given = flag(prompt.flag);
        if (typeof given === "string") {
          const labels = given
            .split(",")
            .map((label) => label.trim())
            .filter((label) => label !== "");
          const unknown = labels.find(
            (label) => !prompt.choices.some((choice) => choice.label === label),
          );
          if (unknown !== undefined) {
            throw new BadArgumentError(`--${prompt.flag}`, [
              "names ",
              t.subject(unknown),
              ", which isn't one of the choices",
            ]);
          }
          const picked = prompt.choices.map((choice) =>
            labels.includes(choice.label),
          );
          answered(prompt.message, undefined, summary(picked));
          return pick(picked);
        }
        const defaults = prompt.choices.map((choice) => choice.chosen);
        if (options.yes) {
          // What --yes leaves out is listed as the question shows it, so
          // nothing is skipped without a word (ADR-0014 §5).
          const look = err.look;
          if (look !== null && defaults.some((chosen) => !chosen))
            err.print([
              ...choiceLines(prompt.message, prompt.choices, defaults, look),
              paintPieces(
                promptPieces(summary(defaults), undefined, look),
                look,
              ),
            ]);
          else answered(prompt.message, undefined, summary(defaults));
          return pick(defaults);
        }
        if (!modes.interactive)
          throw new NeedsAnswerError(
            prompt.message,
            prompt.flag,
            true,
            prompt.choices
              .filter((choice) => choice.chosen)
              .map((choice) => choice.label)
              .join(","),
          );
        const term = terminal();
        const picked = await readChoices(term, prompt.message, prompt.choices, {
          ...(prompt.footer === undefined ? {} : { footer: prompt.footer }),
          ...(prompt.required === undefined
            ? {}
            : { required: prompt.required }),
        });
        err.print([
          paintPieces(
            [...promptPieces(summary(picked), undefined, term.look)],
            term.look,
          ),
        ]);
        return pick(picked);
      });
    },

    async secret(prompt) {
      return exclusive("a prompt", async () => {
        if (unaskable() !== undefined)
          throw new Error("a secret prompt can't be asked in this run");
        const term = terminal();
        const asked = promptPieces(prompt.message, prompt.hint, term.look);
        let problem = prompt.refused;
        for (;;) {
          if (problem !== undefined)
            err.print(
              lineLines("failed", problem, [], term.look, 2, false, true),
            );
          const value = (await readLine(term, asked, true)).trim();
          rewriteAnswered(
            options.stderr,
            answerLines(
              prompt.message,
              prompt.hint,
              value === "" ? [] : t.detail("entered"),
              term.look,
            ),
            promptRows(asked, "", term.look),
          );
          problem = prompt.validate(value);
          if (problem === undefined) return value;
        }
      });
    },

    async browse(url, lead) {
      if (modes.stderr.kind === "json") {
        options.stderr.write(`${escapeData(url)}\n`);
        return;
      }
      const opened =
        modes.interactive && (await options.openBrowser?.(url)) === true;
      const look = err.look;
      if (look !== null)
        err.print([
          ...asideLines(opened ? lead.opened : lead.manual, look, false),
          ...asideLines(t.link(url), look, false),
        ]);
    },

    unaskable,
    interactive: () => modes.interactive,
  };

  return {
    ui,
    warnings: () => warnings,
    nextSteps: () => nextSteps,
    error(error) {
      if (err.look) err.print(errorLines(error, err.look), true);
      if (github !== undefined && !reported(github.annotations, error.code))
        github.annotations.push(errorAnnotation(error));
    },
    failed(failure) {
      if (github !== undefined && !reported(github.annotations, failure.code))
        github.annotations.push(failureAnnotation(failure));
    },
    raw(text) {
      if (out.look) out.print([plainText(text)]);
    },
    close() {
      spinner?.stop();
      spinner = undefined;
      if (github === undefined || closed) return;
      closed = true;
      options.stdout.write(
        [
          resumeCommands(github.token),
          ...github.annotations.map((a) => workflowCommand(a, options.runner)),
        ]
          .map((line) => `${line}\n`)
          .join(""),
      );
    },
  };
}

/** Rejects with a CancelledError when the signal aborts. */
function abortion(signal: AbortSignal): Promise<never> {
  return new Promise((_, reject) => {
    const cancel = (): void => {
      reject(
        new CancelledError(signal.reason === "SIGTERM" ? "SIGTERM" : "SIGINT"),
      );
    };
    if (signal.aborted) cancel();
    else signal.addEventListener("abort", cancel, { once: true });
  });
}

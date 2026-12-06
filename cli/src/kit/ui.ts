// The Ui every command prints and asks through (ADR-0006 §3.2). Commands
// never see the mode: every mode comes from the same calls.
import {
  errorLines,
  fieldsLines,
  headerLines,
  lineLines,
  nextLines,
  noteLines,
  planLines,
  sectionLines,
  type NextStep,
  type PlanItem,
  type Row,
  type SectionOptions,
} from "./blocks.js";
import type { WarningCode } from "./codes.js";
import {
  BadArgumentError,
  CancelledError,
  NeedsAnswerError,
  plainText,
  type CliError,
  type JsonObject,
} from "./errors.js";
import type { InputStream, Modes, OutputStream, StreamMode } from "./mode.js";
import {
  promptPieces,
  readChoices,
  readLine,
  rewriteAnswered,
  type Choice,
  type Terminal,
} from "./prompt.js";
import { lookOf, paintPieces, piece, piecesOf, type Look } from "./render.js";
import { Spinner } from "./spinner.js";
import { itemsOf, t, type Span, type SymbolName, type Text } from "./text.js";

export interface Warning {
  readonly code: WarningCode;
  readonly message: Text;
  /** An RFC 6901 pointer into the document, like the spec's Problem. */
  readonly at?: string;
  /** More facts for --json. */
  readonly details?: JsonObject;
}

export interface Step {
  /** ↻ Can't reach the hub, trying again in 2s (2 of 5) */
  retrying(message: Text): void;
}

export interface ConfirmPrompt {
  readonly message: Text;
  /** Shown as (Y/n) or (y/N). Anything that changes a hub defaults to false. */
  readonly default: boolean;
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
}
export interface ChoosePrompt<T, F extends string> {
  readonly message: Text;
  readonly choices: readonly Choice<T>[];
  /** Answered by a comma-separated list of labels: --actions a,b */
  readonly flag: F;
}

export interface Ui<FlagName extends string = string> {
  // Results, on stdout.
  header(tagline: Text): void;
  line(symbol: SymbolName | null, text: Text, details?: readonly Text[]): void;
  section(
    title: Text | null,
    rows: readonly Row[],
    options?: SectionOptions,
  ): void;
  plan(title: Text, items: readonly PlanItem[], unchanged: number): void;
  fields(entries: readonly (readonly [key: string, value: Text])[]): void;
  note(text: Text): void;
  blank(): void;

  // Printed, and also collected into the JSON object.
  warn(warning: Warning): void;
  next(steps: readonly NextStep[]): void;

  // Progress, on stderr.
  step<T>(label: string, work: (step: Step) => Promise<T>): Promise<T>;

  // Prompts, on stderr.
  confirm(prompt: ConfirmPrompt): Promise<boolean>;
  input(prompt: InputPrompt<FlagName>): Promise<string>;
  choose<T>(prompt: ChoosePrompt<T, FlagName>): Promise<readonly T[]>;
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
}

/** What cli.ts needs besides the Ui: the collected JSON parts, errors, cleanup. */
export interface UiSession<F extends string = string> {
  readonly ui: Ui<F>;
  warnings(): readonly Warning[];
  nextSteps(): readonly NextStep[];
  /** Prints an error block on stderr (nothing in JSON mode). */
  error(error: CliError): void;
  /** Prints a raw line on stdout, such as --version. */
  raw(text: string): void;
  /** Clears any spinner and shows the cursor again. */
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

  const terminal = (): Terminal => {
    if (err.look === null) throw new Error("no terminal to prompt on");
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
    err.print([
      paintPieces(
        [
          ...promptPieces(message, hint, look),
          piece(" "),
          ...piecesOf(answer, look),
        ],
        look,
      ),
    ]);
  };
  const flag = (name: string): unknown => options.flags[name];

  const ui: Ui<F> = {
    header(tagline) {
      if (out.look) out.print(headerLines(options.version, tagline, out.look));
    },
    line(symbol, text, details = []) {
      if (out.look) out.print(lineLines(symbol, text, details, out.look));
    },
    section(title, rows, sectionOptions) {
      if (out.look)
        out.print(sectionLines(title, rows, out.look, sectionOptions));
    },
    plan(title, items, unchanged) {
      if (out.look) out.print(planLines(title, items, unchanged, out.look));
    },
    fields(entries) {
      if (out.look) out.print(fieldsLines(entries, out.look));
    },
    note(text) {
      if (out.look) out.print(noteLines(text, out.look), true);
    },
    blank() {
      out.blank();
    },
    warn(warning) {
      warnings.push(warning);
      if (out.look)
        out.print(lineLines("attention", warning.message, [], out.look));
    },
    next(steps) {
      if (nextSteps.length > 0) throw new Error("next() called twice");
      nextSteps = steps;
      if (out.look && steps.length > 0)
        out.print(nextLines(steps, out.look), true);
    },

    async step(label, work) {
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
        }
        try {
          // A signal ends the step even when its work doesn't listen for it.
          return await Promise.race([
            work({
              retrying(message) {
                if (err.look)
                  err.print(lineLines("retrying", message, [], err.look));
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
          throw new NeedsAnswerError(prompt.message, undefined, false);
        const term = terminal();
        err.print([]);
        for (;;) {
          const reply = (
            await readLine(term, promptPieces(prompt.message, hint, term.look))
          )
            .trim()
            .toLowerCase();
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
              answerLine(
                term.look,
                prompt.message,
                hint,
                t.command(yes ? "yes" : "no"),
              ),
            );
            return yes;
          }
          rewriteAnswered(
            options.stderr,
            answerLine(term.look, prompt.message, hint, t.bad(reply)),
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
          answered(prompt.message, prompt.hint, shown(given));
          return given;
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
        err.print([]);
        for (;;) {
          const typed = (
            await readLine(
              term,
              promptPieces(prompt.message, prompt.hint, term.look),
            )
          ).trim();
          const value = typed === "" ? (prompt.default ?? "") : typed;
          const problem =
            value === "" ? "needs an answer" : prompt.validate?.(value);
          rewriteAnswered(
            options.stderr,
            answerLine(
              term.look,
              prompt.message,
              prompt.hint,
              problem === undefined ? shown(value) : t.bad(value),
            ),
          );
          if (problem === undefined) return value;
          const what =
            value === ""
              ? itemsOf(problem)
              : [t.subject(value), " ", ...itemsOf(problem)];
          err.print(lineLines("failed", what, [], term.look, 2));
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
          answered(prompt.message, undefined, summary(defaults));
          return pick(defaults);
        }
        if (!modes.interactive)
          throw new NeedsAnswerError(prompt.message, prompt.flag, true);
        const term = terminal();
        err.print([]);
        const picked = await readChoices(term, prompt.message, prompt.choices);
        err.print([
          paintPieces(
            [...promptPieces(summary(picked), undefined, term.look)],
            term.look,
          ),
        ]);
        return pick(picked);
      });
    },
  };

  return {
    ui,
    warnings: () => warnings,
    nextSteps: () => nextSteps,
    error(error) {
      if (err.look) err.print(errorLines(error, err.look), true);
    },
    raw(text) {
      if (out.look) out.print([plainText(text)]);
    },
    close() {
      spinner?.stop();
      spinner = undefined;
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

function answerLine(
  look: Look,
  message: Text,
  hint: Text | undefined,
  answer: Text,
): string {
  return paintPieces(
    [
      ...promptPieces(message, hint, look),
      piece(" "),
      ...piecesOf(answer, look),
    ],
    look,
  );
}

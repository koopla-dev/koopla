// Routing: the longest registered command path in the leading words, then
// strict flag parsing with node:util parseArgs (ADR-0006 §4).
import { parseArgs, type ParseArgsOptionsConfig } from "node:util";
import {
  BadArgumentError,
  FormatError,
  formatUses,
  UnknownCommandError,
  UnknownFlagError,
  t,
  type OutputFormat,
} from "../kit/index.js";
import {
  nameOf,
  type Command,
  type FlagSpec,
  type FlagSpecs,
  type FlagValues,
} from "./command.js";
import { closest, distance } from "./suggest.js";

/** Flags every command takes. A command can't define one of these. */
export const globalFlags = {
  json: { type: "boolean", help: "Print one JSON object on stdout" },
  "no-color": {
    type: "boolean",
    help: "Print words instead of symbols and colour",
  },
  yes: {
    type: "boolean",
    short: "y",
    help: "Answer yes, or the default, to every question",
  },
  help: { type: "boolean", short: "h", help: "Show this help" },
} as const satisfies FlagSpecs;

/** Flags only koopla itself takes, with no command. */
export const rootFlags = {
  version: { type: "boolean", short: "v", help: "Print the version" },
} as const satisfies FlagSpecs;

export interface Globals {
  readonly json: boolean;
  readonly noColor: boolean;
  readonly yes: boolean;
}

export type Route =
  | { readonly kind: "help"; readonly command?: Command }
  | { readonly kind: "version" }
  | {
      readonly kind: "run";
      readonly command: Command;
      readonly args: readonly string[];
      readonly flags: FlagValues<FlagSpecs>;
      /** --format's value, for the kit: text unless the command declares more. */
      readonly format: OutputFormat;
    };

const FORMAT = "format";

/**
 * A command's own flags, with --format when it declares formats besides
 * text (ADR-0021 §7). Help lists the same.
 */
export function commandFlags(command: Command): FlagSpecs {
  if (command.formats.length === 0) return command.flags;
  const format: FlagSpec = {
    type: "string",
    value: `<${["text", ...command.formats].join("|")}>`,
    help: command.formats.map((f) => formatUses[f].help).join("; "),
  };
  return { ...command.flags, [FORMAT]: format };
}

/**
 * The global flags, read leniently, so even a usage error can be printed in
 * the mode the user asked for.
 */
export function globalsOf(argv: readonly string[]): Globals {
  const end = argv.indexOf("--");
  const before = end === -1 ? argv : argv.slice(0, end);
  return {
    json: before.includes("--json"),
    noColor: before.includes("--no-color"),
    yes: before.includes("--yes") || before.includes("-y"),
  };
}

const isGlobal = (token: string): boolean =>
  Object.entries(globalFlags).some(
    ([name, spec]) =>
      token === `--${name}` || ("short" in spec && token === `-${spec.short}`),
  );

export function route(
  argv: readonly string[],
  commands: readonly Command[],
): Route {
  const words: string[] = [];
  for (const token of argv) {
    if (token === "--" || (token.startsWith("-") && !isGlobal(token))) break;
    if (!token.startsWith("-")) words.push(token);
  }
  if (words.length === 0) {
    const flags = parse(
      argv,
      { ...globalFlags, ...rootFlags },
      undefined,
      false,
      argv,
    ).values;
    return flags["version"] === true && flags["help"] !== true
      ? { kind: "version" }
      : { kind: "help" };
  }
  const command = longestMatch(words, commands);
  if (command === undefined) throw unknownCommand(words, commands);

  const rest = [...argv];
  for (const word of command.path) rest.splice(rest.indexOf(word), 1);
  const name = nameOf(command);
  const { values, positionals } = parse(
    rest,
    { ...globalFlags, ...commandFlags(command) },
    name,
    true,
    argv,
  );
  if (values["help"] === true) return { kind: "help", command };
  const format = formatOf(command, values[FORMAT], values["json"] === true);

  const repeats = command.args.at(-1)?.repeats === true;
  const extra = repeats ? undefined : positionals[command.args.length];
  if (extra !== undefined) {
    throw new BadArgumentError(
      extra,
      ["isn't an argument ", t.koopla(...command.path), " takes"],
      name,
    );
  }
  const missing = command.args.find(
    (arg, i) => arg.required === true && positionals[i] === undefined,
  );
  if (missing !== undefined) {
    throw new BadArgumentError(`<${missing.name}>`, "is missing", name);
  }
  // parseArgs typed each value from the same specs (FlagValues mirrors it).
  // The command's own flags only: the globals and --format are run()'s.
  const flags = Object.fromEntries(
    Object.entries(values).filter(([key]) => key in command.flags),
  ) as FlagValues<FlagSpecs>;
  return { kind: "run", command, args: positionals, flags, format };
}

/** --format's value, checked against the command's formats and --json. */
function formatOf(
  command: Command,
  value: unknown,
  json: boolean,
): OutputFormat {
  if (command.formats.length === 0 || typeof value !== "string") return "text";
  if (value === "text") return "text";
  const format = command.formats.find((f) => f === value);
  if (format === undefined)
    throw new FormatError(nameOf(command), command.formats, {
      kind: "unknown",
      value,
    });
  if (json)
    throw new FormatError(nameOf(command), command.formats, {
      kind: "with-json",
      format,
    });
  return format;
}

function longestMatch(
  words: readonly string[],
  commands: readonly Command[],
): Command | undefined {
  return commands
    .filter((command) => command.path.every((word, i) => words[i] === word))
    .sort((a, b) => b.path.length - a.path.length)[0];
}

/**
 * Compares the leading words with every command path of the same length and
 * suggests the closest; on a tie, the longer path.
 */
function unknownCommand(
  words: readonly string[],
  commands: readonly Command[],
): UnknownCommandError {
  let best:
    | { input: string; suggestion: string; distance: number; length: number }
    | undefined;
  for (const command of commands) {
    const length = command.path.length;
    const input = words.slice(0, length).join(" ");
    const suggestion = closest(input, [nameOf(command)]);
    if (suggestion === undefined) continue;
    const d = distance(input, suggestion);
    if (
      best === undefined ||
      d < best.distance ||
      (d === best.distance && length > best.length)
    ) {
      best = { input, suggestion, distance: d, length };
    }
  }
  if (best !== undefined)
    return new UnknownCommandError(best.input, best.suggestion);
  const [first = "", second] = words;
  const isGroup = commands.some(
    (c) => c.path.length > 1 && c.path[0] === first,
  );
  return new UnknownCommandError(
    isGroup && second !== undefined ? `${first} ${second}` : first,
  );
}

interface Parsed {
  readonly values: Readonly<Record<string, unknown>>;
  readonly positionals: readonly string[];
}

function parse(
  args: readonly string[],
  specs: FlagSpecs,
  command: string | undefined,
  allowPositionals: boolean,
  argv: readonly string[],
): Parsed {
  const options: ParseArgsOptionsConfig = Object.fromEntries(
    Object.entries(specs).map(([name, spec]) => [
      name,
      {
        type: spec.type,
        ...(spec.short === undefined ? {} : { short: spec.short }),
        ...(spec.multiple === undefined ? {} : { multiple: spec.multiple }),
      },
    ]),
  );
  try {
    const { values, positionals } = parseArgs({
      args: [...args],
      options,
      strict: true,
      allowPositionals,
    });
    return { values, positionals };
  } catch (error) {
    throw parseError(error, specs, command, argv);
  }
}

function parseError(
  error: unknown,
  specs: FlagSpecs,
  command: string | undefined,
  argv: readonly string[],
): Error {
  if (!(error instanceof Error) || !("code" in error))
    return error instanceof Error ? error : new Error(String(error));
  const flag = /'(-{1,2}[^' ]+)/u.exec(error.message)?.[1];
  switch (error.code) {
    case "ERR_PARSE_ARGS_UNKNOWN_OPTION": {
      const typed = (flag ?? "").split("=")[0] ?? "";
      const names = Object.keys(specs).map((name) => `--${name}`);
      const suggestion = closest(typed, names);
      // The whole command line again, with the flag corrected.
      const corrected = argv.map((token) =>
        token === typed || token.startsWith(`${typed}=`)
          ? `${suggestion ?? typed}${token.slice(typed.length)}`
          : token,
      );
      return new UnknownFlagError(
        typed,
        command,
        suggestion === undefined
          ? undefined
          : { flag: suggestion, argv: corrected },
      );
    }
    case "ERR_PARSE_ARGS_INVALID_OPTION_VALUE": {
      const takesValue =
        flag !== undefined &&
        specs[flag.replace(/^-+/u, "")]?.type === "string";
      return new BadArgumentError(
        flag ?? "a flag",
        takesValue ? "needs a value" : "takes no value",
        command,
      );
    }
    case "ERR_PARSE_ARGS_UNEXPECTED_POSITIONAL": {
      const word = /'([^']+)'/u.exec(error.message)?.[1] ?? "";
      return command === undefined
        ? new UnknownCommandError(word)
        : new BadArgumentError(
            word,
            ["isn't an argument ", t.koopla(...command.split(" ")), " takes"],
            command,
          );
    }
    default:
      return error;
  }
}

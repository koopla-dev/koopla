// Help is generated from the registry and the flag specs, never written by
// hand, and printed with the same blocks as everything else (ADR-0006 §4).
import { plainText, t, type Row, type Text, type Ui } from "../kit/index.js";
import {
  groups,
  nameOf,
  type Command,
  type FlagSpec,
  type FlagSpecs,
  type Group,
  type Result,
} from "./command.js";
import { commandFlags, globalFlags } from "./route.js";

export const TAGLINE = "wire your apps together";
/** The command column of koopla --help, as on the artboard. */
const HELP_COLUMN = 17;
/** The gap after the widest flag, as sections use. */
const FLAG_GAP = 4;

/** Each group's heading in koopla --help. */
export const groupTitles: Readonly<Record<Group, string>> = {
  start: "Start",
  rules: "Rules",
  contracts: "Contracts",
  hub: "Hub",
};

/** koopla --help: commands by group; empty groups are hidden. */
export function rootHelp(ui: Ui, commands: readonly Command[]): Result {
  ui.header(TAGLINE);
  for (const group of groups) {
    const members = commands.filter((command) => command.group === group);
    if (members.length === 0) continue;
    ui.blank();
    ui.section(
      groupTitles[group],
      members.map((command) => ({
        cells: [nameOf(command), t.detail(command.summary)],
      })),
      { column: HELP_COLUMN },
    );
  }
  ui.blank();
  ui.section(null, [
    {
      cells: [
        [
          t.detail("koopla <command> --help for options"),
          t.detail("koopla.dev/docs"),
        ],
      ],
    },
  ]);
  return {
    commands: commands.map((command) => ({
      command: nameOf(command),
      group: command.group,
      summary: command.summary,
    })),
  };
}

/** koopla <command> --help: usage, arguments and flags. */
export function commandHelp(ui: Ui, command: Command): Result {
  const name = nameOf(command);
  const flags = commandFlags(command);
  const usage = usageOf(command);
  const docs = commandDocsUrl(command);

  ui.section([t.subject(`koopla ${name}`), t.detail(command.summary)], []);
  ui.blank();
  ui.section("Usage", [{ cells: [usage] }]);
  if (command.args.length > 0) {
    ui.blank();
    ui.section(
      "Arguments",
      command.args.map((arg) => ({
        cells: [`<${arg.name}>`, t.detail(arg.help)],
      })),
    );
  }
  // Options and Global options share one description column.
  const flagColumn =
    Math.max(
      ...Object.entries({ ...flags, ...globalFlags }).map(
        ([flag, spec]) => plainText(flagCell(flag, spec)).length,
      ),
    ) + FLAG_GAP;
  const flagRows = (specs: FlagSpecs): Row[] =>
    Object.entries(specs).map(([flag, spec]) => ({
      cells: [flagCell(flag, spec), t.detail(spec.help)],
    }));
  if (Object.keys(flags).length > 0) {
    ui.blank();
    ui.section("Options", flagRows(flags), { column: flagColumn });
  }
  ui.blank();
  ui.section("Global options", flagRows(globalFlags), { column: flagColumn });
  ui.blank();
  ui.section(null, [{ cells: [["Docs ", t.link(docs)]] }]);
  return {
    command: name,
    summary: command.summary,
    usage,
    args: command.args.map((arg) => ({
      name: arg.name,
      help: arg.help,
      required: arg.required === true,
      ...(arg.repeats === true ? { repeats: true } : {}),
    })),
    flags: Object.entries(flags).map(([flag, spec]) => ({
      flag: `--${flag}`,
      type: spec.type,
      help: spec.help,
    })),
    docs,
  };
}

/** The usage line: "koopla rules apply <dir> [flags]". */
export function usageOf(command: Command): string {
  return [
    "koopla",
    ...command.path,
    ...command.args.map((arg) => {
      const name = arg.repeats === true ? `${arg.name}...` : arg.name;
      return arg.required === true ? `<${name}>` : `[${name}]`;
    }),
    ...(Object.keys(commandFlags(command)).length > 0 ? ["[flags]"] : []),
  ].join(" ");
}

/** The command's docs page: its path joined with "-", as in rules-apply. */
export function commandSlug(command: Pick<Command, "path">): string {
  return command.path.join("-");
}

/** https://koopla.dev/docs/cli/rules-apply */
export function commandDocsUrl(command: Pick<Command, "path">): string {
  return `https://koopla.dev/docs/cli/${commandSlug(command)}`;
}

/** The placeholder help shows after a flag that takes a value. */
export function flagValue(spec: FlagSpec): string | undefined {
  return spec.type === "string" ? (spec.value ?? "<value>") : undefined;
}

/** A flag as help names it: "-y, --yes" or "--hub <url>". */
export function flagLabel(flag: string, spec: FlagSpec): string {
  const value = flagValue(spec);
  const short = spec.short === undefined ? "" : `-${spec.short}, `;
  return `${short}--${flag}${value === undefined ? "" : ` ${value}`}`;
}

/**
 * The label in help's flag column. A flag with no short name is indented, so
 * every long name lines up.
 */
function flagCell(flag: string, spec: FlagSpec): Text {
  const label = flagLabel(flag, spec);
  return spec.short === undefined ? `    ${label}` : label;
}

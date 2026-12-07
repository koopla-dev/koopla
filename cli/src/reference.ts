// @koopla/cli/reference: the command registry, the flags and the code
// catalogue as plain data, for the docs site's CLI reference and error pages
// (ADR-0028 §6). It is for the docs build, not a stable API: its shape
// follows what the site needs. Importing it runs no command and touches no
// process; typescript still loads only inside a command's run.
import { commands } from "./commands/index.js";
import {
  codeSlug,
  docsUrl,
  errorCodes,
  warningCodes,
  type ErrorCode,
  type OutputFormat,
  type WarningCode,
} from "./kit/index.js";
import {
  commandDocsUrl,
  commandFlags,
  commandSlug,
  flagLabel,
  flagValue,
  globalFlags,
  groups,
  groupTitles,
  nameOf,
  usageOf,
  type FlagSpecs,
  type Group,
} from "./router/index.js";

export { docsUrl };
export type { ErrorCode, Group, OutputFormat, WarningCode };

export interface ReferenceFlag {
  /** "--dry-run" */
  readonly name: string;
  /** "-n", when it has a short name. */
  readonly short?: string;
  /** The value's placeholder, such as "<url>", when it takes a value. */
  readonly value?: string;
  readonly type: "string" | "boolean";
  readonly help: string;
  /** It may be given more than once. */
  readonly multiple: boolean;
  /** As help names it: "-n, --dry-run" or "--hub <url>". */
  readonly label: string;
}

export interface ReferenceArg {
  readonly name: string;
  readonly help: string;
  readonly required: boolean;
  /** It takes every positional from here on, shown as [id...]. */
  readonly repeats: boolean;
}

export interface ReferenceCommand {
  /** ["rules", "apply"] */
  readonly path: readonly string[];
  /** "rules apply" */
  readonly name: string;
  /** "rules-apply": its page is /docs/cli/<slug>. */
  readonly slug: string;
  readonly docsUrl: string;
  readonly group: Group;
  /** The group's heading in koopla --help, such as "Rules". */
  readonly groupTitle: string;
  /** Its line in koopla --help. */
  readonly summary: string;
  /** "koopla rules apply <dir> [flags]" */
  readonly usage: string;
  readonly args: readonly ReferenceArg[];
  /** Its own flags, with --format when it has formats besides text. */
  readonly flags: readonly ReferenceFlag[];
  /** "text" first, then any it declares, such as "github". */
  readonly formats: readonly OutputFormat[];
}

export interface ReferenceCode {
  readonly code: ErrorCode | WarningCode;
  readonly kind: "error" | "warning";
  readonly summary: string;
  /** The exit code. Errors only. */
  readonly exit?: number;
  /** "hub-unreachable": its page is /docs/errors/<slug>. */
  readonly slug: string;
  readonly docsUrl: string;
}

export interface Reference {
  /** The help groups in koopla --help's order, empty ones too. */
  readonly groups: readonly { readonly group: Group; readonly title: string }[];
  /** Every command, in koopla --help's order. */
  readonly commands: readonly ReferenceCommand[];
  /** The flags every command takes. */
  readonly globalFlags: readonly ReferenceFlag[];
  /** Every error code, then every warning code, in the catalogue's order. */
  readonly codes: readonly ReferenceCode[];
}

/** The reference, built afresh from the registry and the catalogue. */
export function reference(): Reference {
  return {
    groups: groups.map((group) => ({ group, title: groupTitles[group] })),
    commands: commands.map((command) => ({
      path: [...command.path],
      name: nameOf(command),
      slug: commandSlug(command),
      docsUrl: commandDocsUrl(command),
      group: command.group,
      groupTitle: groupTitles[command.group],
      summary: command.summary,
      usage: usageOf(command),
      args: command.args.map((arg) => ({
        name: arg.name,
        help: arg.help,
        required: arg.required === true,
        repeats: arg.repeats === true,
      })),
      flags: flagsOf(commandFlags(command)),
      formats: ["text", ...command.formats],
    })),
    globalFlags: flagsOf(globalFlags),
    codes: [
      ...Object.entries(errorCodes).map(([code, { exit, summary }]) =>
        codeOf(code as ErrorCode, "error", summary, exit),
      ),
      ...Object.entries(warningCodes).map(([code, { summary }]) =>
        codeOf(code as WarningCode, "warning", summary),
      ),
    ],
  };
}

function flagsOf(specs: FlagSpecs): ReferenceFlag[] {
  return Object.entries(specs).map(([flag, spec]) => {
    const value = flagValue(spec);
    return {
      name: `--${flag}`,
      ...(spec.short === undefined ? {} : { short: `-${spec.short}` }),
      ...(value === undefined ? {} : { value }),
      type: spec.type,
      help: spec.help,
      multiple: spec.multiple === true,
      label: flagLabel(flag, spec),
    };
  });
}

function codeOf(
  code: ErrorCode | WarningCode,
  kind: ReferenceCode["kind"],
  summary: string,
  exit?: number,
): ReferenceCode {
  return {
    code,
    kind,
    summary,
    ...(exit === undefined ? {} : { exit }),
    slug: codeSlug(code),
    docsUrl: docsUrl(code),
  };
}

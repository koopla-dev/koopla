// Output formats besides text, and the github format's annotations
// (ADR-0021 §7). A command reports what belongs to a file and line through
// Ui.annotate; this file writes them as GitHub workflow commands, so no
// command prints one itself.
import { docsUrl, type ErrorCode } from "./codes.js";
import type { CliError } from "./errors.js";
import { escapeData, paintPieces, piecesOf, type Look } from "./render.js";
import type { Text } from "./text.js";

/** How a run's output is written. text is every command's default. */
export const outputFormats = ["text", "github"] as const;
export type OutputFormat = (typeof outputFormats)[number];

/** What each format besides text is for, as help and errors say it. */
export const formatUses: Readonly<
  Record<Exclude<OutputFormat, "text">, { help: string; what: string }>
> = {
  github: {
    help: "github adds annotations to pull requests",
    what: "pull-request annotations",
  },
};

/** Something a run reports at a file and line, or about the run itself. */
export interface Annotation {
  readonly level: "error" | "warning" | "notice";
  /** Where it is. Without one, it shows on the run's summary page. */
  readonly location?: {
    /** Relative to the repository root. */
    readonly file: string;
    /** 1-based. */
    readonly line: number;
    readonly column?: number;
  };
  /** A subject and a verdict, short enough for a one-line header. */
  readonly title: string;
  /** One item per line. */
  readonly message: readonly Text[];
  /**
   * The error this annotation already reports, such as E-VERSION-CONFLICT
   * at /version. When the run ends in that error, the kit writes no second,
   * file-less annotation for it: one annotation per problem.
   */
  readonly reports?: ErrorCode;
}

/** Whether an annotation already reports the run's error. */
export function reported(
  annotations: readonly Annotation[],
  code: ErrorCode,
): boolean {
  return annotations.some((annotation) => annotation.reports === code);
}

/**
 * Plain text with UTF-8 glyphs: → and · stay, links keep their scheme, and
 * no ANSI is written.
 */
const LOOK: Look = {
  pretty: false,
  color: false,
  glyphs: true,
  width: null,
  runner: "koopla",
};

/** A line of text as an annotation shows it, with data made safe. */
function textOf(text: Text, runner: string): string {
  return paintPieces(piecesOf(text, { ...LOOK, runner }), LOOK);
}

/** A message escapes %, CR and LF (GitHub's workflow-command encoding). */
export function escapeMessage(text: string): string {
  return text
    .replaceAll("%", "%25")
    .replaceAll("\r", "%0D")
    .replaceAll("\n", "%0A");
}

/** A property value also escapes : and ,. */
export function escapeProperty(text: string): string {
  return escapeMessage(text).replaceAll(":", "%3A").replaceAll(",", "%2C");
}

/** ::error file=koopla.json,line=21,col=9,title=…::message */
export function workflowCommand(
  annotation: Annotation,
  runner: string,
): string {
  const { location } = annotation;
  const properties: [string, string][] = [];
  if (location !== undefined) {
    properties.push(
      ["file", escapeData(location.file)],
      ["line", String(location.line)],
    );
    if (location.column !== undefined)
      properties.push(["col", String(location.column)]);
  }
  properties.push(["title", escapeData(annotation.title)]);
  const message = annotation.message
    .map((line) => textOf(line, runner))
    .join("\n");
  return `::${annotation.level} ${properties
    .map(([key, value]) => `${key}=${escapeProperty(value)}`)
    .join(",")}::${escapeMessage(message)}`;
}

/** A thrown error: its code, then its headline, why and docs. */
export function errorAnnotation(error: CliError): Annotation {
  return {
    level: "error",
    title: error.code,
    message: [
      error.title,
      ...(error.why === undefined ? [] : [error.why]),
      docsUrl(error.code),
    ],
  };
}

/** A check that failed with a code and a summary line. */
export function failureAnnotation(failure: {
  readonly code: ErrorCode;
  readonly message: Text;
}): Annotation {
  return {
    level: "error",
    title: failure.code,
    message: [failure.message, docsUrl(failure.code)],
  };
}

/**
 * The github format's frame: GitHub reads no workflow command between
 * ::stop-commands::<token> and ::<token>::, so the run's data, some of it
 * from the pull request itself, can't inject one.
 */
export const stopCommands = (token: string): string =>
  `::stop-commands::${token}`;
export const resumeCommands = (token: string): string => `::${token}::`;

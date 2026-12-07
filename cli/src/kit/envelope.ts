// The --json object (ADR-0006 §6): ok first, then the command's result, then
// error, warnings and next. Written once, when the command ends.
import type { NextStep } from "./blocks.js";
import { lineLines } from "./blocks.js";
import { docsUrl, type ErrorCode } from "./codes.js";
import {
  plainText,
  type CliError,
  type JsonObject,
  type JsonValue,
} from "./errors.js";
import type { Look } from "./render.js";
import type { Text } from "./text.js";
import type { Warning } from "./ui.js";

const PLAIN: Look = {
  pretty: false,
  color: false,
  glyphs: false,
  width: null,
  runner: "koopla",
};

/** A line of text as JSON shows it: plain, details after ", ". */
export function jsonText(text: Text): string {
  return lineLines(null, text, [], PLAIN).join("");
}

export function warningJson(warning: Warning): JsonObject {
  return {
    code: warning.code,
    ...(warning.at === undefined ? {} : { at: warning.at }),
    message:
      warning.json ??
      (warning.fix === undefined
        ? jsonText(warning.message)
        : `${jsonText(warning.message)}. ${jsonText(warning.fix)}`),
    ...warning.details,
  };
}

export function nextJson(step: NextStep): string {
  return plainText(step.command);
}

/** The error object of a thrown CliError. */
export function errorJson(error: CliError): JsonObject {
  return {
    code: error.code,
    message: jsonText(error.title),
    ...(error.why === undefined ? {} : { why: jsonText(error.why) }),
    try: [
      ...(error.suggestion === undefined
        ? []
        : [
            {
              label: error.suggestion.label,
              command: plainText(error.suggestion.command),
            },
          ]),
      ...error.tries.map((attempt) => ({
        label: jsonText(attempt.label),
        ...(attempt.command === undefined
          ? {}
          : { command: plainText(attempt.command) }),
      })),
    ],
    docs: docsUrl(error.code),
    ...error.details,
  };
}

/** A failed check: what its output already said, and only JSON repeats. */
export interface CheckFailure {
  readonly code: ErrorCode;
  /** "4 breaking changes" */
  readonly message: Text;
  readonly why?: Text;
  /** What to do, as JSON's try: { label, command, … }. */
  readonly tries?: readonly JsonObject[];
}

/** The error object of a failed check: code, message, why, try and docs. */
export function failureJson(failure: CheckFailure): JsonObject {
  return {
    code: failure.code,
    message: jsonText(failure.message),
    ...(failure.why === undefined ? {} : { why: jsonText(failure.why) }),
    ...(failure.tries === undefined ? {} : { try: [...failure.tries] }),
    docs: docsUrl(failure.code),
  };
}

export interface EnvelopeParts {
  readonly result?: JsonObject;
  readonly error?: JsonObject;
  readonly warnings: readonly Warning[];
  readonly next: readonly NextStep[];
}

/** The whole object, as written to stdout: 2-space indent and a newline. */
export function envelope(parts: EnvelopeParts): string {
  const object: Record<string, JsonValue> = {
    ok: parts.error === undefined,
    ...parts.result,
    ...(parts.error === undefined ? {} : { error: parts.error }),
    warnings: parts.warnings.map(warningJson),
    next: parts.next.map(nextJson),
  };
  return `${JSON.stringify(object, null, 2)}\n`;
}

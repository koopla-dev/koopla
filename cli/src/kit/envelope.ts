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
      warning.fix === undefined
        ? jsonText(warning.message)
        : `${jsonText(warning.message)}. ${jsonText(warning.fix)}`,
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

/** The error object of a failed check: code, message and docs. */
export function failureJson(failure: {
  readonly code: ErrorCode;
  readonly message: Text;
}): JsonObject {
  return {
    code: failure.code,
    message: jsonText(failure.message),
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

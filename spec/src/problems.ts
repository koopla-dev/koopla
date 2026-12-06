import type { ErrorObject } from "ajv/dist/2020.js";
import { pointer } from "./jsonpointer.js";

/**
 * Which kind of rule a document breaks (ADR-0004 §1). The list is closed: a
 * new code goes into the ADR, the fixtures README and both checkers in one PR.
 */
export const Code = {
  /** The document breaks its kind's JSON Schema. */
  Schema: "schema",
  /** A $ref names nothing in the manifest (README §5 check 1). */
  UnresolvedRef: "unresolved_ref",
  /** An action's input does not declare "type": "object" (README §5 check 2). */
  InputNotObject: "input_not_object",
} as const;
export type Code = (typeof Code)[keyof typeof Code];

/** One thing wrong with a document. */
export interface Problem {
  readonly code: Code;
  /**
   * An RFC 6901 JSON Pointer into the checked document: the value that breaks
   * a rule, the member that is not allowed, or the object missing a required
   * member.
   */
  readonly at: string;
  /** For people. It is never compared. */
  readonly message: string;
}

// Keywords that only combine others. The keywords that failed inside them are
// the problems, so they are not problems themselves.
const combinators = new Set([
  "allOf",
  "anyOf",
  "oneOf",
  "not",
  "if",
  "then",
  "else",
  "$ref",
  "$dynamicRef",
]);

/** Turns Ajv's errors into problems by the rules of ADR-0004 §1. */
export function schemaProblems(
  errors: readonly ErrorObject[] | null | undefined,
): Problem[] {
  const problems: Problem[] = [];
  const add = (at: string, message: string): void => {
    problems.push({ code: Code.Schema, at, message });
  };

  for (const e of errors ?? []) {
    const message = e.message ?? e.keyword;
    if (e.propertyName !== undefined) {
      continue; // inside propertyNames: its propertyNames error is the problem
    }
    const params = e.params as Record<string, unknown>;
    switch (e.keyword) {
      case "additionalProperties":
        add(
          e.instancePath + pointer(String(params["additionalProperty"])),
          message,
        );
        break;
      case "unevaluatedProperties":
        add(
          e.instancePath + pointer(String(params["unevaluatedProperty"])),
          message,
        );
        break;
      case "propertyNames":
        add(e.instancePath + pointer(String(params["propertyName"])), message);
        break;
      case "not":
        // Nothing fails inside a not, so the not is the problem.
        add(e.instancePath, message);
        break;
      case "oneOf":
        // A oneOf that more than one branch matched has nothing failing
        // inside it. One that no branch matched does.
        if (params["passingSchemas"] !== null) {
          add(e.instancePath, message);
        }
        break;
      default:
        if (!combinators.has(e.keyword)) {
          add(e.instancePath, message);
        }
    }
  }
  return problems;
}

/** Sorts problems and drops duplicates, so the output is stable. */
export function sortProblems(problems: readonly Problem[]): Problem[] {
  const sorted = [...problems].sort(order);
  return sorted.filter((p, i) => {
    const previous = sorted[i - 1];
    return previous === undefined || order(previous, p) !== 0;
  });
}

function order(a: Problem, b: Problem): number {
  return (
    compare(a.at, b.at) ||
    compare(a.code, b.code) ||
    compare(a.message, b.message)
  );
}

function compare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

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

  // The codes of a rule checked against its apps' manifests (README §9).
  // Their problems point into the rule. Only the hub checks rules this way.

  /** The hub has no app that "on" or "call" names. */
  AppNotFound: "app_not_found",
  /**
   * The app's current manifest doesn't declare the event: "on" in a rule,
   * "event" in an event message.
   */
  EventNotFound: "event_not_found",
  /** The app's current manifest doesn't declare the action "call" names. */
  ActionNotFound: "action_not_found",
  /** An expression in "map" isn't JSONata. */
  MappingSyntax: "mapping_syntax",
  /** The action's input doesn't declare a field that "map" sets. */
  FieldNotFound: "field_not_found",
  /** A field the action's input requires has no entry in "map". */
  FieldRequired: "field_required",
  /** An expression reads a field the event's payload doesn't declare. */
  SourceNotFound: "source_not_found",
  /** On some sample of the payload, a field's value has the wrong shape. */
  TypeMismatch: "type_mismatch",
  /**
   * A required field's expression gives nothing when the event leaves out
   * what it may leave out.
   */
  ValueMissing: "value_missing",
  /** An expression fails, on a sample of the payload or on an event. */
  MappingError: "mapping_error",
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

/**
 * Plain messages for a schema's patterns, keyed by the pattern they replace
 * (see patterns.ts). A pattern it doesn't hold keeps Ajv's message.
 */
export type PatternMessages = ReadonlyMap<string, string>;

/**
 * Plain messages for the length limits of a name, keyed by the keyword that
 * sets the limit. Ajv reports the limit it read from the schema, so no number
 * is copied here. Outside propertyNames, Ajv's own message already names the
 * member and the limit.
 */
export const nameLengthMessages: Readonly<
  Record<"minLength" | "maxLength", (limit: number) => string>
> = {
  minLength: (limit) => `must be at least ${characters(limit)}`,
  maxLength: (limit) => `must be at most ${characters(limit)}`,
};

function characters(n: number): string {
  return n === 1 ? "1 character" : `${String(n)} characters`;
}

/**
 * Turns Ajv's errors into problems by the rules of ADR-0004 §1. A failed
 * pattern that patterns holds gets its plain message, and so does a name that
 * breaks a length limit (see nameLengthMessages).
 */
export function schemaProblems(
  errors: readonly ErrorObject[] | null | undefined,
  patterns: PatternMessages = new Map(),
): Problem[] {
  const problems: Problem[] = [];
  const add = (at: string, message: string): void => {
    problems.push({ code: Code.Schema, at, message });
  };
  const plain = (e: ErrorObject): string | undefined =>
    e.keyword === "pattern"
      ? patterns.get(String((e.params as Record<string, unknown>)["pattern"]))
      : undefined;
  const plainName = (e: ErrorObject): string | undefined => {
    if (e.keyword === "minLength" || e.keyword === "maxLength") {
      const limit = (e.params as Record<string, unknown>)["limit"];
      return typeof limit === "number"
        ? nameLengthMessages[e.keyword](limit)
        : undefined;
    }
    return plain(e);
  };

  // A name that breaks propertyNames is one problem, at the member. When the
  // name breaks rules with plain messages, such as a length limit or a
  // pattern, those messages are the problem's, in Ajv's order.
  const names = new Map<string, string[]>();
  for (const e of errors ?? []) {
    const message = e.propertyName === undefined ? undefined : plainName(e);
    if (e.propertyName !== undefined && message !== undefined) {
      const at = e.instancePath + pointer(e.propertyName);
      names.set(at, [...(names.get(at) ?? []), message]);
    }
  }

  for (const e of errors ?? []) {
    const message = plain(e) ?? e.message ?? e.keyword;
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
      case "propertyNames": {
        const at = e.instancePath + pointer(String(params["propertyName"]));
        add(at, names.get(at)?.join("; ") ?? message);
        break;
      }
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

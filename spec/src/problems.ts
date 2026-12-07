import type { ErrorObject } from "ajv/dist/2020.js";
import { pointer } from "./jsonpointer.js";
import {
  lengthMessages,
  type LengthMessages,
  type PlainMessages,
} from "./messages.js";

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
  /**
   * A pattern or a patternProperties name is outside the portable syntax
   * (README §5 check 3).
   */
  PatternNotPortable: "pattern_not_portable",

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
 * Turns Ajv's errors into problems by the rules of ADR-0004 §1. A failed
 * pattern or length limit that plain has a message for gets it. A name that
 * breaks a length limit gets the plain message in any schema, since Ajv's
 * message for it doesn't say what is wrong. An empty value that breaks
 * minLength gets no pattern problem, since it would only repeat that the value
 * is empty. Telling an empty value apart needs each error's data, so errors
 * come from an Ajv with verbose on.
 */
export function schemaProblems(
  errors: readonly ErrorObject[] | null | undefined,
  plain?: PlainMessages,
): Problem[] {
  const problems: Problem[] = [];
  const add = (at: string, message: string): void => {
    problems.push({ code: Code.Schema, at, message });
  };
  const plainMessage = (e: ErrorObject): string | undefined =>
    e.keyword === "pattern"
      ? plain?.patterns.get(
          String((e.params as Record<string, unknown>)["pattern"]),
        )
      : plain && lengthMessage(e, plain.lengths);
  const plainName = (e: ErrorObject): string | undefined =>
    lengthMessage(e, plain?.lengths ?? lengthMessages) ?? plainMessage(e);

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

  // The location of every empty value that breaks minLength.
  const empty = new Set(
    (errors ?? [])
      .filter(
        (e) =>
          e.keyword === "minLength" &&
          e.propertyName === undefined &&
          e.data === "",
      )
      .map((e) => e.instancePath),
  );

  for (const e of errors ?? []) {
    const message = plainMessage(e) ?? e.message ?? e.keyword;
    if (e.propertyName !== undefined) {
      continue; // inside propertyNames: its propertyNames error is the problem
    }
    if (e.keyword === "pattern" && empty.has(e.instancePath)) {
      continue; // the value is empty, which its minLength problem says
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

function lengthMessage(
  e: ErrorObject,
  lengths: LengthMessages,
): string | undefined {
  if (e.keyword !== "minLength" && e.keyword !== "maxLength") {
    return undefined;
  }
  const limit = (e.params as Record<string, unknown>)["limit"];
  return typeof limit === "number" ? lengths[e.keyword](limit) : undefined;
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

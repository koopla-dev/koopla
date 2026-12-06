/**
 * Standard Schema v1 (https://standardschema.dev): the schemas an app passes
 * to app.action and app.event, which type and parse values (ADR-0011 §2).
 *
 * @module
 */
import type { StandardSchemaV1 } from "@standard-schema/spec";
import type { Problem } from "./errors.js";

/** Whether value is a Standard Schema of version 1. */
export function isStandardSchema(value: unknown): value is StandardSchemaV1 {
  if (
    (typeof value !== "object" && typeof value !== "function") ||
    value === null
  ) {
    return false;
  }
  const props = (value as { "~standard"?: unknown })["~standard"];
  return (
    typeof props === "object" &&
    props !== null &&
    (props as { version?: unknown }).version === 1 &&
    typeof (props as { validate?: unknown }).validate === "function"
  );
}

export type Parsed =
  | { readonly ok: true; readonly value: unknown }
  | { readonly ok: false; readonly problems: readonly Problem[] };

/** Parses value with schema, so its defaults and transforms apply. */
export async function parse(
  schema: StandardSchemaV1,
  value: unknown,
): Promise<Parsed> {
  const result = await schema["~standard"].validate(value);
  return result.issues === undefined
    ? { ok: true, value: result.value }
    : { ok: false, problems: issueProblems(result.issues) };
}

/** Turns a schema's issues into problems with code "schema" and a JSON Pointer. */
export function issueProblems(
  issues: readonly StandardSchemaV1.Issue[],
): Problem[] {
  return issues.map((issue) => ({
    code: "schema",
    at: (issue.path ?? [])
      .map((segment) => {
        const key = typeof segment === "object" ? segment.key : segment;
        const text =
          typeof key === "symbol" ? (key.description ?? "") : String(key);
        return `/${text.replaceAll("~", "~0").replaceAll("/", "~1")}`;
      })
      .join(""),
    message: issue.message,
  }));
}

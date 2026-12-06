// Plain messages for the patterns of the spec's schemas, so a person reads
// "must be a semver version, such as 1.2.0" instead of a regular expression.
import manifestPatternTable from "../manifest.patterns.json" with { type: "json" };
import manifestSchema from "../manifest.schema.json" with { type: "json" };
import { isObject, resolve } from "./jsonpointer.js";
import type { PatternMessages } from "./problems.js";

/**
 * Builds the messages for one schema's patterns from a table keyed by the
 * JSON Pointer of each subschema that holds a pattern. The pattern itself is
 * read from the schema, so the table never copies a regular expression.
 *
 * @throws {Error} if a key names no subschema with a pattern: the table and
 * the schema disagree.
 */
export function patternMessages(
  schema: { readonly $id: string },
  table: Readonly<Record<string, string>>,
): PatternMessages {
  const messages = new Map<string, string>();
  for (const [at, message] of Object.entries(table)) {
    const found = resolve(schema, at);
    const pattern =
      found.found && isObject(found.value) ? found.value["pattern"] : undefined;
    if (typeof pattern !== "string") {
      const file = schema.$id.slice(schema.$id.lastIndexOf("/") + 1);
      throw new Error(`no pattern at "${at}" in ${file}`);
    }
    messages.set(pattern, message);
  }
  return messages;
}

/**
 * Every pattern in manifest.schema.json, with its message from
 * manifest.patterns.json, the table the Go checker reads too.
 */
export const manifestPatterns: PatternMessages = patternMessages(
  manifestSchema,
  manifestPatternTable,
);

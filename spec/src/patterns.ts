// Plain messages for the patterns of the spec's schemas, so a person reads
// "must be a semver version, such as 1.2.0" instead of a regular expression.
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

/** Every pattern in manifest.schema.json, with its message. */
export const manifestPatterns: PatternMessages = patternMessages(
  manifestSchema,
  {
    "/properties/version": "must be a semver version, such as 1.2.0",
    "/properties/group":
      "must have no control characters and no white space at either end",
    "/$defs/url":
      "must be an http or https URL without spaces, such as https://invoicer.example/koopla",
    "/$defs/appId":
      "must be lowercase letters and digits joined by single hyphens, starting with a letter, such as crm-sync",
    "/$defs/actionName":
      "must be snake_case, starting with a letter, such as void_invoice",
    "/$defs/eventName":
      "must be two snake_case parts joined by a dot, such as invoice.paid",
    "/$defs/schemaName":
      "must be letters, digits and underscores, starting with a letter, such as Invoice",
    "/$defs/schema/anyOf/1/properties/$ref":
      "must point into this manifest's schemas, such as #/schemas/Invoice",
  },
);

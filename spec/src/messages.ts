// Plain messages for the manifest schema's rules, so a person reads "must be
// a semver version, such as 1.2.0" instead of a regular expression, and "must
// be at most 40 characters" instead of the validator's wording.
import manifestMessageTable from "../manifest.messages.json" with { type: "json" };
import manifestSchema from "../manifest.schema.json" with { type: "json" };
import { isObject, resolve } from "./jsonpointer.js";

/**
 * Plain messages for a schema's patterns, keyed by the pattern they replace.
 * A pattern it doesn't hold keeps Ajv's message.
 */
export type PatternMessages = ReadonlyMap<string, string>;

/** The keywords that set a length limit on a string. */
export type LengthKeyword = "minLength" | "maxLength";

/**
 * Plain messages for length limits, by the keyword that sets the limit. Each
 * says the limit Ajv read from the schema, so no number is copied.
 */
export type LengthMessages = Readonly<
  Record<LengthKeyword, (limit: number) => string>
>;

/** The plain messages a schema's failures get instead of Ajv's. */
export interface PlainMessages {
  readonly patterns: PatternMessages;
  readonly lengths: LengthMessages;
}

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

/** A message in the singular, for a limit of 1, and in the plural. */
interface Plural {
  readonly one: string;
  readonly other: string;
}

function plural(message: Plural): (limit: number) => string {
  return (limit) =>
    (limit === 1 ? message.one : message.other).replaceAll(
      "{limit}",
      String(limit),
    );
}

/**
 * The plain message for every length limit, from manifest.messages.json. A
 * name that breaks a length limit gets it in any schema; any other value only
 * in the manifest schema (see manifestMessages).
 */
export const lengthMessages: LengthMessages = {
  minLength: plural(manifestMessageTable.lengths.minLength),
  maxLength: plural(manifestMessageTable.lengths.maxLength),
};

/**
 * The plain messages of manifest.schema.json: every pattern, with its message
 * from manifest.messages.json, and every length limit. The Go checker reads
 * the same table.
 */
export const manifestMessages: PlainMessages = {
  patterns: patternMessages(manifestSchema, manifestMessageTable.patterns),
  lengths: lengthMessages,
};

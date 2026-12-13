/**
 * One OpenAPI schema → the manifest's dialect, JSON Schema 2020-12 (ADR-0037
 * §5.3). Pure: it reads the document and reports problems, and does nothing
 * else.
 *
 * @module
 */
import { isObject, resolveLocal } from "./document.js";
import { AdapterError } from "./errors.js";

/** The only dialect a manifest's schemas are written in. */
const dialect2020 = "https://json-schema.org/draft/2020-12/schema";

// The keywords kept (ADR-0037 §5.3): the 2020-12 applicator, validation,
// unevaluated, format-annotation, content and meta-data vocabularies, and
// $ref. Everything else is dropped.
const oneSchema = new Set([
  "items",
  "contains",
  "additionalProperties",
  "propertyNames",
  "if",
  "then",
  "else",
  "not",
  "unevaluatedItems",
  "unevaluatedProperties",
  "contentSchema",
]);
const listOfSchemas = new Set(["prefixItems", "allOf", "anyOf", "oneOf"]);
const mapOfSchemas = new Set([
  "properties",
  "patternProperties",
  "dependentSchemas",
]);
const data = new Set([
  "type",
  "const",
  "enum",
  "multipleOf",
  "maximum",
  "exclusiveMaximum",
  "minimum",
  "exclusiveMinimum",
  "maxLength",
  "minLength",
  "pattern",
  "maxItems",
  "minItems",
  "uniqueItems",
  "maxContains",
  "minContains",
  "maxProperties",
  "minProperties",
  "required",
  "dependentRequired",
  "format",
  "contentEncoding",
  "contentMediaType",
  "title",
  "description",
  "default",
  "deprecated",
  "readOnly",
  "writeOnly",
  "examples",
]);

const componentRef = /^#\/components\/schemas\/(.+)$/;
const schemaName = /^[A-Za-z][A-Za-z0-9_]*$/;
const maxSchemaName = 64;

/** Where a schema sits, for the errors it causes. */
export interface Site {
  /** The action it belongs to. */
  readonly action: string;
  /** A JSON Pointer into the OpenAPI document. */
  readonly at: string;
}

/** Writes a JSON Pointer token. */
export function token(text: string): string {
  return text.replaceAll("~", "~0").replaceAll("/", "~1");
}

/**
 * Converts schemas of one document. Each `convert` call rewrites one schema
 * and notes the component schemas it reaches; `schemas()` then converts those,
 * and what they reach in turn.
 */
export class SchemaConverter {
  readonly errors: AdapterError[] = [];
  private readonly reachedNames = new Map<string, string>();
  private readonly queue: string[] = [];
  private readonly done = new Map<string, unknown>();

  constructor(
    private readonly document: unknown,
    private readonly oas31: boolean,
  ) {}

  /** Rewrites one schema, which sits at `site`. */
  convert(node: unknown, site: Site): unknown {
    if (typeof node === "boolean") {
      return node;
    }
    if (!isObject(node)) {
      this.fail("ref_unsupported", site, "is not a schema");
      return {};
    }
    const out: Record<string, unknown> = {};
    if (typeof node["$ref"] === "string") {
      out["$ref"] = this.reference(node["$ref"], site);
      if (!this.oas31) {
        return out; // 3.0 ignores the siblings of a $ref
      }
    }
    if (this.oas31 && "$schema" in node && node["$schema"] !== dialect2020) {
      this.fail(
        "dialect_unsupported",
        site,
        `uses the dialect ${String(node["$schema"])}: only JSON Schema 2020-12 is read`,
      );
    }
    for (const [keyword, value] of Object.entries(node)) {
      if (oneSchema.has(keyword)) {
        if (!Array.isArray(value)) {
          out[keyword] = this.convert(value, child(site, keyword));
        }
      } else if (listOfSchemas.has(keyword) && Array.isArray(value)) {
        out[keyword] = value.map((sub, i) =>
          this.convert(sub, child(site, keyword, String(i))),
        );
      } else if (mapOfSchemas.has(keyword) && isObject(value)) {
        out[keyword] = Object.fromEntries(
          Object.entries(value).map(([name, sub]) => [
            name,
            this.convert(sub, child(site, keyword, name)),
          ]),
        );
      } else if (data.has(keyword)) {
        out[keyword] = value;
      }
    }
    return this.oas31 ? out : fromOpenAPI30(node, out);
  }

  /**
   * Converts every component schema reached so far, and the ones those
   * reach, and returns them by their manifest names.
   */
  schemas(): Record<string, unknown> {
    for (
      let name = this.queue.shift();
      name !== undefined;
      name = this.queue.shift()
    ) {
      const component = this.reachedNames.get(name) ?? "";
      const at = `/components/schemas/${token(component)}`;
      const schema = resolveLocal(this.document, `#${at}`);
      this.done.set(name, this.convert(schema, { action: "", at }));
    }
    return Object.fromEntries(
      [...this.done].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
    );
  }

  /** Follows a schema's `$ref`s to the schema they end at, or undefined for a loop or a dead end. */
  resolve(node: unknown): unknown {
    const seen = new Set<string>();
    let current = node;
    while (isObject(current) && typeof current["$ref"] === "string") {
      const ref = current["$ref"];
      if (seen.has(ref)) {
        return undefined;
      }
      seen.add(ref);
      current = resolveLocal(this.document, ref);
    }
    return current;
  }

  private reference(ref: string, site: Site): string {
    const match = componentRef.exec(ref);
    const component = match?.[1] === undefined ? undefined : unescape(match[1]);
    if (
      component === undefined ||
      resolveLocal(this.document, ref) === undefined
    ) {
      this.fail(
        "ref_unsupported",
        site,
        `refers to ${ref}: only #/components/schemas/<Name> that the document defines is read`,
      );
      return "#/schemas/Unresolved";
    }
    const name = component.replaceAll(/[^A-Za-z0-9_]/g, "_");
    if (!schemaName.test(name) || name.length > maxSchemaName) {
      this.fail(
        "schema_name_invalid",
        site,
        `names the schema "${component}", which can't be written as a manifest schema name (letters, digits and underscores, starting with a letter, at most ${String(maxSchemaName)} characters)`,
      );
    } else if (!this.reachedNames.has(name)) {
      this.reachedNames.set(name, component);
      this.queue.push(name);
    } else if (this.reachedNames.get(name) !== component) {
      this.fail(
        "schema_name_invalid",
        site,
        `names the schema "${component}", and "${this.reachedNames.get(name) ?? ""}" is already written as ${name}`,
      );
    }
    return `#/schemas/${name}`;
  }

  private fail(
    code: "ref_unsupported" | "schema_name_invalid" | "dialect_unsupported",
    site: Site,
    why: string,
  ): void {
    this.errors.push(
      new AdapterError(code, `${site.at} ${why}`, {
        ...(site.action === "" ? {} : { action: site.action }),
        at: site.at,
      }),
    );
  }
}

function child(site: Site, ...tokens: string[]): Site {
  return {
    action: site.action,
    at: `${site.at}/${tokens.map(token).join("/")}`,
  };
}

function unescape(text: string): string {
  try {
    return decodeURIComponent(text).replaceAll("~1", "/").replaceAll("~0", "~");
  } catch {
    return text;
  }
}

/** OpenAPI 3.0's dialect in 2020-12: `nullable` and boolean exclusive bounds. */
function fromOpenAPI30(
  node: Record<string, unknown>,
  converted: Record<string, unknown>,
): Record<string, unknown> {
  const out = new Map(Object.entries(converted));
  const type = out.get("type");
  const values = out.get("enum");
  if (node["nullable"] === true) {
    if (typeof type === "string" && type !== "null") {
      out.set("type", [type, "null"]);
    }
    if (Array.isArray(values) && !(values as unknown[]).includes(null)) {
      out.set("enum", [...(values as unknown[]), null]);
    }
  }
  for (const [flag, bound] of [
    ["exclusiveMinimum", "minimum"],
    ["exclusiveMaximum", "maximum"],
  ] as const) {
    const limit = node[bound];
    if (node[flag] === true && typeof limit === "number") {
      out.set(flag, limit);
      out.delete(bound);
    } else if (typeof node[flag] === "boolean") {
      out.delete(flag);
    }
  }
  return Object.fromEntries(out);
}

// Checks that an mcp case is well formed (ADR-0025 §3.6). Only the
// conformance runner uses it: the hub translates tool lists, in Go
// (spec/mcptools), and no TypeScript code does.
import { isObject, resolve, tokens } from "./jsonpointer.js";
import { checkManifest } from "./validate.js";

/** The codes of a skipped tool (README §7), as mcptools.Codes lists them. */
export const mcpSkipCodes: readonly string[] = [
  "name_invalid",
  "name_collision",
  "keyword_unsupported",
  "schema_name_invalid",
  "schema",
  "unresolved_ref",
  "input_not_object",
  "pattern_not_portable",
];

// The members of an MCP tool a case may write, and of its annotations.
const toolMembers = [
  "name",
  "title",
  "description",
  "inputSchema",
  "outputSchema",
  "annotations",
];
const annotationMembers = [
  "title",
  "readOnlyHint",
  "idempotentHint",
  "destructiveHint",
  "openWorldHint",
];

/**
 * The manifest of an mcp app with a case's actions and schemas, which the
 * runner checks.
 */
export function mcpManifest(actions: unknown, schemas: unknown): unknown {
  return {
    koopla: "0.1",
    app: "mcp-fixture",
    version: "1.0.0",
    transport: { kind: "mcp" },
    actions,
    schemas,
  };
}

/**
 * Returns every way an mcp case, whose members the runner has checked,
 * breaks ADR-0025 §3.6: tools as MCP writes them, actions and schemas that
 * make a valid manifest, every skip naming a tool with a known code, every
 * relaxed pattern naming a kept tool and a schema in the manifest, both
 * sorted, and each tool kept or skipped once. None when it is well formed.
 */
export function mcpCaseErrors(c: Readonly<Record<string, unknown>>): string[] {
  const { tools, actions, schemas, skipped, relaxed } = c;
  if (!Array.isArray(tools) || !tools.every(isTool)) {
    return [
      `"tools" must be an array of tools as MCP writes them, each with a name and an inputSchema`,
    ];
  }
  if (!isObject(actions) || !isObject(schemas)) {
    return [`"actions" and "schemas" must be objects`];
  }
  if (!Array.isArray(skipped) || !Array.isArray(relaxed)) {
    return [`"skipped" and "relaxed" must be arrays`];
  }
  const errors: string[] = [];
  const manifest = mcpManifest(actions, schemas);
  if (!checkManifest(manifest).ok) {
    errors.push("the actions and schemas are not a valid manifest");
  }
  const names = new Set(tools.map((t) => t["name"]));

  const skippedTools = new Set<string>();
  skipped.forEach((s: unknown, i) => {
    if (!isPair(s, "code")) {
      errors.push(`skip ${String(i)} has exactly "tool" and "code", strings`);
      return;
    }
    if (!names.has(s.tool)) {
      errors.push(
        `skip ${String(i)}: "${s.tool}" is not one of the case's tools`,
      );
    }
    if (!mcpSkipCodes.includes(s.code)) {
      errors.push(`skip ${String(i)}: unknown code "${s.code}"`);
    }
    const prev: unknown = skipped[i - 1];
    if (isPair(prev, "code") && order(prev, s, "code") > 0) {
      errors.push(`skip ${String(i)}: skips are sorted by tool, then code`);
    }
    skippedTools.add(s.tool);
  });
  if (Object.keys(actions).length + skipped.length !== tools.length) {
    errors.push(
      `each tool is an action or a skip: ${String(tools.length)} tools, ${String(Object.keys(actions).length)} actions and ${String(skipped.length)} skips`,
    );
  }

  relaxed.forEach((p: unknown, i) => {
    if (!isPair(p, "at")) {
      errors.push(`relaxed ${String(i)} has exactly "tool" and "at", strings`);
      return;
    }
    if (!names.has(p.tool) || skippedTools.has(p.tool)) {
      errors.push(
        `relaxed ${String(i)}: "${p.tool}" is not one of the case's kept tools`,
      );
    }
    const parts = tokens(p.at);
    if (
      parts === undefined ||
      parts.length < 3 ||
      parts.at(-1) !== "pattern" ||
      (parts[0] !== "actions" && parts[0] !== "schemas")
    ) {
      errors.push(
        `relaxed ${String(i)}: at "${p.at}" must point at a pattern in an action or a schema`,
      );
    } else if (!resolve(manifest, p.at.slice(0, -"/pattern".length)).found) {
      errors.push(
        `relaxed ${String(i)}: at "${p.at}" is in no schema of the manifest`,
      );
    }
    const prev: unknown = relaxed[i - 1];
    if (isPair(prev, "at") && order(prev, p, "at") >= 0) {
      errors.push(
        `relaxed ${String(i)}: relaxed patterns are sorted by tool, then at, and unique`,
      );
    }
  });
  return errors;
}

function isTool(t: unknown): t is Record<string, unknown> {
  if (!isObject(t) || !Object.keys(t).every((k) => toolMembers.includes(k))) {
    return false;
  }
  const { name, inputSchema, annotations } = t;
  return (
    typeof name === "string" &&
    name !== "" &&
    inputSchema !== undefined &&
    (annotations === undefined ||
      (isObject(annotations) &&
        Object.keys(annotations).every((k) => annotationMembers.includes(k))))
  );
}

/** Whether v is an object of exactly two strings, tool and second. */
function isPair<K extends string>(
  v: unknown,
  second: K,
): v is Record<"tool" | K, string> {
  return (
    isObject(v) &&
    Object.keys(v).length === 2 &&
    typeof v["tool"] === "string" &&
    typeof v[second] === "string"
  );
}

/** Orders two entries by tool, then their second member. */
function order<K extends string>(
  a: Record<"tool" | K, string>,
  b: Record<"tool" | K, string>,
  second: K,
): number {
  const by = (x: string, y: string): number => (x < y ? -1 : x > y ? 1 : 0);
  return by(a.tool, b.tool) || by(a[second], b[second]);
}

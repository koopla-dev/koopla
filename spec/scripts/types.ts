// Generates the TypeScript types in src/types/ from the spec's JSON Schemas
// (ADR-0003 §4). The output is committed, and test/types.test.ts fails when it
// is stale. Run it with `pnpm --filter @koopla/spec generate`.
import { readFile, writeFile } from "node:fs/promises";
import { basename } from "node:path";
import { compile, type JSONSchema } from "json-schema-to-typescript";
import { format, resolveConfig } from "prettier";

/**
 * Each schema and the file its types go to, relative to spec/. A schema whose
 * root is a body names its type in root; otherwise only its $defs are
 * emitted.
 */
const sources: readonly {
  schema: string;
  out: string;
  root?: string;
}[] = [
  {
    schema: "event.schema.json",
    out: "src/types/event.ts",
    root: "EventMessage",
  },
  { schema: "hub-api.schema.json", out: "src/types/hub-api.ts" },
  { schema: "rule.schema.json", out: "src/types/rule.ts", root: "Rule" },
];

const index = "src/types/index.ts";

const banner = (schema: string) =>
  `// Generated from ${schema} by scripts/types.ts. Do not edit:\n` +
  `// change the schema and run \`pnpm --filter @koopla/spec generate\`.`;

const root = new URL("../", import.meta.url);

/**
 * Generates every types file, by its path relative to spec/. A schema without
 * a root name is a container of definitions, so only its $defs are emitted.
 */
export async function generateTypes(): Promise<Map<string, string>> {
  const files = new Map<string, string>();
  for (const { schema, out, root: body } of sources) {
    const doc = JSON.parse(
      await readFile(new URL(schema, root), "utf8"),
    ) as JSONSchema;
    const rootName = body ?? "GeneratedRoot";
    const ts = await compile({ ...doc, title: rootName }, rootName, {
      bannerComment: banner(schema),
      unreachableDefinitions: true,
      ignoreMinAndMaxItems: true,
      additionalProperties: true,
      format: false,
      cwd: new URL(".", root).pathname,
    });
    files.set(out, await formatted(out, body ? ts : withoutRoot(ts, rootName)));
  }
  const reexports = sources.map(
    ({ out }) => `export type * from "./${basename(out, ".ts")}.js";`,
  );
  files.set(index, await formatted(index, reexports.join("\n")));
  return files;
}

/** Formats a file as `prettier --check` in the repo expects it. */
async function formatted(path: string, ts: string): Promise<string> {
  const file = new URL(path, root);
  const config = await resolveConfig(file);
  return format(ts, { ...config, filepath: file.pathname });
}

/**
 * Removes the root's declaration, which holds no body of its own, and the
 * notes that point back to it from each definition.
 */
function withoutRoot(ts: string, rootName: string): string {
  const declaration = new RegExp(
    `\\n(/\\*\\*(?:(?!\\*/)[\\s\\S])*\\*/\\n)?export interface ${rootName} \\{[^}]*\\}\\n`,
  );
  if (!declaration.test(ts)) {
    throw new Error(`types: the generated root ${rootName} was not found`);
  }
  const backReference = new RegExp(
    `\\n \\* ?\\n \\* This interface was referenced by \`${rootName}\`'s JSON-Schema\\n \\* via the \`definition\` "[^"]+"\\.`,
    "g",
  );
  return ts.replace(declaration, "\n").replace(backReference, "");
}

if (import.meta.main) {
  for (const [path, content] of await generateTypes()) {
    await writeFile(new URL(path, root), content);
  }
}

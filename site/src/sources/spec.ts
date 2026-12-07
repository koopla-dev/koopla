// The spec, read from @koopla/spec's package root, never copied into site/
// (ADR-0028 §4). The current version is the README and schemas at the root;
// a frozen version is a folder named after it, with its own README.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";

export const schemaNames = [
  "manifest",
  "call",
  "event",
  "rule",
  "hub-api",
] as const;
export type SchemaName = (typeof schemaNames)[number];

export interface SpecSchema {
  readonly name: SchemaName;
  /** "manifest.schema.json" */
  readonly file: string;
  /** The file's bytes, as the package ships them. */
  readonly text: string;
  readonly json: Readonly<Record<string, unknown>>;
}

export interface SpecSource {
  /** The README's text. */
  readonly readme: string;
  /** Its path from the repo root, for errors and "Edit on GitHub". */
  readonly readmePath: string;
  /** The folder from the repo root: "spec" or "spec/0.1". */
  readonly dir: string;
  readonly frozen: boolean;
  readonly schemas: readonly SpecSchema[];
}

/** The package root, found the way Node resolves it (ADR-0001 §3). */
export function specRoot(): string {
  const require = createRequire(import.meta.url);
  return dirname(require.resolve("@koopla/spec/package.json"));
}

function read(root: string, dir: string, frozen: boolean): SpecSource {
  const folder = join(root, dir);
  return {
    readme: readFileSync(join(folder, "README.md"), "utf8"),
    readmePath: join("spec", dir, "README.md"),
    dir: join("spec", dir),
    frozen,
    schemas: schemaNames.map((name) => {
      const file = `${name}.schema.json`;
      const text = readFileSync(join(folder, file), "utf8");
      return {
        name,
        file,
        text,
        json: JSON.parse(text) as Record<string, unknown>,
      };
    }),
  };
}

/** Every version the package holds: the current one, then frozen ones. */
export function specSources(root = specRoot()): SpecSource[] {
  const frozen = readdirSync(root, { withFileTypes: true })
    .filter(
      (entry) =>
        entry.isDirectory() &&
        /^\d+\.\d+$/u.test(entry.name) &&
        existsSync(join(root, entry.name, "README.md")),
    )
    .map((entry) => read(root, entry.name, true));
  return [read(root, "", false), ...frozen];
}

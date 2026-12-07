// The spec's versions, as the pages need them (ADR-0028 §4).
import { specSources, type SpecSource } from "./sources/spec.ts";
import { parseSpecHeader } from "./markdown/spec.ts";
import type { SpecHeader } from "./markdown/types.ts";

export interface SpecVersion {
  readonly source: SpecSource;
  readonly header: SpecHeader;
  /** "0.1" */
  readonly version: string;
  /**
   * The ref links to the repo use. A frozen version's files live in their
   * own folder on main and never change, so main serves both.
   */
  readonly gitRef: string;
}

/**
 * Every version, newest first. The header's version must equal the schemas'
 * `koopla` const and their $ids (ADR-0028 §4).
 */
export function specVersions(): SpecVersion[] {
  const versions = specSources().map((source) => {
    const header = parseSpecHeader(source.readme, source.readmePath);
    for (const schema of source.schemas) {
      const id = schema.json["$id"];
      const expected = `https://koopla.dev/spec/${header.version}/${schema.file}`;
      if (id !== expected)
        throw new Error(
          `${source.dir}/${schema.file}: $id is ${String(id)}, and the README says version ${header.version}, so it should be ${expected}`,
        );
    }
    const manifest = source.schemas.find((s) => s.name === "manifest");
    const properties = manifest?.json["properties"] as
      Record<string, { const?: unknown }> | undefined;
    if (properties?.["koopla"]?.const !== header.version)
      throw new Error(
        `${source.dir}/manifest.schema.json: the koopla const differs from the README's version ${header.version}`,
      );
    return {
      source,
      header,
      version: header.version,
      gitRef: "main",
    };
  });
  return versions.sort((a, b) =>
    b.version.localeCompare(a.version, "en", { numeric: true }),
  );
}

/** The version /spec/ shows: the newest that isn't a draft, else the draft. */
export function currentSpec(versions: readonly SpecVersion[]): SpecVersion {
  const stable = versions.find((v) => v.header.status !== "Draft");
  const shown = stable ?? versions[0];
  if (shown === undefined) throw new Error("@koopla/spec has no README");
  return shown;
}

/** "Koopla Manifest 0.1 · Koopla spec" (spec §1.4). */
export const specTitle = (v: SpecVersion): string =>
  `${v.header.title} ${v.version} · Koopla spec`;

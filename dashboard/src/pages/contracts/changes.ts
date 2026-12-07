import type { CompatFinding, CompatReport } from "@koopla/spec/types";

/** Where a finding sits in its action or event (ADR-0023 §6). */
export type Part = "whole" | "input" | "output" | "payload";

export type GroupKind = "action" | "event";

/** One action or event, with the findings of the comparison shown. */
export interface ChangeGroup {
  kind: GroupKind;
  name: string;
  /** Findings in the group, whole ones included. */
  breaking: number;
  safe: number;
  /** In the report's order; only parts with a finding. */
  parts: { part: Part; findings: CompatFinding[] }[];
}

/** A manifest document, as ManifestDetail carries it. */
export type ManifestDoc = Readonly<Record<string, unknown>>;

/** Where a finding's at points: its group and part. */
export interface Place {
  kind: GroupKind;
  name: string;
  part: Part;
}

/**
 * "/actions/add_row/input" → add_row's input. Names hold no "/"
 * (manifest.schema.json), so splitting is safe. Undefined for a pointer
 * the report never makes.
 */
export function placeOf(at: string): Place | undefined {
  const [, top, name, part, ...rest] = at.split("/");
  if (name === undefined || name === "" || rest.length > 0) return undefined;
  if (top === "actions") {
    if (part === undefined) return { kind: "action", name, part: "whole" };
    if (part === "input" || part === "output")
      return { kind: "action", name, part };
  }
  if (top === "events") {
    if (part === undefined) return { kind: "event", name, part: "whole" };
    if (part === "payload") return { kind: "event", name, part };
  }
  return undefined;
}

/** The names of a manifest's actions or events, as written. */
export function namesOf(
  doc: ManifestDoc | undefined,
  kind: GroupKind,
): string[] {
  const map = doc?.[kind === "action" ? "actions" : "events"];
  return map !== null && typeof map === "object" && !Array.isArray(map)
    ? Object.keys(map)
    : [];
}

const key = (kind: GroupKind, name: string) => `${kind}:${name}`;

/**
 * Turns a comparison into one group per action and per event of either
 * version, so every schema shows (ADR-0023 §6). Before the documents
 * arrive, only the groups with a finding are known.
 *
 * Order: groups with a breaking finding, then with only safe ones, then
 * unchanged; actions before events; by name.
 */
export function groupChanges(
  report: CompatReport | undefined,
  from: ManifestDoc | undefined,
  to: ManifestDoc | undefined,
): ChangeGroup[] {
  const groups = new Map<string, ChangeGroup>();
  const group = (kind: GroupKind, name: string): ChangeGroup => {
    const k = key(kind, name);
    let g = groups.get(k);
    if (g === undefined) {
      g = { kind, name, breaking: 0, safe: 0, parts: [] };
      groups.set(k, g);
    }
    return g;
  };
  for (const doc of [from, to])
    for (const kind of ["action", "event"] as const)
      for (const name of namesOf(doc, kind)) group(kind, name);
  for (const f of report?.findings ?? []) {
    const place = placeOf(f.at);
    if (place === undefined) continue;
    const g = group(place.kind, place.name);
    if (f.effect === "breaking") g.breaking++;
    else g.safe++;
    const part = g.parts.find((p) => p.part === place.part);
    if (part) part.findings.push(f);
    else g.parts.push({ part: place.part, findings: [f] });
  }
  return [...groups.values()].sort(compareGroups);
}

const band = (g: ChangeGroup) => (g.breaking > 0 ? 0 : g.safe > 0 ? 1 : 2);

function compareGroups(a: ChangeGroup, b: ChangeGroup): number {
  return (
    band(a) - band(b) ||
    (a.kind === b.kind ? 0 : a.kind === "action" ? -1 : 1) ||
    (a.name < b.name ? -1 : a.name > b.name ? 1 : 0)
  );
}

/** Whether a group has a finding. */
export const changed = (g: ChangeGroup) => g.breaking + g.safe > 0;

/**
 * Breaking only (ADR-0023 §6): the groups with a breaking finding, and only
 * the breaking findings in them.
 */
export function onlyBreaking(groups: readonly ChangeGroup[]): ChangeGroup[] {
  return groups
    .filter((g) => g.breaking > 0)
    .map((g) => ({
      ...g,
      safe: 0,
      parts: g.parts
        .map((p) => ({
          part: p.part,
          findings: p.findings.filter((f) => f.effect === "breaking"),
        }))
        .filter((p) => p.findings.length > 0),
    }));
}

/**
 * Every finding of a group, in the report's order: the report is sorted by
 * at, so its parts were met in that order, the whole group's first.
 */
export function findingsOf(group: ChangeGroup): CompatFinding[] {
  return group.parts.flatMap((p) => p.findings);
}

/** A schema part an action or event has: input and output, or payload. */
export type SchemaPart = Exclude<Part, "whole">;

export const PARTS: Record<GroupKind, readonly SchemaPart[]> = {
  action: ["input", "output"],
  event: ["payload"],
};

/** The findings a schema part shows: its own, then the group's whole ones. */
export function partFindings(
  group: ChangeGroup,
  part: SchemaPart,
): CompatFinding[] {
  return group.parts
    .filter((p) => p.part === part || p.part === "whole")
    .flatMap((p) => p.findings);
}

/** Breaking and safe findings in one part, whole ones counted (spec §5.3). */
export function partCounts(
  group: ChangeGroup,
  part: SchemaPart,
): { breaking: number; safe: number } {
  const fs = partFindings(group, part);
  const breaking = fs.filter((f) => f.effect === "breaking").length;
  return { breaking, safe: fs.length - breaking };
}

/**
 * The part an action opens on (spec §5.3): the first with a breaking
 * finding, then the first with any, then input.
 */
export function firstPart(group: ChangeGroup): SchemaPart {
  const parts = PARTS[group.kind];
  return (
    parts.find((p) => partCounts(group, p).breaking > 0) ??
    parts.find((p) => {
      const c = partCounts(group, p);
      return c.breaking + c.safe > 0;
    }) ??
    parts[0] ??
    "input"
  );
}

/** A path member that needs quotes to read one way only (spec §5.4). */
const PLAIN = /^[^.\s"]+$/;

/** ["metadata", "a.b"] → metadata."a.b"; [] → "". */
export function pathText(path: readonly string[]): string {
  return path.map((m) => (PLAIN.test(m) ? m : JSON.stringify(m))).join(".");
}

/**
 * Where a change is, as the change list writes it (spec §5.4):
 * input.amount, output, payload.items.sku, or action and event for a
 * whole one.
 */
export function whereText(f: CompatFinding): string {
  const place = placeOf(f.at);
  if (place === undefined) return f.at;
  if (place.part === "whole") return place.kind;
  const path = pathText(f.path);
  return path === "" ? place.part : `${place.part}.${path}`;
}

/**
 * A PR's `## Changelog` section (ADR-0029 §11): the word `none`, or a fenced
 * `yaml` list of ADR-0028 `changes[]` items without `pr`.
 *
 * @module
 */
import { parse as parseYaml } from "yaml";

export const kinds = [
  "added",
  "changed",
  "deprecated",
  "removed",
  "fixed",
  "security",
] as const;
export const areas = ["hub", "cli", "sdk", "spec"] as const;

export type Kind = (typeof kinds)[number];
export type Area = (typeof areas)[number];

/** One item of a release file's `changes[]` (ADR-0028 §5). */
export interface Change {
  readonly kind: Kind;
  readonly area: Area;
  readonly text: string;
  readonly breaking?: true;
  readonly migrate?: string;
  readonly pr?: number;
}

/** What a PR body says about the release notes. */
export type Section =
  | { readonly status: "changes"; readonly changes: readonly Change[] }
  | { readonly status: "none" }
  | { readonly status: "missing" }
  | { readonly status: "invalid"; readonly reason: string };

const heading = /^##[ \t]+Changelog[ \t]*$/mu;
const nextHeading = /^#{1,2}[ \t]/mu;
const fence = /^```ya?ml[ \t]*\r?\n([\s\S]*?)^```[ \t]*$/mu;
const allowed = new Set(["kind", "area", "text", "breaking", "migrate"]);

/** Reads the `## Changelog` section of a PR body. */
export function parseSection(body: string): Section {
  const start = heading.exec(body);
  if (start === null) return { status: "missing" };
  const rest = body.slice(start.index + start[0].length);
  const end = nextHeading.exec(rest);
  const section = (end === null ? rest : rest.slice(0, end.index)).trim();

  if (section === "none") return { status: "none" };
  const block = fence.exec(section);
  if (block === null) {
    return {
      status: "invalid",
      reason: "the section holds neither `none` nor a ```yaml list",
    };
  }

  let items: unknown;
  try {
    items = parseYaml(block[1] ?? "");
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return {
      status: "invalid",
      reason: `the yaml doesn't parse: ${message.split("\n")[0] ?? ""}`,
    };
  }
  if (!Array.isArray(items) || items.length === 0) {
    return {
      status: "invalid",
      reason: "the yaml isn't a list of changes",
    };
  }

  const changes: Change[] = [];
  for (const [index, item] of items.entries()) {
    const checked = checkChange(item);
    if (typeof checked === "string") {
      return {
        status: "invalid",
        reason: `item ${String(index + 1)}: ${checked}`,
      };
    }
    changes.push(checked);
  }
  return { status: "changes", changes };
}

/** Returns the change, or why it isn't one. */
function checkChange(item: unknown): Change | string {
  if (typeof item !== "object" || item === null || Array.isArray(item)) {
    return "isn't a mapping";
  }
  const fields = item as Record<string, unknown>;
  for (const key of Object.keys(fields)) {
    if (key === "pr") return "has `pr`, which the drafter adds";
    if (!allowed.has(key)) return `has an unknown field \`${key}\``;
  }
  const { kind, area, text, breaking, migrate } = fields;
  if (!isOneOf(kinds, kind)) {
    return `\`kind\` is ${show(kind)}, not one of ${kinds.join(", ")}`;
  }
  if (!isOneOf(areas, area)) {
    return `\`area\` is ${show(area)}, not one of ${areas.join(", ")}`;
  }
  if (typeof text !== "string" || text.trim() === "" || text.includes("\n")) {
    return "`text` must be one line of text";
  }
  if (breaking !== undefined && typeof breaking !== "boolean") {
    return "`breaking` must be true or false";
  }
  if (breaking === true) {
    if (typeof migrate !== "string" || migrate.trim() === "") {
      return "`breaking` needs `migrate`: how to move to the new behaviour";
    }
    return { kind, area, text, breaking, migrate };
  }
  if (migrate !== undefined) return "`migrate` needs `breaking: true`";
  return { kind, area, text };
}

function isOneOf<T extends string>(
  values: readonly T[],
  value: unknown,
): value is T {
  return (
    typeof value === "string" && (values as readonly string[]).includes(value)
  );
}

function show(value: unknown): string {
  return value === undefined ? "missing" : JSON.stringify(value);
}

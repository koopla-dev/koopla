// A release's changes as Markdown (spec §6.3), for the GitHub Release body
// and the RSS item: breaking changes first with their migrate lines, then
// each kind in the changelog's order, every breaking change named in words.
import {
  groupChanges,
  type Change,
  type Kind,
  type Release,
} from "../releases/format.ts";

const titles: Readonly<Record<Kind, string>> = {
  added: "Added",
  changed: "Changed",
  deprecated: "Deprecated",
  removed: "Removed",
  fixed: "Fixed",
  security: "Security",
};

const pr = (change: Change): string =>
  change.pr === undefined ? "" : `#${String(change.pr)}`;

function line(change: Change, notes: readonly string[]): string {
  const after = notes.filter((n) => n !== "").join(", ");
  return `- **${change.area}:** ${change.text}${after === "" ? "" : ` (${after})`}`;
}

/** The release's changes, grouped, as Markdown with a trailing newline. */
export function renderChangesMarkdown(
  release: Pick<Release, "changes">,
): string {
  const { breaking, groups } = groupChanges(release);
  const sections: string[] = [];
  if (breaking.length > 0) {
    const items = breaking.map(
      (c) => `${line(c, [pr(c)])}\n  Migrate: ${c.migrate ?? ""}`,
    );
    sections.push(`## Breaking changes\n\n${items.join("\n")}`);
  }
  for (const group of groups) {
    const items = group.changes.map((c) =>
      line(c, [c.breaking ? "breaking" : "", pr(c)]),
    );
    sections.push(`## ${titles[group.kind]}\n\n${items.join("\n")}`);
  }
  return `${sections.join("\n\n")}\n`;
}

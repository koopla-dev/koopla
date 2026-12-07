// A release as Markdown: the GitHub Release body that release-notes prints,
// and the RSS item (ADR-0028 §5, spec §6.3). Breaking changes come first, in
// the same words as the page.
import { renderTwin } from "../markdown/pipeline.ts";
import {
  groupChanges,
  type Change,
  type Kind,
  type Release,
} from "./format.ts";

const titles: Readonly<Record<Kind, string>> = {
  added: "Added",
  changed: "Changed",
  deprecated: "Deprecated",
  removed: "Removed",
  fixed: "Fixed",
  security: "Security",
};

function line(change: Change, inGroup: boolean): string {
  const notes = [
    ...(inGroup && change.breaking ? ["breaking"] : []),
    ...(change.pr === undefined ? [] : [`#${String(change.pr)}`]),
  ];
  const suffix = notes.length === 0 ? "" : ` (${notes.join(", ")})`;
  return `- **${change.area}:** ${change.text}${suffix}`;
}

/** The changes, as Markdown sections. */
export function changesMarkdown(release: Pick<Release, "changes">): string {
  const { breaking, groups } = groupChanges(release);
  const sections: string[] = [];
  if (breaking.length > 0)
    sections.push(
      [
        "## Breaking changes",
        "",
        ...breaking.map(
          (c) => `${line(c, false)}\n  Migrate: ${c.migrate ?? ""}`,
        ),
      ].join("\n"),
    );
  for (const group of groups)
    sections.push(
      [
        `## ${titles[group.kind]}`,
        "",
        ...group.changes.map((c) => line(c, true)),
      ].join("\n"),
    );
  return sections.join("\n\n");
}

/** The whole body: the summary, then the changes. */
export async function releaseNotes(release: Release): Promise<string> {
  const summary = await renderTwin(release.body, {
    kind: "release",
    path: `site/src/content/releases/${release.version}.md`,
  });
  return `${summary.trim()}\n\n${changesMarkdown(release)}\n`;
}

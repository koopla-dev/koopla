/**
 * Writes a draft release file in ADR-0028's format,
 * `site/src/content/releases/<version>.md` (ADR-0029 §11).
 *
 * @module
 */
import { Document, stringify } from "yaml";
import { parseSection, type Change } from "./changelog.ts";

/** A PR merged since the last stable tag. */
export interface MergedPR {
  readonly number: number;
  readonly title: string;
  readonly body: string;
}

export interface DraftOptions {
  /** The version without its prerelease part, such as `0.1.0`. */
  readonly version: string;
  /** `YYYY-MM-DD`. */
  readonly date: string;
  /** Oldest first. */
  readonly prs: readonly MergedPR[];
  /** Left empty unless given, so ADR-0028's schema refuses an unedited draft. */
  readonly title?: string;
  readonly summary?: string;
}

export interface Draft {
  /** The release file's contents. */
  readonly text: string;
  readonly changes: readonly Change[];
  /** PRs that said `none`. */
  readonly none: readonly MergedPR[];
  /** PRs left out, each with why. */
  readonly skipped: readonly {
    readonly pr: MergedPR;
    readonly reason: string;
  }[];
}

/** Collects every PR's `## Changelog` section into one release file. */
export function draft(options: DraftOptions): Draft {
  const changes: Change[] = [];
  const none: MergedPR[] = [];
  const skipped: { pr: MergedPR; reason: string }[] = [];

  for (const pr of options.prs) {
    const section = parseSection(pr.body);
    switch (section.status) {
      case "changes":
        changes.push(
          ...section.changes.map((change) => ({ ...change, pr: pr.number })),
        );
        break;
      case "none":
        none.push(pr);
        break;
      case "missing":
        skipped.push({ pr, reason: "no ## Changelog section" });
        break;
      case "invalid":
        skipped.push({ pr, reason: section.reason });
        break;
    }
  }

  const front = new Document({
    version: options.version,
    date: options.date,
    title: options.title ?? "",
    changes,
  });
  if (skipped.length > 0) {
    front.comment = [
      " Left out: PRs whose ## Changelog section is missing or doesn't parse.",
      " Add what users should know to changes, then delete this comment.",
      ...skipped.map(
        ({ pr, reason }) => ` - #${String(pr.number)} ${pr.title}: ${reason}`,
      ),
    ].join("\n");
  }
  const yaml = stringify(front, { lineWidth: 0 });
  const summary = options.summary ?? "";
  const text = `---\n${yaml}---\n${summary === "" ? "" : `\n${summary}\n`}`;
  return { text, changes, none, skipped };
}

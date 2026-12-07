// The release file's format (ADR-0028 §5): the only definition. The content
// collection, the changelog page, the feed and scripts/release-notes.ts all
// read releases through it, so it runs in plain Node as well as in Astro.
import { parse as parseYaml } from "yaml";
import { z } from "zod";

export const kinds = [
  "added",
  "changed",
  "deprecated",
  "removed",
  "fixed",
  "security",
] as const;
export type Kind = (typeof kinds)[number];

/** The changelog's area chips (Changelog.dc.html). */
export const areas = ["hub", "cli", "sdk", "spec"] as const;
export type Area = (typeof areas)[number];

const semver = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/u;
const isoDate = /^\d{4}-\d{2}-\d{2}$/u;

const change = z
  .object({
    kind: z.enum(kinds),
    area: z.enum(areas),
    text: z.string().trim().min(1),
    pr: z.number().int().positive().optional(),
    breaking: z.boolean().default(false),
    migrate: z.string().trim().min(1).optional(),
  })
  .strict()
  .refine((c) => !c.breaking || c.migrate !== undefined, {
    error: "a breaking change needs a migrate line",
    path: ["migrate"],
  })
  .refine((c) => c.breaking || c.migrate === undefined, {
    error: "only a breaking change has a migrate line",
    path: ["migrate"],
  });
export type Change = z.infer<typeof change>;

/** The front matter. YAML reads an unquoted date as a Date, so take both. */
export const frontMatter = z
  .object({
    version: z.string().regex(semver, "semver without a leading v"),
    date: z
      .union([z.string(), z.date()])
      .transform((d) =>
        typeof d === "string" ? d : d.toISOString().slice(0, 10),
      )
      .pipe(z.string().regex(isoDate, "a date as YYYY-MM-DD")),
    title: z.string().trim().min(1, "the title is empty"),
    changes: z.array(change).min(1),
  })
  .strict();
export type FrontMatter = z.infer<typeof frontMatter>;

export interface Release extends FrontMatter {
  /** The summary, in Markdown. */
  readonly body: string;
}

/** A release file broke the format: one line that names the file and field. */
export class ReleaseFormatError extends Error {
  override readonly name = "ReleaseFormatError";
  readonly file: string;
  readonly field: string;
  constructor(file: string, field: string, problem: string) {
    super(`${file}: ${field}: ${problem}`);
    this.file = file;
    this.field = field;
  }
}

const fence = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/u;

/**
 * Reads one release file. file is its name, such as "0.1.0.md": the
 * version must equal it.
 */
export function parseRelease(file: string, source: string): Release {
  const match = fence.exec(source);
  if (match === null)
    throw new ReleaseFormatError(file, "front matter", "missing");
  const [, yaml = "", body = ""] = match;
  const parsed = checkFrontMatter(file, parseYaml(yaml) as unknown);
  if (`${parsed.version}.md` !== baseName(file))
    throw new ReleaseFormatError(
      file,
      "version",
      `${parsed.version} differs from the file name`,
    );
  if (body.trim() === "")
    throw new ReleaseFormatError(file, "body", "the summary is empty");
  return { ...parsed, body: body.trim() };
}

/** Checks parsed front matter, as the content collection gets it. */
export function checkFrontMatter(file: string, data: unknown): FrontMatter {
  const result = frontMatter.safeParse(data);
  if (result.success) return result.data;
  const [issue] = result.error.issues;
  const field = issue?.path.join(".") ?? "";
  throw new ReleaseFormatError(
    file,
    field === "" ? "front matter" : field,
    issue?.message ?? "invalid",
  );
}

function baseName(file: string): string {
  return file.slice(file.lastIndexOf("/") + 1);
}

/** Breaking changes first, then each kind in the changelog's order. */
export function groupChanges(release: Pick<Release, "changes">): {
  readonly breaking: readonly Change[];
  readonly groups: readonly { kind: Kind; changes: readonly Change[] }[];
} {
  return {
    breaking: release.changes.filter((c) => c.breaking),
    groups: kinds
      .map((kind) => ({
        kind,
        changes: release.changes.filter((c) => c.kind === kind),
      }))
      .filter((g) => g.changes.length > 0),
  };
}

/** "0.2.0" → "v0-2-0", the release's anchor (Changelog.dc.html). */
export const releaseId = (version: string): string =>
  `v${version.replaceAll(".", "-")}`;

/**
 * Newest first. Versions must be unique, newer versions must have later
 * dates, and a breaking change bumps the major version, or the minor while
 * the major is 0 (ADR-0028 §5). Throws on the first broken rule.
 */
export function orderReleases(releases: readonly Release[]): Release[] {
  const sorted = [...releases].sort((a, b) => compare(b.version, a.version));
  for (let i = 0; i < sorted.length; i++) {
    const newer = sorted[i];
    const older = sorted[i + 1];
    if (newer === undefined || older === undefined) continue;
    const file = `${newer.version}.md`;
    if (compare(newer.version, older.version) === 0)
      throw new ReleaseFormatError(file, "version", "appears twice");
    if (newer.date <= older.date)
      throw new ReleaseFormatError(
        file,
        "date",
        `${newer.date} isn't later than ${older.version}'s ${older.date}`,
      );
    if (
      newer.changes.some((c) => c.breaking) &&
      !bumpsForBreaking(older.version, newer.version)
    )
      throw new ReleaseFormatError(
        file,
        "version",
        `has a breaking change, so it needs a new ${major(older.version) === 0 ? "minor" : "major"} version after ${older.version}`,
      );
  }
  return sorted;
}

const parts = (v: string): [number, number, number] => {
  const [a = 0, b = 0, c = 0] = v.split(".").map(Number);
  return [a, b, c];
};
const major = (v: string): number => parts(v)[0];

function compare(a: string, b: string): number {
  const pa = parts(a);
  const pb = parts(b);
  for (let i = 0; i < 3; i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d !== 0) return d;
  }
  return 0;
}

function bumpsForBreaking(older: string, newer: string): boolean {
  const [oMajor, oMinor] = parts(older);
  const [nMajor, nMinor] = parts(newer);
  if (oMajor === 0 && nMajor === 0) return nMinor > oMinor;
  return nMajor > oMajor;
}

/** "2027-01-07" → "7 January 2027", as the boards write dates. */
export function longDate(iso: string): string {
  const [y, m, d] = iso.split("-").map(Number);
  const months = [
    "January",
    "February",
    "March",
    "April",
    "May",
    "June",
    "July",
    "August",
    "September",
    "October",
    "November",
    "December",
  ];
  return `${String(d)} ${months[(m ?? 1) - 1] ?? ""} ${String(y)}`;
}

// Writes the hub's rule drafts into a rules folder (ADR-0026 §3, spec
// cli-rules-pull §2 to §4). An edit is written only into a file that
// still holds the rule the hub runs, a new rule only where no file is,
// and nothing outside the folder. Each file is written beside itself and
// renamed into place, so it is never half-written. No Ui, no hub: it
// returns what happened to each draft, and commands/rules words it.
import {
  mkdir,
  readFile,
  realpath,
  rename,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import {
  basename,
  dirname,
  extname,
  isAbsolute,
  join,
  relative,
  resolve,
  sep,
} from "node:path";
import type { ActiveRule, RuleDraft, RuleSet } from "@koopla/spec/types";
import type { JsonObject } from "../kit/index.js";
import type { Position } from "../locate.js";
import { diffRules, type Change } from "./diff.js";
import { editRule, newRuleText, sameDocument } from "./edit.js";
import { parseRule } from "./read.js";

/** Why a draft wasn't written (spec §3). */
export type NotWritten =
  | { readonly reason: "file_differs"; readonly fileChanges: readonly Change[] }
  | { readonly reason: "file_missing" | "file_exists" }
  | {
      readonly reason: "same_file";
      /** How many drafts write the file. */
      readonly drafts: number;
    }
  | ({
      readonly reason: "file_unreadable";
      readonly format: "yaml" | "json";
    } & Position)
  | { readonly reason: "several_documents"; readonly documents: number }
  | {
      readonly reason: "unwritable";
      /** The system's reason, in words: "permission denied". */
      readonly cause: string;
    }
  | { readonly reason: "outside_folder" | "outside_repository" };

/** Why a draft is out of date (spec §4). */
export type StaleReason = "changed" | "removed" | "id_taken";

export type Pulled = {
  readonly draft: RuleDraft;
  readonly kind: "edit" | "new";
} & (
  | {
      readonly outcome: "written" | "already";
      /** The draft against the active rule: none for a new rule. */
      readonly changes: readonly Change[];
    }
  | ({ readonly outcome: "not_written" } & NotWritten)
  | { readonly outcome: "stale"; readonly reason: StaleReason }
);

export interface PullInput {
  /** What sources are relative to: the git root, or the current folder. */
  readonly root: string;
  /** The folder drafts go into, absolute. */
  readonly folder: string;
  readonly drafts: readonly RuleDraft[];
  readonly active: RuleSet;
}

/** Writes every draft it can, and says what happened to each, by rule id. */
export async function pullDrafts(input: PullInput): Promise<Pulled[]> {
  const yaml = await import("yaml");
  const active = new Map(input.active.rules.map((r) => [r.rule, r]));
  const [root, folder] = await Promise.all([
    realpath(input.root),
    realpath(input.folder),
  ]);
  const drafts = [...input.drafts].sort((a, b) =>
    a.rule < b.rule ? -1 : a.rule > b.rule ? 1 : 0,
  );

  // Where each draft that isn't stale goes, and the files two drafts name.
  const placed = new Map<RuleDraft, Placed>();
  for (const draft of drafts)
    if (!draft.stale)
      placed.set(draft, await place(draft.source, root, folder));
  const paths = [...placed.values()].flatMap((p) =>
    p.kind === "inside" ? [p.path] : [],
  );
  const writers = new Map<string, number>();
  for (const path of paths) writers.set(path, (writers.get(path) ?? 0) + 1);

  const out: Pulled[] = [];
  for (const draft of drafts) {
    const kind = draft.base === null ? "new" : "edit";
    const rule = active.get(draft.rule);
    const where = placed.get(draft);
    if (where === undefined) {
      out.push({
        draft,
        kind,
        outcome: "stale",
        reason: staleReason(draft, rule),
      });
      continue;
    }
    const result: NotWritten | Written =
      where.kind !== "inside"
        ? { reason: where.kind }
        : (writers.get(where.path) ?? 0) > 1
          ? { reason: "same_file", drafts: writers.get(where.path) ?? 0 }
          : await write(yaml, draft, rule, where.path);
    out.push(
      "reason" in result
        ? { draft, kind, outcome: "not_written", ...result }
        : {
            draft,
            kind,
            outcome: result.outcome,
            changes:
              rule === undefined
                ? []
                : diffRules(rule.definition as JsonObject, definitionOf(draft)),
          },
    );
  }
  return out;
}

type Placed =
  | { readonly kind: "inside"; readonly path: string }
  | { readonly kind: "outside_folder" | "outside_repository" };

/**
 * Where a source resolves, symlinks followed: inside the folder, outside
 * it, or outside the repository. The client checked the source against
 * the hub's pattern already (no "..", nothing absolute), which allows
 * control characters: a source with one is refused here too (§8).
 */
async function place(
  source: string,
  root: string,
  folder: string,
): Promise<Placed> {
  // eslint-disable-next-line no-control-regex -- control characters are what it looks for
  if (/[\u0000-\u001f\u007f]/u.test(source))
    return { kind: "outside_repository" };
  const path = await resolved(resolve(root, source));
  if (!within(root, path)) return { kind: "outside_repository" };
  if (!within(folder, path)) return { kind: "outside_folder" };
  return { kind: "inside", path };
}

/** The path with every part that exists resolved through its symlinks. */
async function resolved(path: string): Promise<string> {
  const rest: string[] = [];
  for (let at = path; ; at = dirname(at)) {
    try {
      return resolve(await realpath(at), ...rest.reverse());
    } catch {
      if (dirname(at) === at) return path;
      rest.push(basename(at));
    }
  }
}

function within(folder: string, path: string): boolean {
  const under = relative(folder, path);
  return (
    under !== "" &&
    !under.startsWith(`..${sep}`) &&
    under !== ".." &&
    !isAbsolute(under)
  );
}

function staleReason(
  draft: RuleDraft,
  rule: ActiveRule | undefined,
): StaleReason {
  if (draft.base === null) return "id_taken";
  return rule === undefined ? "removed" : "changed";
}

function definitionOf(draft: RuleDraft): JsonObject {
  return draft.definition as JsonObject;
}

interface Written {
  readonly outcome: "written" | "already";
}

/** Reads the file, decides, and writes it when it may (§2, §3). */
async function write(
  yaml: typeof import("yaml"),
  draft: RuleDraft,
  rule: ActiveRule | undefined,
  path: string,
): Promise<NotWritten | Written> {
  const format = extname(path).toLowerCase() === ".json" ? "json" : "yaml";
  const after = definitionOf(draft);
  let text: string | undefined;
  try {
    text = await readFile(path, "utf8");
  } catch (error) {
    if (codeOf(error) !== "ENOENT") return unwritable(error);
  }
  if (text === undefined) {
    if (draft.base !== null) return { reason: "file_missing" };
    return replaceWhole(path, newRuleText(yaml, format, after));
  }
  const parsed = parseRule(yaml, text, extname(path));
  if (parsed.kind === "syntax")
    return {
      reason: "file_unreadable",
      format,
      line: parsed.line,
      column: parsed.column,
    };
  if (parsed.kind === "documents")
    return { reason: "several_documents", documents: parsed.count };
  const document = parsed.document as JsonObject;
  if (sameDocument(document, after)) return { outcome: "already" };
  if (draft.base === null || rule === undefined)
    return { reason: "file_exists" };
  const before = rule.definition as JsonObject;
  if (!sameDocument(document, before))
    return { reason: "file_differs", fileChanges: diffRules(before, document) };
  return replaceWhole(path, editRule(yaml, text, format, before, after));
}

/** Writes beside the file, then renames it into place (§2). */
async function replaceWhole(
  path: string,
  text: string,
): Promise<NotWritten | Written> {
  // A dot file, so a rules folder never reads one left by a crash.
  const temporary = join(dirname(path), `.${basename(path)}.koopla-pull`);
  try {
    await mkdir(dirname(path), { recursive: true });
    const mode = await stat(path).then(
      (s) => s.mode,
      () => undefined,
    );
    await writeFile(temporary, text, mode === undefined ? {} : { mode });
    await rename(temporary, path);
    return { outcome: "written" };
  } catch (error) {
    await rm(temporary, { force: true }).catch(() => undefined);
    return unwritable(error);
  }
}

const CAUSES: Readonly<Record<string, string>> = {
  EACCES: "permission denied",
  EPERM: "permission denied",
  EROFS: "the disk is read-only",
  ENOSPC: "the disk is full",
  EISDIR: "it's a folder",
  ENOTDIR: "a folder on its path is a file",
};

function unwritable(error: unknown): NotWritten {
  const code = codeOf(error);
  return {
    reason: "unwritable",
    cause:
      (code === undefined ? undefined : CAUSES[code]) ??
      code?.toLowerCase() ??
      "unknown error",
  };
}

function codeOf(error: unknown): string | undefined {
  return typeof error === "object" &&
    error !== null &&
    "code" in error &&
    typeof error.code === "string"
    ? error.code
    : undefined;
}

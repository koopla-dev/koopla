// The rules folder merged into the dev hub's set (ADR-0033 §7). Reading is
// rules apply's (rules/read.ts), with each rule's source its file's absolute
// path, so sessions sharing one dev hub each replace only the rules from
// their own folder. The merge, ownership and counts are pure; applying,
// leaving and building a test's request take a HubClient and print nothing:
// their results feed the model's applied and preview messages.
import { readFile } from "node:fs/promises";
import { extname, isAbsolute, join, relative, sep } from "node:path";
import type {
  ActiveRule,
  CheckProblem,
  RulePlan,
  RulePreview,
  RulePreviewRequest1,
  RuleSet,
  RuleSetRequest,
} from "@koopla/spec/types";
import {
  RulesConflictError,
  RulesRefusedError,
  TIMEOUTS,
  type HubClient,
} from "../../hub/index.js";
import type { JsonObject } from "../../kit/index.js";
import {
  folderKind,
  parseRule,
  readEach,
  type EachRead,
  type RuleFile,
  type Unreadable,
} from "../../rules/index.js";
import { inRule, unreadableMessage } from "../shared/rule-problems.js";
import { RULES_FAILED } from "./copy.js";
import type { ApplyOutcome, FileProblem, RuleFileInfo } from "./model/index.js";

/** The rules folder in a session's folder (spec cli-dev §8). */
export const RULES_FOLDER = "rules";

/**
 * Merges tried on 409 rules_changed, and puts on 409 contracts_changed,
 * each at most (ADR-0017 §5, ADR-0033 §7).
 */
export const ATTEMPTS = 3;

/** Where a session's rules are, and what its paths print relative to. */
export interface RulesFolder {
  /** The rules folder's absolute path: <cwd>/rules. */
  readonly path: string;
  /** The session's folder: paths inside it print relative to it. */
  readonly cwd: string;
  /** The user's home: other paths inside it print with ~. */
  readonly home: string;
}

export function rulesFolder(cwd: string, home: string): RulesFolder {
  return { path: join(cwd, RULES_FOLDER), cwd, home };
}

/**
 * A path as the view prints it, with /: relative to the session's folder,
 * else with ~, else whole. A source that isn't absolute, such as one rules
 * apply sent, prints as it is.
 */
export function shownPath(folder: RulesFolder, path: string): string {
  if (!isAbsolute(path)) return path;
  const under = (root: string): string | undefined => {
    const rest = relative(root, path);
    return rest === "" || rest.startsWith("..") || isAbsolute(rest)
      ? undefined
      : rest.split(sep).join("/");
  };
  const inCwd = under(folder.cwd);
  if (inCwd !== undefined) return inCwd;
  const inHome = under(folder.home);
  return inHome === undefined ? path : `~/${inHome}`;
}

/** Whether a rule's source is a file inside the folder: the folder owns it. */
export function owns(folder: string, source: string): boolean {
  return source.startsWith(folder.endsWith(sep) ? folder : `${folder}${sep}`);
}

/** A rule this folder sends: its file's absolute path, and the document. */
export interface OwnRule {
  readonly source: string;
  readonly rule: JsonObject;
}

/**
 * The set to send (§7, step 2): every active rule from another folder as
 * the hub returned it, then this folder's, against the active revision.
 * Ours go last, so a duplicate id names our file, the newcomer.
 */
export function mergeRules(
  active: RuleSet,
  folder: string,
  own: readonly OwnRule[],
): RuleSetRequest {
  return {
    basedOn: active.revision,
    rules: [
      ...active.rules
        .filter((r) => !owns(folder, r.source))
        .map((r) => ({ source: r.source, rule: r.definition })),
      ...own.map((r) => ({ source: r.source, rule: r.rule })),
    ],
  };
}

/** The rules a plan adds, changes and removes, by id. */
export interface Changes {
  readonly changed: readonly string[];
  readonly added: readonly string[];
  readonly removed: readonly string[];
}

export function changesOf(plan: RulePlan): Changes {
  const of = (change: string) =>
    plan.rules.filter((r) => r.change === change).map((r) => r.rule);
  return {
    changed: of("changed"),
    added: of("added"),
    removed: of("removed"),
  };
}

export const changesAny = (changes: Changes): boolean =>
  changes.changed.length + changes.added.length + changes.removed.length > 0;

/**
 * The files an apply followed, as the view prints them, for "Applied
 * rules/x.yaml": the files of the rules it added or changed, and where the
 * rules it removed were.
 */
export function savedFiles(
  folder: RulesFolder,
  changes: Changes,
  files: readonly RuleFile[],
  before: RuleSet,
): readonly string[] {
  const touched = new Set([...changes.changed, ...changes.added]);
  const removed = new Set(changes.removed);
  return [
    ...new Set([
      ...files.filter((f) => touched.has(f.id)).map((f) => f.file),
      ...before.rules
        .filter((r) => removed.has(r.rule) && owns(folder.path, r.source))
        .map((r) => shownPath(folder, r.source)),
    ]),
  ].sort();
}

/** The folder as read: every file for the view, and what it sends. */
export interface FolderRead {
  /** Every rule file, by path, with its own check's problems. */
  readonly infos: readonly RuleFileInfo[];
  /** The files that read and passed, with sources made absolute. */
  readonly files: readonly RuleFile[];
  /** Whether a file has a problem: then nothing is sent (§7). */
  readonly refused: boolean;
}

/** Reads the folder as rules apply does. A missing folder holds no rules. */
export async function readFolder(folder: RulesFolder): Promise<FolderRead> {
  if ((await folderKind(folder.path)) !== "folder")
    return { infos: [], files: [], refused: false };
  const shown = `${shownPath(folder, folder.path)}/`;
  // The file under the folder: its path as shown, less the folder's.
  const absolute = (file: string) =>
    join(folder.path, ...file.slice(shown.length).split("/"));
  const each = await readEach({ path: folder.path, shown, root: folder.path });
  const files = each.files.map((f) => ({ ...f, source: absolute(f.file) }));
  return {
    infos: infosOf(each, files, absolute),
    files,
    refused: each.unreadable.length + each.problems.length > 0,
  };
}

/** Each file once, by path: its rule at its line, or its problems. */
function infosOf(
  each: EachRead,
  files: readonly RuleFile[],
  absolute: (file: string) => string,
): RuleFileInfo[] {
  const infos = new Map<string, RuleFileInfo>();
  const add = (
    path: string,
    file: string,
    rules: RuleFileInfo["rules"],
    problems: readonly FileProblem[],
  ) => {
    const had = infos.get(path);
    infos.set(path, {
      path,
      file,
      rules: [...(had?.rules ?? []), ...rules],
      problems: [...(had?.problems ?? []), ...problems],
    });
  };
  for (const f of files)
    add(f.file, f.source, [{ id: f.id, line: f.locate("/rule").line }], []);
  for (const u of each.unreadable)
    add(u.file, absolute(u.file), [], [syntaxProblem(u)]);
  for (const p of each.problems)
    add(
      p.file,
      absolute(p.file),
      [],
      [
        {
          line: p.line,
          column: p.column,
          code: p.code,
          at: p.at === "" ? "/" : p.at,
          message: p.message,
        },
      ],
    );
  return [...infos.values()].sort((a, b) =>
    a.path < b.path ? -1 : a.path > b.path ? 1 : 0,
  );
}

/** A file the parser can't read, as E-RULE-SYNTAX words it (cli-rules §7). */
function syntaxProblem(u: Unreadable): FileProblem {
  return {
    line: u.line,
    column: u.column,
    code: "E-RULE-SYNTAX",
    at: "",
    message: unreadableMessage(u),
  };
}

/** What one try at the merge came to. */
type Landed =
  | { readonly kind: "applied"; readonly changes: Changes }
  | { readonly kind: "unchanged" }
  | { readonly kind: "refused"; readonly problems: readonly CheckProblem[] }
  /** Another apply landed first: merge again from the new set. */
  | { readonly kind: "stale"; readonly conflict: RulesConflictError };

const READ = { timeout: TIMEOUTS.read } as const;
const WRITE = { timeout: TIMEOUTS.rules, failed: RULES_FAILED.apply } as const;

/**
 * Applies the folder (§7): read it, and when every file passes its own
 * check, merge it into the hub's set, plan, and put it based on the
 * revision read. A file with a problem sends nothing, so the hub keeps its
 * previous set. 409 rules_changed merges again from the new set, and
 * 409 contracts_changed checks again (ADR-0017 §5), ATTEMPTS times each;
 * then the conflict is thrown as the hub's RulesConflictError. Any other
 * failure of the hub's is thrown as it is.
 */
export async function applyFolder(
  client: HubClient,
  folder: RulesFolder,
): Promise<ApplyOutcome> {
  const read = await readFolder(folder);
  if (read.refused) return { kind: "refused", byHub: false, files: read.infos };
  return applyMerge(client, folder, read);
}

/**
 * Leaving (§7): a joined session's merge with no rules of its own, so a
 * folder nobody watches no longer routes.
 */
export function leaveFolder(
  client: HubClient,
  folder: RulesFolder,
): Promise<ApplyOutcome> {
  return applyMerge(client, folder, { infos: [], files: [], refused: false });
}

async function applyMerge(
  client: HubClient,
  folder: RulesFolder,
  read: FolderRead,
): Promise<ApplyOutcome> {
  const own = read.files.map((f) => ({ source: f.source, rule: f.document }));
  let conflict: RulesConflictError | undefined;
  for (let attempt = 1; attempt <= ATTEMPTS; attempt++) {
    const active = await client.activeRules(READ);
    const request = mergeRules(active, folder.path, own);
    const landed = await land(client, request);
    switch (landed.kind) {
      case "applied":
        return {
          kind: "applied",
          files: read.infos,
          saved: savedFiles(folder, landed.changes, read.files, active),
          ...landed.changes,
        };
      case "unchanged":
        return { kind: "unchanged", files: read.infos };
      case "refused":
        return {
          kind: "refused",
          byHub: true,
          files: hubProblems(folder, read, active, landed.problems),
        };
      case "stale":
        conflict = landed.conflict;
        break;
    }
  }
  throw conflict ?? new RulesConflictError("rules_changed");
}

/**
 * Plans the set and puts it (§7, steps 3 and 4). On contracts_changed the
 * same set is planned again and, while it is still based on the same
 * revision with the same changes, put again: ATTEMPTS puts at most, then
 * the conflict is thrown.
 */
async function land(
  client: HubClient,
  request: RuleSetRequest,
): Promise<Landed> {
  let planned = await plan(client, request);
  for (let attempt = 1; ; attempt++) {
    if (planned.kind !== "plan") return planned;
    const changes = changesOf(planned.plan);
    if (!changesAny(changes)) return { kind: "unchanged" };
    try {
      const put = changesOf(await client.rules(request, true, WRITE));
      return changesAny(put)
        ? { kind: "applied", changes: put }
        : { kind: "unchanged" };
    } catch (error) {
      if (error instanceof RulesRefusedError)
        return { kind: "refused", problems: error.problems };
      if (!(error instanceof RulesConflictError)) throw error;
      if (error.conflict === "rules_changed")
        return { kind: "stale", conflict: error };
      if (attempt >= ATTEMPTS) throw error;
      const again = await plan(client, request);
      planned =
        again.kind === "plan" && !sameChanges(changesOf(again.plan), changes)
          ? stale(again.plan.basedOn)
          : again;
    }
  }
}

/** The plan of a set, or why it isn't one to put. */
async function plan(
  client: HubClient,
  request: RuleSetRequest,
): Promise<{ readonly kind: "plan"; readonly plan: RulePlan } | Landed> {
  try {
    const planned = await client.rules(request, false, WRITE);
    return planned.basedOn === request.basedOn
      ? { kind: "plan", plan: planned }
      : stale(planned.basedOn);
  } catch (error) {
    if (error instanceof RulesRefusedError)
      return { kind: "refused", problems: error.problems };
    throw error;
  }
}

const stale = (revision: number): Landed => ({
  kind: "stale",
  conflict: new RulesConflictError("rules_changed", revision),
});

function sameChanges(a: Changes, b: Changes): boolean {
  const key = (c: Changes) =>
    JSON.stringify([c.changed, c.added, c.removed].map((ids) => [...ids]));
  return key(a) === key(b);
}

/**
 * The hub's problems, which point into the set sent (/rules/3/rule/map/x),
 * on the files they are about (§7): this folder's at their line, another
 * folder's rule at its source, and any other on the folder itself. A
 * duplicate id names the other file too when it is this folder's.
 */
function hubProblems(
  folder: RulesFolder,
  read: FolderRead,
  active: RuleSet,
  problems: readonly CheckProblem[],
): RuleFileInfo[] {
  const others = active.rules.filter((r) => !owns(folder.path, r.source));
  const extra = new Map<string, RuleFileInfo>();
  const found = new Map<string, FileProblem[]>();
  const put = (path: string, file: string, problem: FileProblem) => {
    if (!read.infos.some((i) => i.path === path) && !extra.has(path))
      extra.set(path, { path, file, rules: [], problems: [] });
    found.set(path, [...(found.get(path) ?? []), problem]);
  };
  const onFile = (f: RuleFile, at: string, p: CheckProblem) => {
    put(f.file, f.source, { ...f.locate(at), ...words(p, at), rule: f.id });
  };
  for (const p of problems) {
    const into = inRule(p.at);
    const i = into?.index ?? -1;
    const own = read.files[i - others.length];
    const other: ActiveRule | undefined = others[i];
    if (into !== undefined && own !== undefined) {
      onFile(own, into.at, p);
      if (p.code === "rule_duplicate") {
        const first = read.files.find((f) => f.id === own.id);
        if (first !== undefined && first !== own) onFile(first, "/rule", p);
      }
    } else if (into !== undefined && other !== undefined)
      put(shownPath(folder, other.source), other.source, {
        line: 1,
        column: 1,
        ...words(p, into.at),
        rule: other.rule,
      });
    else
      put(`${shownPath(folder, folder.path)}/`, folder.path, {
        line: 1,
        column: 1,
        ...words(p, p.at),
      });
  }
  return [...read.infos, ...extra.values()].map((info) => ({
    ...info,
    problems: [
      ...info.problems,
      ...(found.get(info.path) ?? []).sort((a, b) => a.line - b.line),
    ],
  }));
}

/** A problem's code, pointer and message, the pointer as cli-rules shows it. */
function words(
  p: CheckProblem,
  at: string,
): Pick<FileProblem, "code" | "at" | "message"> {
  return { code: p.code, at: at === "" ? "/" : at, message: p.message };
}

/**
 * A file t can't test from (§7): it doesn't read as one rule, or neither
 * it nor the hub has the rule.
 */
export class RuleUnavailableError extends Error {
  readonly rule: string;
  /** The file as it failed to read, when it exists. */
  readonly unreadable: Unreadable | undefined;
  constructor(rule: string, unreadable?: Unreadable) {
    super(
      unreadable === undefined
        ? `${rule} isn't in a rule file or on the hub`
        : `${unreadable.file}:${String(unreadable.line)} ${unreadableMessage(unreadable)}`,
    );
    this.name = "RuleUnavailableError";
    this.rule = rule;
    this.unreadable = unreadable;
  }
}

/**
 * The test's request (§7, spec cli-dev §8.3): the rule as its file reads
 * now, or as the hub holds it when it has no file or the file is gone, on
 * the newest event it listens for, or a sample when there is none. file is
 * the absolute path the model's preview effect carries.
 */
export async function testRequest(
  client: HubClient,
  folder: RulesFolder,
  rule: string,
  file: string | null,
): Promise<RulePreviewRequest1> {
  const document =
    (file === null ? undefined : await fileRule(folder, rule, file)) ??
    (await client.activeRules(READ)).rules.find((r) => r.rule === rule)
      ?.definition;
  if (document === undefined) throw new RuleUnavailableError(rule);
  const on = document["on"];
  const newest =
    typeof on === "string"
      ? (await client.events({ on, limit: 1 }, READ)).events[0]
      : undefined;
  return newest === undefined
    ? { rule: document, sample: "one" }
    : { rule: document, event: newest.id };
}

/** Runs the test: the hub's preview of testRequest's request. */
export async function testRule(
  client: HubClient,
  folder: RulesFolder,
  rule: string,
  file: string | null,
): Promise<RulePreview> {
  return client.previewRule(await testRequest(client, folder, rule, file), {
    timeout: TIMEOUTS.rules,
    failed: RULES_FAILED.test,
  });
}

/** The rule in its file now; undefined when the file is gone. */
async function fileRule(
  folder: RulesFolder,
  rule: string,
  file: string,
): Promise<Record<string, unknown> | undefined> {
  let text: string;
  try {
    text = await readFile(file, "utf8");
  } catch (error) {
    if ((error as { code?: unknown }).code === "ENOENT") return undefined;
    throw error;
  }
  const parsed = parseRule(await import("yaml"), text, extname(file));
  if (parsed.kind !== "parsed")
    throw new RuleUnavailableError(rule, {
      ...parsed,
      file: shownPath(folder, file),
    });
  const { document } = parsed;
  // Anything but a mapping is sent as an empty rule: the preview's check
  // then says what it lacks.
  return typeof document === "object" &&
    document !== null &&
    !Array.isArray(document)
    ? (document as Record<string, unknown>)
    : {};
}

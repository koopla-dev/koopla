// Finds, parses and checks the rule files of a folder (ADR-0017 §3). Every
// file is read before anything is reported, so all broken files show at
// once. YAML and JSON go through one parser, `yaml` in YAML 1.2, loaded
// when a folder is read.
import type { Dirent } from "node:fs";
import { readdir, readFile, stat } from "node:fs/promises";
import { extname, join, relative, sep } from "node:path";
import { checkRule, type Problem } from "@koopla/spec/validate";
import type { JsonObject } from "../kit/index.js";
import { locate, type Position } from "../locate.js";

const EXTENSIONS = new Set([".yaml", ".yml", ".json"]);

/** What a path given as the folder is. */
export type FolderKind = "folder" | "file" | "missing";

export async function folderKind(path: string): Promise<FolderKind> {
  try {
    return (await stat(path)).isDirectory() ? "folder" : "file";
  } catch {
    return "missing";
  }
}

/** One rule file, read and checked. */
export interface RuleFile {
  /** The path as shown: the folder as typed, then the path under it. */
  readonly file: string;
  /** The path from the git root, or the current folder, with / (§3). */
  readonly source: string;
  readonly document: JsonObject;
  /** The rule's id: its "rule". */
  readonly id: string;
  /** Where a pointer into the document is in the file. */
  readonly locate: (pointer: string) => Position;
}

/** A file the parser can't read, or one that holds more than one rule. */
export type Unreadable =
  | ({
      readonly kind: "syntax";
      readonly file: string;
      readonly format: "yaml" | "json";
      /** The parser's message, as it wrote it. */
      readonly message: string;
    } & Position)
  | ({
      readonly kind: "documents";
      readonly file: string;
      /** How many documents it holds. */
      readonly count: number;
    } & Position);

/** A checker's problem, with where it is (ADR-0017 §3). */
export interface FileProblem extends Problem, Position {
  readonly file: string;
}

export type RulesRead =
  | { readonly kind: "read"; readonly files: readonly RuleFile[] }
  | { readonly kind: "unreadable"; readonly files: readonly Unreadable[] }
  | { readonly kind: "invalid"; readonly problems: readonly FileProblem[] };

export interface Folder {
  /** The folder's absolute path. */
  readonly path: string;
  /** How it is shown, with one trailing /: "rules/". */
  readonly shown: string;
  /** What sources are relative to: the git root, or the current folder. */
  readonly root: string;
}

/** Reads every rule file under the folder, sorted by path. */
export async function readRules(folder: Folder): Promise<RulesRead> {
  const { files, unreadable, problems } = await readEach(folder);
  if (unreadable.length > 0) return { kind: "unreadable", files: unreadable };
  if (problems.length > 0) return { kind: "invalid", problems };
  return { kind: "read", files };
}

/**
 * Every rule file under the folder, each in one of three lists: read and
 * checked, unreadable, or with the checker's problems. readRules keeps only
 * what stops a set; koopla dev shows the files that did read beside the
 * ones that didn't (ADR-0033 §7).
 */
export interface EachRead {
  readonly files: readonly RuleFile[];
  readonly unreadable: readonly Unreadable[];
  readonly problems: readonly FileProblem[];
}

/** Reads every rule file under the folder, sorted by path, keeping each. */
export async function readEach(folder: Folder): Promise<EachRead> {
  const yaml = await import("yaml");
  const paths = await ruleFiles(folder.path);
  const files: RuleFile[] = [];
  const unreadable: Unreadable[] = [];
  const problems: FileProblem[] = [];
  for (const path of paths) {
    const under = relative(folder.path, path).split(sep).join("/");
    const file = `${folder.shown}${under}`;
    const parsed = parseRule(yaml, await readFile(path, "utf8"), extname(path));
    if (parsed.kind !== "parsed") {
      unreadable.push({ ...parsed, file });
      continue;
    }
    const found = checkRule(parsed.document);
    if (found.length > 0) {
      problems.push(
        ...found.map((p) => ({ ...p, file, ...parsed.locate(p.at) })),
      );
      continue;
    }
    const document = parsed.document as JsonObject;
    files.push({
      file,
      source: relative(folder.root, path).split(sep).join("/"),
      document,
      id: typeof document["rule"] === "string" ? document["rule"] : "",
      locate: parsed.locate,
    });
  }
  return { files, unreadable, problems };
}

type Yaml = typeof import("yaml");

export type Parsed =
  | {
      readonly kind: "parsed";
      readonly document: unknown;
      readonly locate: (pointer: string) => Position;
    }
  | Omit<Extract<Unreadable, { kind: "syntax" }>, "file">
  | Omit<Extract<Unreadable, { kind: "documents" }>, "file">;

/**
 * Parses one rule file's text: YAML 1.2 with the core schema and unique
 * keys, which reads JSON too. extension picks the word for a syntax error.
 */
export function parseRule(yaml: Yaml, text: string, extension: string): Parsed {
  const lines = new yaml.LineCounter();
  const documents = yaml.parseAllDocuments(text, {
    version: "1.2",
    schema: "core",
    uniqueKeys: true,
    prettyErrors: false,
    lineCounter: lines,
  });
  const position = (offset: number): Position => {
    const { line, col } = lines.linePos(offset);
    return { line, column: col };
  };
  const all = Array.isArray(documents) ? documents : [documents];
  const format = extension === ".json" ? "json" : "yaml";
  for (const document of all) {
    const error = document.errors[0];
    if (error !== undefined)
      return {
        kind: "syntax",
        format,
        message: error.message,
        ...position(error.pos[0]),
      };
  }
  const [first, second] = all;
  if (second !== undefined)
    return {
      kind: "documents",
      count: all.length,
      ...position(documentStart(text, first?.directives.docStart === true)),
    };
  if (first === undefined)
    return { kind: "parsed", document: null, locate: () => position(0) };
  return {
    kind: "parsed",
    document: first.toJS({ maxAliasCount: 100 }) as unknown,
    locate: (pointer) => locate(first, lines, pointer),
  };
}

/** The offset of the second document's "---". */
function documentStart(text: string, firstMarked: boolean): number {
  const markers = [...text.matchAll(/^---(?=\s|$)/gmu)];
  return markers[firstMarked ? 1 : 0]?.index ?? 0;
}

/**
 * Every .yaml, .yml and .json file under a folder, recursively, sorted by
 * path. Names starting with "." are skipped; symlinked files are read and
 * symlinked folders aren't followed.
 */
async function ruleFiles(root: string): Promise<string[]> {
  const out: string[] = [];
  const walk = async (dir: string): Promise<void> => {
    const entries: Dirent[] = await readdir(dir, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.name.startsWith(".")) continue;
      const path = join(dir, entry.name);
      if (entry.isDirectory()) await walk(path);
      else if (
        EXTENSIONS.has(extname(entry.name).toLowerCase()) &&
        (entry.isFile() || (entry.isSymbolicLink() && (await isFile(path))))
      )
        out.push(path);
    }
  };
  await walk(root);
  const key = (path: string): string =>
    relative(root, path).split(sep).join("/");
  return out.sort((a, b) => (key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0));
}

async function isFile(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isFile();
  } catch {
    return false;
  }
}

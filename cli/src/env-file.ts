// .env.local: reading it, the same way for every command that does
// (ADR-0017 §1), and koopla dev's block: its values written in place with a
// comment line saying what they replaced, put back when it quits (ADR-0036
// §4). pair plans its own writes in commands/pair/env-file.ts.
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { parseEnv } from "node:util";
import { DEFAULT_HUB } from "./hub/index.js";
import { writeAtomic } from "./write-atomic.js";

export const ENV_FILE = ".env.local";

/** A new .env.local is readable by its owner only. */
export const ENV_FILE_MODE = 0o600;

/** The file's text and values; both empty when it doesn't exist. */
export interface EnvFile {
  readonly text: string | undefined;
  readonly values: Readonly<Record<string, string>>;
}

export function parseEnvFile(text: string | undefined): EnvFile {
  if (text === undefined) return { text, values: {} };
  const values: Record<string, string> = {};
  for (const [key, value] of Object.entries(parseEnv(text)))
    if (value !== undefined) values[key] = value;
  return { text, values };
}

/** The file in root, parsed; empty when it doesn't exist or is a folder. */
export async function readEnvFile(root: string): Promise<EnvFile> {
  try {
    return parseEnvFile(await readFile(join(root, ENV_FILE), "utf8"));
  } catch (error) {
    const code = (error as { code?: unknown }).code;
    if (code === "ENOENT" || code === "EISDIR" || code === "ENOTDIR")
      return parseEnvFile(undefined);
    throw error;
  }
}

/**
 * Writes the file in root atomically: a temp file beside it, then a rename.
 * An existing file keeps its mode, a new one is 0600. A symlink is written
 * through to its target.
 */
export async function writeEnvFile(root: string, text: string): Promise<void> {
  await writeAtomic(join(root, ENV_FILE), text, ENV_FILE_MODE);
}

// ------------------------------------------------------------ the dev block

/** What koopla dev writes, in this order (ADR-0016 §5). */
export const DEV_VARIABLES = ["KOOPLA_TOKEN", "KOOPLA_HUB"] as const;
export type DevVariable = (typeof DEV_VARIABLES)[number];

/** The comment line's JSON, and the pid that wrote it. */
export interface DevBlock {
  /** The koopla dev that wrote it: alive, E-DEV-ALREADY-RUNNING; dead, put it back. */
  readonly pid: number;
  /** What koopla dev wrote. */
  readonly wrote: Readonly<Partial<Record<DevVariable, string>>>;
  /** Each written variable's value before, or null when the file had none. */
  readonly saved: Readonly<Partial<Record<DevVariable, string | null>>>;
}

const BLOCK_LINE =
  /^# koopla dev \(pid (\d+)\) puts back what it replaced when it quits: (\{.*\})\s*$/u;

/** The dev block in a file's text: its last comment line, if it reads. */
export function readDevBlock(text: string | undefined): DevBlock | undefined {
  if (text === undefined) return undefined;
  const lines = text.split(/\r?\n/u);
  for (let i = lines.length - 1; i >= 0; i--) {
    const match = BLOCK_LINE.exec(lines[i] ?? "");
    if (match === null) continue;
    return blockOf(Number(match[1]), match[2] ?? "");
  }
  return undefined;
}

/**
 * The file with koopla dev's values written in place, every other byte
 * kept, and the comment line at its end. KOOPLA_TOKEN always; KOOPLA_HUB
 * when the file has the line or the hub isn't the default, as pair does. A
 * block already there, left by a koopla dev that died, is put back first,
 * so saved holds the file's own values. The caller checks that its pid is
 * dead.
 */
export function writeDevBlock(
  text: string | undefined,
  values: { readonly token: string; readonly hub: string },
  pid: number,
): { readonly text: string; readonly block: DevBlock } {
  const before = putBackDevBlock(text ?? "");
  const file = linesOf(before);
  const current = parseEnvFile(before).values;
  const writes: [DevVariable, string][] = [["KOOPLA_TOKEN", values.token]];
  if (values.hub !== DEFAULT_HUB || hasLine(file.lines, "KOOPLA_HUB"))
    writes.push(["KOOPLA_HUB", values.hub]);
  const wrote: Partial<Record<DevVariable, string>> = {};
  const saved: Partial<Record<DevVariable, string | null>> = {};
  for (const [name, value] of writes) {
    saved[name] = current[name] ?? null;
    wrote[name] = value;
    setLine(file.lines, name, value);
  }
  const block: DevBlock = { pid, wrote, saved };
  file.lines.push(blockLine(block));
  return { text: textOf(file), block };
}

/**
 * The file with koopla dev's block put back: each variable that still
 * holds what it wrote gets its saved value again, or loses its line when
 * there was none. A value changed meanwhile, such as by koopla pair, is
 * left alone. Then the comment line goes. Without a block, text unchanged.
 */
export function putBackDevBlock(text: string): string {
  const block = readDevBlock(text);
  if (block === undefined) return text;
  const file = linesOf(text);
  const current = parseEnvFile(text).values;
  for (const name of DEV_VARIABLES) {
    const wrote = block.wrote[name];
    if (wrote === undefined || current[name] !== wrote) continue;
    const saved = block.saved[name] ?? null;
    if (saved === null)
      file.lines = file.lines.filter((line) => !lineOf(name).test(line));
    else setLine(file.lines, name, saved);
  }
  file.lines = file.lines.filter((line) => !BLOCK_LINE.test(line));
  return textOf(file);
}

function blockLine(block: DevBlock): string {
  const json = JSON.stringify({ wrote: block.wrote, saved: block.saved });
  return `# koopla dev (pid ${String(block.pid)}) puts back what it replaced when it quits: ${json}`;
}

function blockOf(pid: number, json: string): DevBlock | undefined {
  let body: unknown;
  try {
    body = JSON.parse(json);
  } catch {
    return undefined;
  }
  if (typeof body !== "object" || body === null) return undefined;
  const { wrote, saved } = body as Record<string, unknown>;
  if (!isRecord(wrote) || !isRecord(saved)) return undefined;
  const block: {
    wrote: Partial<Record<DevVariable, string>>;
    saved: Partial<Record<DevVariable, string | null>>;
  } = { wrote: {}, saved: {} };
  for (const [name, value] of Object.entries(wrote)) {
    if (!isDevVariable(name) || typeof value !== "string") return undefined;
    block.wrote[name] = value;
  }
  for (const [name, value] of Object.entries(saved)) {
    if (!isDevVariable(name) || (typeof value !== "string" && value !== null))
      return undefined;
    block.saved[name] = value;
  }
  if (Object.keys(block.wrote).length === 0) return undefined;
  return { pid, ...block };
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const isDevVariable = (name: string): name is DevVariable =>
  (DEV_VARIABLES as readonly string[]).includes(name);

/** A file as lines, with its line ending and whether it ends in one. */
interface Lines {
  lines: string[];
  readonly eol: string;
  readonly finalNewline: boolean;
}

function linesOf(text: string): Lines {
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  const finalNewline = text === "" || /\r?\n$/u.test(text);
  const lines = text === "" ? [] : text.split(/\r?\n/u);
  if (finalNewline && lines.at(-1) === "") lines.pop();
  return { lines, eol, finalNewline };
}

function textOf({ lines, eol, finalNewline }: Lines): string {
  if (lines.length === 0) return "";
  return `${lines.join(eol)}${finalNewline ? eol : ""}`;
}

/** KEY=… or export KEY=…, with any spacing. Group 1 is "export ". */
function lineOf(name: DevVariable): RegExp {
  return new RegExp(`^\\s*(export\\s+)?${name}\\s*=`, "u");
}

function hasLine(lines: readonly string[], name: DevVariable): boolean {
  return lines.some((line) => lineOf(name).test(line));
}

/** Rewrites every line of name in place, keeping export; or appends one. */
function setLine(lines: string[], name: DevVariable, value: string): void {
  let found = false;
  for (const [i, line] of lines.entries()) {
    const match = lineOf(name).exec(line);
    if (match === null) continue;
    lines[i] =
      `${match[1] === undefined ? "" : "export "}${name}=${quoted(value)}`;
    found = true;
  }
  if (!found) lines.push(`${name}=${quoted(value)}`);
}

/**
 * A value as a dotenv line holds it: bare when it can be, else in single
 * quotes, which keep every byte, or double quotes for a value with a single
 * quote or a newline.
 */
function quoted(value: string): string {
  if (/^[\w@%+=:,./~-]*$/u.test(value)) return value;
  if (!value.includes("'") && !value.includes("\n")) return `'${value}'`;
  return `"${value.replaceAll("\n", "\\n")}"`;
}

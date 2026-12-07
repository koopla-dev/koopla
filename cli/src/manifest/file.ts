// Reads and checks koopla.json, and writes it atomically, keeping its
// indentation, line endings and key order (ADR-0014 §5).
import { existsSync } from "node:fs";
import { readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { checkManifest, type Problem } from "@koopla/spec/validate";
import type { JsonObject } from "../kit/index.js";
import { isObject } from "./json.js";

export const MANIFEST_FILE = "koopla.json";
const YAML_FILES = ["koopla.yaml", "koopla.yml"];

/** How a file is written, so a rewrite only changes what changed. */
export interface Format {
  /** "  ", "    " or "\t" */
  readonly indent: string;
  readonly eol: "\n" | "\r\n";
  readonly finalNewline: boolean;
}

export const DEFAULT_FORMAT: Format = {
  indent: "  ",
  eol: "\n",
  finalNewline: true,
};

export type ManifestRead =
  | { readonly kind: "missing" }
  /** koopla.yaml without koopla.json: init won't write a second document. */
  | { readonly kind: "yaml"; readonly file: string }
  | {
      readonly kind: "not-json";
      readonly line: number;
      readonly column: number;
      readonly message: string;
    }
  | { readonly kind: "invalid"; readonly problems: readonly Problem[] }
  | {
      readonly kind: "found";
      readonly document: JsonObject;
      /** The file as read, for positions in it (ADR-0021 §7). */
      readonly text: string;
      readonly format: Format;
    };

export async function readManifest(root: string): Promise<ManifestRead> {
  const path = join(root, MANIFEST_FILE);
  if (!existsSync(path)) {
    const yaml = YAML_FILES.find((file) => existsSync(join(root, file)));
    return yaml === undefined
      ? { kind: "missing" }
      : { kind: "yaml", file: yaml };
  }
  const text = await readFile(path, "utf8");
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    return { kind: "not-json", ...syntaxError(text, error) };
  }
  const problems = checkDocument(parsed);
  if (problems.length > 0 || !isObject(parsed))
    return { kind: "invalid", problems };
  return { kind: "found", document: parsed, text, format: formatOf(text) };
}

/**
 * The read path's check: the spec's checker, problems unchanged. The CLI's
 * conformance suite runs it against spec/fixtures (ADR-0004 §5).
 */
export function checkDocument(doc: unknown): readonly Problem[] {
  const checked = checkManifest(doc);
  return checked.ok ? [] : checked.problems;
}

/** Writes through a temp file and a rename, so Ctrl-C never leaves half. */
export async function writeManifest(
  root: string,
  document: JsonObject,
  format: Format,
): Promise<void> {
  await writeAtomic(join(root, MANIFEST_FILE), render(document, format));
}

export function render(document: JsonObject, format: Format): string {
  const text = JSON.stringify(document, null, format.indent);
  const lines = format.eol === "\n" ? text : text.replaceAll("\n", "\r\n");
  return format.finalNewline ? `${lines}${format.eol}` : lines;
}

export async function writeAtomic(path: string, text: string): Promise<void> {
  const temp = `${path}.${String(Date.now())}.tmp`;
  try {
    await writeFile(temp, text, "utf8");
    await rename(temp, path);
  } finally {
    await rm(temp, { force: true });
  }
}

export function formatOf(text: string): Format {
  const indent = /^\{\r?\n([ \t]+)\S/u.exec(text)?.[1] ?? DEFAULT_FORMAT.indent;
  return {
    indent,
    eol: text.includes("\r\n") ? "\r\n" : "\n",
    finalNewline: text.endsWith("\n"),
  };
}

function syntaxError(
  text: string,
  error: unknown,
): { line: number; column: number; message: string } {
  const raw = error instanceof Error ? error.message : String(error);
  const lineColumn = /\(line (\d+) column (\d+)\)/u.exec(raw);
  const position = /at position (\d+)/u.exec(raw);
  let line = 1;
  let column = 1;
  if (lineColumn !== null) {
    line = Number(lineColumn[1]);
    column = Number(lineColumn[2]);
  } else if (position !== null) {
    const before = text.slice(0, Number(position[1]));
    line = before.split("\n").length;
    column = before.length - before.lastIndexOf("\n");
  }
  const message = raw
    .replace(/\s*in JSON at position \d+.*$/u, "")
    .replace(/\s*\(line \d+ column \d+\)$/u, "");
  return {
    line,
    column,
    message: message.charAt(0).toLowerCase() + message.slice(1),
  };
}

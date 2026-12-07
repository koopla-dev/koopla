// Code shown in the docs is checked (ADR-0028 §3): a `file="<repo path>"`
// block must equal that file, and a `check="manifest"` or `check="rule"`
// block must pass the spec's checker.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { visit } from "unist-util-visit";
import { parse as parseYaml } from "yaml";
import { parseFenceMeta, type CodeCheckKind } from "./meta.ts";
import { parseTree } from "./parse.ts";
import { repoRoot } from "./repo.ts";
import { MarkdownError } from "./types.ts";

/** A code block that names a file or a check. */
export interface CodeCheck {
  /** The line of its opening fence. */
  readonly line: number;
  readonly lang: string;
  readonly code: string;
  readonly file?: string;
  readonly check?: CodeCheckKind;
}

/** Every block in a docs or release source with `file=` or `check=`. */
export function collectCodeChecks(source: string): CodeCheck[] {
  const checks: CodeCheck[] = [];
  visit(parseTree(source, "docs"), "code", (node) => {
    const { file, check } = parseFenceMeta(node.meta);
    if (file === undefined && check === undefined) return;
    checks.push({
      line: node.position?.start.line ?? 0,
      lang: node.lang ?? "",
      code: node.value,
      ...(file === undefined ? {} : { file }),
      ...(check === undefined ? {} : { check }),
    });
  });
  return checks;
}

function parseDocument(block: CodeCheck, fail: (p: string) => never): unknown {
  try {
    if (block.lang === "json") return JSON.parse(block.code) as unknown;
    if (block.lang === "yaml") return parseYaml(block.code) as unknown;
  } catch (error) {
    fail(`the ${block.lang} block doesn't parse: ${(error as Error).message}`);
  }
  return fail(`check="${String(block.check)}" needs a json or yaml block`);
}

/**
 * Checks one block.
 *
 * @throws {MarkdownError} when it differs from its file or fails its check.
 */
export async function verifyCodeCheck(
  block: CodeCheck,
  path: string,
): Promise<void> {
  const fail = (problem: string): never => {
    throw new MarkdownError(path, block.line, problem);
  };
  if (block.file !== undefined) {
    let text: string;
    try {
      text = readFileSync(join(repoRoot(), block.file), "utf8");
    } catch {
      return fail(`file="${block.file}" doesn't exist`);
    }
    if (text.replace(/\n$/u, "") !== block.code) {
      fail(`the block differs from ${block.file}: copy the file into it again`);
    }
  }
  if (block.check === undefined) return;
  const document = parseDocument(block, fail);
  const { checkManifest, checkRule } = await import("@koopla/spec/validate");
  const result =
    block.check === "manifest" ? checkManifest(document) : undefined;
  const problems =
    result === undefined
      ? checkRule(document)
      : result.ok
        ? []
        : result.problems;
  const [first] = problems;
  if (first !== undefined) {
    fail(
      `the ${block.check} fails the spec's checker: ${first.code} at "${first.at}": ${first.message}${problems.length > 1 ? ` (and ${String(problems.length - 1)} more)` : ""}`,
    );
  }
}

/** Checks every `file=` and `check=` block in a source. */
export async function verifyCodeChecks(
  source: string,
  path: string,
): Promise<void> {
  for (const block of collectCodeChecks(source)) {
    await verifyCodeCheck(block, path);
  }
}

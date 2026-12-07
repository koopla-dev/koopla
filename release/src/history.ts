/**
 * The PRs merged since the last stable tag, from git and `gh` (ADR-0029 §11).
 *
 * @module
 */
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { MergedPR } from "./draft.ts";

const run = promisify(execFile);

/** git or gh failed, or answered something the drafter can't read. */
export class HistoryError extends Error {
  override readonly name = "HistoryError";
}

async function output(
  command: string,
  args: readonly string[],
  cwd: string,
): Promise<string> {
  try {
    const { stdout } = await run(command, args, {
      cwd,
      maxBuffer: 64 * 1024 * 1024,
    });
    return stdout;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new HistoryError(`${command} ${args.join(" ")} failed: ${message}`, {
      cause: error,
    });
  }
}

const stableTag = /^v(\d+)\.(\d+)\.(\d+)$/u;

/** The highest `vX.Y.Z` tag reachable from `ref`, or undefined. */
export function lastStable(tags: readonly string[]): string | undefined {
  let best: { tag: string; parts: number[] } | undefined;
  for (const tag of tags) {
    const match = stableTag.exec(tag.trim());
    if (match === null) continue;
    const parts = match.slice(1).map(Number);
    if (best === undefined || compare(parts, best.parts) > 0) {
      best = { tag: tag.trim(), parts };
    }
  }
  return best?.tag;
}

function compare(a: readonly number[], b: readonly number[]): number {
  for (let i = 0; i < 3; i++) {
    const diff = (a[i] ?? 0) - (b[i] ?? 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

const prSuffix = /\(#(\d+)\)\s*$/u;

/** PR numbers from squash-commit subjects, oldest first. */
export function prNumbers(subjects: readonly string[]): number[] {
  const numbers: number[] = [];
  for (const subject of subjects) {
    const match = prSuffix.exec(subject);
    if (match?.[1] !== undefined) numbers.push(Number(match[1]));
  }
  return numbers;
}

/**
 * The PRs squash-merged into `ref`'s first-parent history since the last
 * stable tag, or since the start while there is none. Oldest first.
 */
export async function mergedSinceLastTag(
  cwd: string,
  ref: string,
): Promise<{ since: string | undefined; prs: MergedPR[] }> {
  const tags = (
    await output("git", ["tag", "--merged", ref, "--list", "v*"], cwd)
  ).split("\n");
  const since = lastStable(tags);
  const range = since === undefined ? ref : `${since}..${ref}`;
  const log = await output(
    "git",
    ["log", "--first-parent", "--reverse", "--format=%s", range],
    cwd,
  );
  const numbers = prNumbers(log.split("\n"));
  return { since, prs: await readPRs(cwd, numbers) };
}

/** Each PR's title and body through `gh`, in the order given. */
export async function readPRs(
  cwd: string,
  numbers: readonly number[],
): Promise<MergedPR[]> {
  const prs: MergedPR[] = [];
  // A few at a time: one gh call per PR.
  for (let i = 0; i < numbers.length; i += 8) {
    const batch = numbers.slice(i, i + 8).map(async (number) => {
      const json = await output(
        "gh",
        ["pr", "view", String(number), "--json", "title,body"],
        cwd,
      );
      const parsed = JSON.parse(json) as { title?: unknown; body?: unknown };
      if (typeof parsed.title !== "string" || typeof parsed.body !== "string") {
        throw new HistoryError(
          `gh pr view ${String(number)} returned no title or body`,
        );
      }
      return { number, title: parsed.title, body: parsed.body };
    });
    prs.push(...(await Promise.all(batch)));
  }
  return prs;
}

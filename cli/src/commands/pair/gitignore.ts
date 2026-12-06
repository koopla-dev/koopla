// Whether git would pick up .env.local, and the .gitignore change that stops
// it (ADR-0016 §6). Git is the authority; without a repository, the app
// root's .gitignore is read for the exact line.
import type { Exec } from "../../router/index.js";

export const GITIGNORE = ".gitignore";

export type GitAnswer =
  | { readonly kind: "tracked" }
  | { readonly kind: "ignored" }
  | { readonly kind: "not-ignored" }
  /** No repository to ask, or no git: the fallback decides. */
  | { readonly kind: "no-repository" };

/** Asks git, in the app root, about file. */
export async function askGit(
  exec: Exec,
  root: string,
  file: string,
  signal: AbortSignal,
): Promise<GitAnswer> {
  const run = (args: readonly string[]) =>
    exec("git", args, { cwd: root, signal });
  const listed = await run(["ls-files", "--error-unmatch", "--", file]);
  if (listed.exitCode === 0) return { kind: "tracked" };
  if (listed.exitCode !== 1) return { kind: "no-repository" };
  const ignored = await run(["check-ignore", "-q", "--no-index", "--", file]);
  switch (ignored.exitCode) {
    case 0:
      return { kind: "ignored" };
    case 1:
      return { kind: "not-ignored" };
    default:
      return { kind: "no-repository" };
  }
}

export type GitignorePlan =
  | { readonly change: "unchanged" }
  | { readonly change: "created" | "updated"; readonly text: string };

/**
 * The app root's .gitignore after pair, from git's answer and the file's
 * text. Outside a repository, only a line that is exactly the file or /file
 * counts as covering it.
 */
export function planGitignore(
  answer: Exclude<GitAnswer, { kind: "tracked" }>,
  current: string | undefined,
  file: string,
): GitignorePlan {
  const covered =
    answer.kind === "ignored" ||
    (answer.kind === "no-repository" &&
      current
        ?.split(/\r?\n/u)
        .some((line) => line.trim() === file || line.trim() === `/${file}`) ===
        true);
  if (covered) return { change: "unchanged" };
  if (current === undefined) return { change: "created", text: `${file}\n` };
  const eol = current.includes("\r\n") ? "\r\n" : "\n";
  const before = current === "" || current.endsWith("\n") ? "" : eol;
  return { change: "updated", text: `${current}${before}${file}${eol}` };
}

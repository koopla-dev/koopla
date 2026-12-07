// What git says about the rules folder (ADR-0017 §3): the commit to record,
// whether the folder has changes that aren't committed, and the root that
// sources are relative to. Git runs only through exec.
import type { Exec } from "../router/index.js";

/** The API's limit on RuleSetRequest.commit. */
export const COMMIT_LIMIT = 100;
const DIRTY = "-dirty";

export type GitState =
  /** Outside a repository, or without git: commit is left out. */
  | { readonly kind: "not-in-git" }
  | {
      readonly kind: "commit";
      /** The repository's root, which sources are relative to. */
      readonly root: string;
      /** main@4f2a91c, or 4f2a91c on a detached HEAD, with -dirty added. */
      readonly commit: string;
      /** The folder has uncommitted or untracked changes. */
      readonly dirty: boolean;
    };

export async function gitState(
  exec: Exec,
  cwd: string,
  folder: string,
  signal: AbortSignal,
): Promise<GitState> {
  const git = async (args: readonly string[]): Promise<string | undefined> => {
    const result = await exec("git", args, { cwd, signal });
    return result.exitCode === 0 ? result.output.trim() : undefined;
  };
  const root = await git(["rev-parse", "--show-toplevel"]);
  const sha = await git(["rev-parse", "--short=7", "HEAD"]);
  if (root === undefined || root === "" || sha === undefined || sha === "")
    return { kind: "not-in-git" };
  const branch = await git(["symbolic-ref", "--quiet", "--short", "HEAD"]);
  const status = await git([
    "status",
    "--porcelain",
    "--untracked-files=all",
    "--",
    folder,
  ]);
  const dirty = status !== undefined && status !== "";
  return { kind: "commit", root, commit: commitOf(branch, sha, dirty), dirty };
}

/**
 * <branch>@<sha>, with the branch shortened so the whole fits the API's
 * 100 characters, or the sha alone on a detached HEAD.
 */
export function commitOf(
  branch: string | undefined,
  sha: string,
  dirty: boolean,
): string {
  const tail = `${sha}${dirty ? DIRTY : ""}`;
  if (branch === undefined || branch === "") return tail;
  const room = COMMIT_LIMIT - tail.length - 1;
  const name = branch.length > room ? `${branch.slice(0, room - 1)}…` : branch;
  return `${name}@${tail}`;
}

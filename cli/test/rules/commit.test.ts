// rules/commit: what git says about the rules folder (ADR-0017 §3, §10),
// with exec scripted.
import { describe, expect, it } from "vitest";
import { COMMIT_LIMIT, commitOf, gitState } from "../../src/rules/index.js";
import type { Exec, ExecResult } from "../../src/router/index.js";

const signal = new AbortController().signal;

/** git's answers by subcommand; anything else fails as git does. */
function git(answers: Readonly<Record<string, ExecResult>>): Exec {
  return (command, args) => {
    if (command !== "git")
      return Promise.resolve({ exitCode: 127, output: "" });
    const key = args.slice(0, 2).join(" ");
    return Promise.resolve(answers[key] ?? { exitCode: 128, output: "fatal" });
  };
}

const ok = (output: string): ExecResult => ({
  exitCode: 0,
  output: `${output}\n`,
});
const REPO = {
  "rev-parse --show-toplevel": ok("/work/shop"),
  "rev-parse --short=7": ok("4f2a91c"),
  "symbolic-ref --quiet": ok("main"),
  "status --porcelain": ok(""),
};

describe("gitState", () => {
  it("names the branch and sha", async () => {
    expect(await gitState(git(REPO), "/work/shop", "rules", signal)).toEqual({
      kind: "commit",
      root: "/work/shop",
      commit: "main@4f2a91c",
      dirty: false,
    });
  });

  it("names only the sha on a detached HEAD", async () => {
    const state = await gitState(
      git({ ...REPO, "symbolic-ref --quiet": { exitCode: 1, output: "" } }),
      "/work/shop",
      "rules",
      signal,
    );
    expect(state).toMatchObject({ commit: "4f2a91c" });
  });

  it("adds -dirty for changed or untracked files in the folder", async () => {
    for (const status of [" M rules/a.yaml", "?? rules/new.yaml"]) {
      const state = await gitState(
        git({ ...REPO, "status --porcelain": ok(status) }),
        "/work/shop",
        "rules",
        signal,
      );
      expect(state).toMatchObject({
        commit: "main@4f2a91c-dirty",
        dirty: true,
      });
    }
  });

  it("is not in git outside a repository, without git, or before a first commit", async () => {
    for (const exec of [
      git({}),
      (() => Promise.resolve({ exitCode: 127, output: "" })) satisfies Exec,
      git({ ...REPO, "rev-parse --short=7": { exitCode: 128, output: "" } }),
    ]) {
      expect(await gitState(exec, "/work/shop", "rules", signal)).toEqual({
        kind: "not-in-git",
      });
    }
  });
});

describe("commitOf", () => {
  it("shortens a long branch so the commit fits the API's limit", () => {
    const commit = commitOf("feature/".padEnd(150, "x"), "4f2a91c", true);
    expect(commit.length).toBe(COMMIT_LIMIT);
    expect(commit.endsWith("…@4f2a91c-dirty")).toBe(true);
  });
});

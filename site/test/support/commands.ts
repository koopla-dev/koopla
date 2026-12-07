// The `koopla` commands that code on a page runs, for test:dist's check that
// each is in the CLI's registry (BORG-495). Code runs the CLI where `koopla`,
// or `@koopla/cli` after a package runner, starts a line, follows a `$ `
// prompt, a package runner such as `npx --yes`, or opens a quoted string.
// Prose and output that only mention the word, such as "its koopla markers",
// don't count.

const INVOCATION =
  /(?:^[ \t]*|\$ |"|\b(?:npx(?: --yes| -y)?|pnpm (?:exec|dlx)|yarn(?: dlx)?|bunx) )(?:koopla|@koopla\/cli)((?: [a-z][a-z0-9-]*(?![a-z0-9./-]))*)/gmu;

/**
 * The words after each `koopla` that the text runs, up to the first flag,
 * placeholder or path: `npx koopla rules apply rules/` gives
 * ["rules", "apply"]. A run with no words, such as
 * `koopla --help`, gives nothing.
 */
export function shownCommands(text: string): string[][] {
  return [...text.matchAll(INVOCATION)]
    .map((m) => (m[1] ?? "").split(" ").filter((w) => w !== ""))
    .filter((words) => words.length > 0);
}

/** Whether the words start with one of the registry's command paths. */
export function isCommand(
  words: readonly string[],
  paths: readonly (readonly string[])[],
): boolean {
  return paths.some(
    (path) =>
      path.length <= words.length && path.every((w, i) => words[i] === w),
  );
}

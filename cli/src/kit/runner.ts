// How the user ran koopla, so every command hint matches it (OUTPUT.md §8).

/**
 * "npx koopla" when launched through npx or pnpm dlx, "koopla" otherwise.
 * npx sets npm_command to "exec", and pnpm dlx to "dlx".
 */
export function runnerOf(
  env: Readonly<Record<string, string | undefined>>,
): string {
  const command = env["npm_command"];
  return command === "exec" || command === "dlx" ? "npx koopla" : "koopla";
}

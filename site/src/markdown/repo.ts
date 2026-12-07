// The repo root, for the paths sources name: `file=` blocks and the spec's
// relative links. Found by walking up from this module to
// pnpm-workspace.yaml, so it holds from src/, a test or a bundled build.
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

let root: string | undefined;

export function repoRoot(): string {
  if (root !== undefined) return root;
  let dir = dirname(fileURLToPath(import.meta.url));
  while (!existsSync(join(dir, "pnpm-workspace.yaml"))) {
    const parent = dirname(dir);
    if (parent === dir)
      throw new Error("no pnpm-workspace.yaml above the site");
    dir = parent;
  }
  root = dir;
  return root;
}

// Writing a file atomically, for pair's files and koopla dev's .env.local
// block (ADR-0016 §5, ADR-0033 §4).
import { chmod, realpath, rename, rm, stat, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";

/**
 * Writes a file atomically: a temp file in its folder, then a rename. An
 * existing file keeps its mode, a new one gets newMode. A symlink is
 * written through to its target.
 */
export async function writeAtomic(
  path: string,
  text: string,
  newMode: number,
): Promise<void> {
  const to = await targetOf(path);
  let mode = newMode;
  try {
    mode = (await stat(to)).mode & 0o777;
  } catch (error) {
    if (!isMissing(error)) throw error;
  }
  const temp = join(dirname(to), `.${basename(to)}.${String(Date.now())}.tmp`);
  try {
    await writeFile(temp, text, { encoding: "utf8", mode });
    // The umask may have taken bits off.
    await chmod(temp, mode);
    await rename(temp, to);
  } finally {
    await rm(temp, { force: true });
  }
}

/** Where a path really is: its symlink's target, or itself. */
export async function targetOf(path: string): Promise<string> {
  try {
    return await realpath(path);
  } catch (error) {
    if (isMissing(error)) return path;
    throw error;
  }
}

function isMissing(error: unknown): boolean {
  return error instanceof Error && "code" in error && error.code === "ENOENT";
}

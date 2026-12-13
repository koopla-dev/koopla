// Checking and writing the files pairing changes (ADR-0016 §5, §6, §7), for
// pair and koopla dev (ADR-0036 §4).
import { constants } from "node:fs";
import { access, readFile, stat } from "node:fs/promises";
import { dirname, join } from "node:path";
import { targetOf, writeAtomic } from "../../write-atomic.js";
import type { Unwritable } from "./pairing-errors.js";

/** A file's text, or undefined when it doesn't exist. */
export async function readOptional(
  root: string,
  file: string,
): Promise<string | undefined> {
  try {
    return await readFile(join(root, file), "utf8");
  } catch (error) {
    // A folder is reported by unwritable(), before anything is written.
    if (isMissing(error) || codeOf(error) === "EISDIR") return undefined;
    throw error;
  }
}

/**
 * Why a file in root can't be written atomically, or undefined. An existing
 * file must be a regular, writable file, and its folder writable for the
 * temp file. A symlink is checked at its target.
 */
export async function unwritable(
  root: string,
  file: string,
): Promise<Unwritable | undefined> {
  const path = await targetOf(join(root, file));
  try {
    const found = await stat(path);
    if (found.isDirectory()) return "folder";
    if (!found.isFile()) return "not-a-file";
    if (!(await can(path))) return "read-only";
  } catch (error) {
    if (!isMissing(error)) throw error;
  }
  return (await can(dirname(path))) ? undefined : "folder-read-only";
}

export { writeAtomic };

async function can(path: string): Promise<boolean> {
  try {
    await access(path, constants.W_OK);
    return true;
  } catch {
    return false;
  }
}

function isMissing(error: unknown): boolean {
  return codeOf(error) === "ENOENT";
}

function codeOf(error: unknown): unknown {
  return error instanceof Error && "code" in error ? error.code : undefined;
}

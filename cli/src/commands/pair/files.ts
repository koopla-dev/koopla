// Checking and writing the files pair changes (ADR-0016 §5, §6, §7).
import { constants } from "node:fs";
import {
  access,
  chmod,
  readFile,
  realpath,
  rename,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import type { Unwritable } from "./errors.js";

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
  const path = await target(join(root, file));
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
  const to = await target(path);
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
async function target(path: string): Promise<string> {
  try {
    return await realpath(path);
  } catch (error) {
    if (isMissing(error)) return path;
    throw error;
  }
}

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

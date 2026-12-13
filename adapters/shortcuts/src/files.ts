/**
 * The files the bridge reads and writes, behind one port so tests use a
 * folder in memory (ADR-0039 §7).
 *
 * @module
 */
import { randomUUID } from "node:crypto";
import { chmod, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

/** The files of one folder, by their path relative to it. */
export interface Files {
  /** The file's text, or undefined when there is no such file. */
  read(path: string): Promise<string | undefined>;
  write(path: string, text: string): Promise<void>;
}

/** The files of a folder on disk. */
export function filesIn(dir: string): Files {
  return {
    read: (path) => readText(join(dir, path)),
    write: async (path, text) => {
      await mkdir(dirname(join(dir, path)), { recursive: true });
      await writeFile(join(dir, path), text);
    },
  };
}

/**
 * The files of a folder only its owner may read (ADR-0039 §5.4): the folder
 * is `0700`, and each file is written to a temporary name with mode `0600`
 * and renamed into place, so a reader never sees half a file.
 */
export function privateFilesIn(dir: string): Files {
  return {
    read: (path) => readText(join(dir, path)),
    write: async (path, text) => {
      const target = join(dir, path);
      await mkdir(dirname(target), { recursive: true, mode: 0o700 });
      const temporary = `${target}.${randomUUID()}.tmp`;
      await writeFile(temporary, text, { mode: 0o600 });
      await chmod(temporary, 0o600);
      await rename(temporary, target);
    },
  };
}

async function readText(path: string): Promise<string | undefined> {
  try {
    return await readFile(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return undefined;
    }
    throw error;
  }
}

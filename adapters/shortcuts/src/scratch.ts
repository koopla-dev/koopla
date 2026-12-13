/**
 * The folder a call's input and output travel in (ADR-0039 §6): fresh for
 * each call, mode `0700`, and removed whatever happens.
 *
 * @module
 */
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

export interface ScratchDir {
  readonly inputPath: string;
  readonly outputPath: string;
  writeInput(text: string): Promise<void>;
  /** What the shortcut wrote, or undefined when it wrote nothing. */
  readOutput(): Promise<string | undefined>;
  /** Removes the folder and what is in it. Never throws. */
  remove(): Promise<void>;
}

export interface Scratch {
  open(): Promise<ScratchDir>;
}

/** Folders under the system's temporary folder. */
export const tempScratch: Scratch = {
  async open() {
    const dir = await mkdtemp(join(tmpdir(), "koopla-shortcuts-"));
    const inputPath = join(dir, "input.json");
    const outputPath = join(dir, "output");
    return {
      inputPath,
      outputPath,
      writeInput: (text) => writeFile(inputPath, text, { mode: 0o600 }),
      readOutput: async () => {
        try {
          return await readFile(outputPath, "utf8");
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code === "ENOENT") {
            return undefined;
          }
          throw error;
        }
      },
      remove: () =>
        rm(dir, { recursive: true, force: true }).catch(() => undefined),
    };
  },
};

// .env.local: reading it, the same way for every command that does
// (ADR-0017 §1). pair plans its own writes in commands/pair/env-file.ts.
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { parseEnv } from "node:util";

export const ENV_FILE = ".env.local";

/** The file's text and values; both empty when it doesn't exist. */
export interface EnvFile {
  readonly text: string | undefined;
  readonly values: Readonly<Record<string, string>>;
}

export function parseEnvFile(text: string | undefined): EnvFile {
  if (text === undefined) return { text, values: {} };
  const values: Record<string, string> = {};
  for (const [key, value] of Object.entries(parseEnv(text)))
    if (value !== undefined) values[key] = value;
  return { text, values };
}

/** The file in root, parsed; empty when it doesn't exist or is a folder. */
export async function readEnvFile(root: string): Promise<EnvFile> {
  try {
    return parseEnvFile(await readFile(join(root, ENV_FILE), "utf8"));
  } catch (error) {
    const code = (error as { code?: unknown }).code;
    if (code === "ENOENT" || code === "EISDIR" || code === "ENOTDIR")
      return parseEnvFile(undefined);
    throw error;
  }
}

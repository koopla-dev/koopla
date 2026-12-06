/**
 * #manifest-file under the "node" condition: reads ./koopla.json
 * (ADR-0011 §3).
 *
 * @module
 */
import { access, readFile } from "node:fs/promises";
import { join } from "node:path";
import { ConfigError } from "./errors.js";

/**
 * Reads and parses koopla.json from the working directory.
 *
 * @throws {ConfigError} if it is missing, unreadable or not JSON.
 */
export async function readManifestFile(): Promise<unknown> {
  const dir = process.cwd();
  const path = join(dir, "koopla.json");
  let text: string;
  try {
    text = await readFile(path, "utf8");
  } catch (error) {
    const yaml = await exists(join(dir, "koopla.yaml"));
    throw new ConfigError(
      "manifest",
      yaml
        ? `There is a koopla.yaml in ${dir} but no koopla.json. The SDK reads JSON only: convert it, or pass manifest.`
        : `Can't read ${path}: ${String(error)}. Run koopla init to write it, or pass manifest.`,
    );
  }
  try {
    return JSON.parse(text) as unknown;
  } catch (error) {
    throw new ConfigError("manifest", `${path} isn't JSON: ${String(error)}`);
  }
}

async function exists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

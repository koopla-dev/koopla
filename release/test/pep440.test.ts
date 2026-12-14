/**
 * release/pep440.sh: the product's SemVer version as the Python distributions
 * spell it, which dist.sh, smoke.sh and publish.sh all source (ADR-0029 §2).
 */
import { execFile } from "node:child_process";
import { resolve } from "node:path";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";

const run = promisify(execFile);
const script = resolve(import.meta.dirname, "../pep440.sh");

async function pep440(version: string): Promise<string> {
  const { stdout } = await run("sh", [
    "-c",
    '. "$0"; pep440 "$1"',
    script,
    version,
  ]);
  return stdout.trim();
}

describe("pep440", () => {
  it.each([
    ["0.2.0", "0.2.0"],
    ["10.20.30", "10.20.30"],
    ["0.2.0-rc.1", "0.2.0rc1"],
    ["0.2.0-beta.2", "0.2.0b2"],
    ["0.2.0-alpha.3", "0.2.0a3"],
    ["0.0.0-dryrun.57", "0.0.0.dev57"],
    ["0.3.0-preview-12", "0.3.0.dev12"],
    ["0.0.0-dev", "0.0.0.dev0"],
    ["0.1.0-rc", "0.1.0.dev0"],
  ])("spells %s as %s", async (version, expected) => {
    expect(await pep440(version)).toBe(expected);
  });

  it.each(["v0.2.0", "0.2", "0.2.0-", "0.2.0+build.1", ""])(
    "prints nothing for %j, which isn't SemVer",
    async (version) => {
      expect(await pep440(version)).toBe("");
    },
  );
});

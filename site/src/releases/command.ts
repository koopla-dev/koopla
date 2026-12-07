// release-notes <version> [--json] (ADR-0028 §5): what the release workflow
// calls. It reads one release file and prints its GitHub Release body.
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { parseRelease, ReleaseFormatError } from "./format.ts";
import { releaseNotes } from "./notes.ts";

export interface CommandResult {
  readonly code: number;
  readonly stdout: string;
  readonly stderr: string;
}

/** dir holds the release files; shown is how errors name it. */
export async function releaseNotesCommand(
  args: readonly string[],
  dir: string,
  shown = "site/src/content/releases",
): Promise<CommandResult> {
  const json = args.includes("--json");
  const [version, ...rest] = args.filter((a) => a !== "--json");
  if (version === undefined || rest.length > 0)
    return {
      code: 2,
      stdout: "",
      stderr: "usage: release-notes <version> [--json]\n",
    };
  const file = `${shown}/${version}.md`;
  let source: string;
  try {
    source = await readFile(join(dir, `${version}.md`), "utf8");
  } catch {
    return { code: 1, stdout: "", stderr: `${file}: file: missing\n` };
  }
  try {
    const release = parseRelease(file, source);
    const body = await releaseNotes(release);
    return {
      code: 0,
      stdout: json
        ? `${JSON.stringify({ version: release.version, title: release.title, body })}\n`
        : body,
      stderr: "",
    };
  } catch (error) {
    if (error instanceof ReleaseFormatError)
      return { code: 1, stdout: "", stderr: `${error.message}\n` };
    throw error;
  }
}

// Prints one release's GitHub Release body (ADR-0028 §5). Plain Node: no
// Astro build and no network, so the release dry run can call it.
//
//   pnpm --filter @koopla/site release-notes <version> [--json]
import { join } from "node:path";
import { argv, exit, stderr, stdout } from "node:process";
import { releaseNotesCommand } from "../src/releases/command.ts";

const result = await releaseNotesCommand(
  argv.slice(2),
  join(import.meta.dirname, "..", "src", "content", "releases"),
);
stdout.write(result.stdout);
stderr.write(result.stderr);
exit(result.code);

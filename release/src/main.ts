/**
 * make draft-notes VERSION=0.1.0: drafts `site/src/content/releases/<base>.md`
 * from the PRs merged since the last stable tag (ADR-0029 §11).
 *
 *   node release/src/main.ts <version> [--ref <git ref>] [--title <text>] [--summary <text>]
 *
 * The release workflow's dry run passes --title and --summary, so its draft
 * renders. A person leaves them out and writes both in the release PR.
 *
 * @module
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { parseArgs } from "node:util";
import { draft } from "./draft.ts";
import { HistoryError, mergedSinceLastTag } from "./history.ts";

const semver = /^(\d+\.\d+\.\d+)(-[0-9A-Za-z.-]+)?$/u;

async function main(): Promise<number> {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      ref: { type: "string", default: "HEAD" },
      title: { type: "string" },
      summary: { type: "string" },
    },
  });
  const match = semver.exec((positionals[0] ?? "").replace(/^v/u, ""));
  if (positionals.length !== 1 || match?.[1] === undefined) {
    process.stderr.write(
      "usage: draft-notes <version> [--ref <git ref>] [--title <text>] [--summary <text>]\n" +
        "  <version> is SemVer, such as 0.1.0. A prerelease such as 0.1.0-rc.1 drafts 0.1.0.md.\n",
    );
    return 2;
  }
  const version = match[1];
  const root = resolve(import.meta.dirname, "../..");

  const { since, prs } = await mergedSinceLastTag(root, values.ref);
  const result = draft({
    version,
    date: new Date().toISOString().slice(0, 10),
    prs,
    ...(values.title === undefined ? {} : { title: values.title }),
    ...(values.summary === undefined ? {} : { summary: values.summary }),
  });

  const file = join(root, "site/src/content/releases", `${version}.md`);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, result.text);

  const lines = [
    `Wrote ${relative(process.cwd(), file)}`,
    `  ${String(prs.length)} PRs since ${since ?? "the first commit"}: ${String(result.changes.length)} changes, ${String(result.none.length)} with none, ${String(result.skipped.length)} left out`,
    ...result.skipped.map(
      ({ pr, reason }) =>
        `  left out #${String(pr.number)} ${pr.title}: ${reason}`,
    ),
  ];
  if (values.title === undefined) {
    lines.push(
      "Next: write the title and the summary, then open the release PR (ADR-0029 §11).",
    );
  }
  process.stdout.write(`${lines.join("\n")}\n`);
  return 0;
}

try {
  process.exitCode = await main();
} catch (error) {
  if (!(error instanceof HistoryError)) throw error;
  process.stderr.write(`draft-notes: ${error.message}\n`);
  process.exitCode = 1;
}

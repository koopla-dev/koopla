// The Markdown twin of every page, for coding agents (ADR-0028 §9): the same
// sources as the HTML, with generated parts as Markdown tables and every link
// absolute.
import type { ReferenceCommand, ReferenceFlag } from "@koopla/cli/reference";
import { renderTwin } from "./markdown/pipeline.ts";
import { cli, httpStatus, senders, type ErrorSlug } from "./reference.ts";
import { releaseNotes } from "./releases/notes.ts";
import type { Release } from "./releases/format.ts";
import { longDate } from "./releases/format.ts";
import type { DocsPage, ErrorPage, CliProse } from "./sources/schema.ts";
import type { SpecVersion } from "./spec.ts";

export const ORIGIN = "https://koopla.dev";

/** A table cell: pipes escaped, one line. */
const cell = (text: string): string =>
  text.replaceAll("|", "\\|").replaceAll("\n", " ");

function table(headers: readonly string[], rows: readonly string[][]): string {
  return [
    `| ${headers.join(" | ")} |`,
    `| ${headers.map(() => "---").join(" | ")} |`,
    ...rows.map((row) => `| ${row.map(cell).join(" | ")} |`),
  ].join("\n");
}

const flagTable = (flags: readonly ReferenceFlag[]): string =>
  table(
    ["Flag", "Description"],
    flags.map((f) => [`\`${f.label}\``, f.help]),
  );

const page = (title: string, lead: string, body: string): string =>
  `# ${title}\n\n> ${lead}\n\n${body.trim()}\n`;

export async function docsTwin(doc: DocsPage): Promise<string> {
  return page(
    doc.front.title,
    doc.front.description,
    await renderTwin(doc.body, { kind: "docs", path: doc.path }),
  );
}

export async function commandTwin(
  command: ReferenceCommand,
  prose: CliProse,
): Promise<string> {
  const parts = [
    "## Usage",
    `\`\`\`text\n${command.usage}\n\`\`\``,
    ...(command.formats.length > 1
      ? [`Output: ${command.formats.map((f) => `\`${f}\``).join(", ")}`]
      : []),
    ...(command.args.length > 0
      ? [
          "## Arguments",
          table(
            ["Argument", "Required", "Description"],
            command.args.map((a) => [
              `\`${a.name}\``,
              a.required ? "yes" : "no",
              a.help,
            ]),
          ),
        ]
      : []),
    ...(command.flags.length > 0 ? ["## Flags", flagTable(command.flags)] : []),
    "## Global flags",
    flagTable(cli.globalFlags),
    await renderTwin(prose.body, { kind: "docs", path: prose.path }),
  ];
  return page(`koopla ${command.name}`, command.summary, parts.join("\n\n"));
}

export function cliIndexTwin(): string {
  const groups = cli.groups.flatMap((group) => {
    const commands = cli.commands.filter((c) => c.group === group.group);
    return commands.length === 0
      ? []
      : [
          `## ${group.title}`,
          commands
            .map(
              (c) =>
                `- [koopla ${c.name}](${ORIGIN}/docs/cli/${c.slug}.md): ${c.summary}`,
            )
            .join("\n"),
        ];
  });
  return page(
    "CLI reference",
    "Every `koopla` command. Run `koopla <command> --help` for the same in your terminal.",
    [...groups, "## Global flags", flagTable(cli.globalFlags)].join("\n\n"),
  );
}

export async function errorTwin(
  codes: ErrorSlug,
  body: ErrorPage,
): Promise<string> {
  const rows = [
    ...codes.cli.map((c) => [
      `\`${c.code}\``,
      c.kind === "error" ? "Error" : "Warning",
      "CLI",
      c.exit === undefined ? "None" : `exit ${String(c.exit)}`,
    ]),
    ...codes.problems.map((p) => [
      `\`${p.code}\``,
      "Error",
      senders(p),
      httpStatus(p),
    ]),
  ];
  const lead = codes.cli[0]?.summary ?? codes.problems[0]?.summary ?? "";
  return page(
    body.front.title,
    lead,
    [
      table(["Code", "Kind", "Sent by", "Exit / HTTP"], rows),
      await renderTwin(body.body, { kind: "docs", path: body.path }),
    ].join("\n\n"),
  );
}

export function errorsIndexTwin(slugs: readonly ErrorSlug[]): string {
  const rows = slugs.flatMap((s) => [
    ...s.cli.map((c) => [
      `[\`${c.code}\`](${ORIGIN}/docs/errors/${s.slug}.md)`,
      c.kind === "error" ? "Error" : "Warning",
      c.summary,
    ]),
    ...s.problems.map((p) => [
      `[\`${p.code}\`](${ORIGIN}/docs/errors/${s.slug}.md)`,
      "Error",
      p.summary,
    ]),
  ]);
  return page(
    "Error and warning codes",
    "Every code the CLI prints and the hub and SDK send. Each one links here.",
    table(["Code", "Kind", "Summary"], rows),
  );
}

export function specTwin(spec: SpecVersion): Promise<string> {
  return renderTwin(spec.source.readme, {
    kind: "spec",
    path: spec.source.readmePath,
    specVersion: spec.version,
    gitRef: spec.gitRef,
  });
}

export async function changelogTwin(
  releases: readonly Release[],
): Promise<string> {
  const parts = await Promise.all(
    releases.map(
      async (r) =>
        `## v${r.version}: ${r.title}\n\n${longDate(r.date)}\n\n${(await releaseNotes(r)).replaceAll(/^## /gmu, "### ")}`,
    ),
  );
  return page(
    "Changelog",
    "New in the hub, CLI, SDKs and spec.",
    parts.length === 0 ? "No releases yet." : parts.join("\n\n"),
  );
}

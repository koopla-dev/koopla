// /llms.txt and /llms-full.txt (ADR-0028 §9, llmstxt.org): the docs in nav
// order, the spec, and the changelog, for coding agents.
import { docsById } from "./docs.ts";
import { navPages } from "./nav.ts";
import { currentSpec, specVersions } from "./spec.ts";
import { docsTwin, ORIGIN, specTwin } from "./twins.ts";

const PITCH =
  "Koopla is a hub that lets apps use each other's actions and events, with no AI at runtime. Each app publishes a manifest of its actions and events with JSON Schemas; the hub routes calls and events between apps by explicit rules kept in git, and checks contracts so a changed app can't silently break the others.";

const twinUrl = (id: string): string =>
  id === "index" ? `${ORIGIN}/docs.md` : `${ORIGIN}/docs/${id}.md`;

function navDocs() {
  const pages = docsById();
  return navPages().flatMap((id) => {
    const page = pages.get(id);
    return page === undefined ? [] : [page];
  });
}

export function llmsTxt(): string {
  const spec = currentSpec(specVersions());
  const docs = navDocs().map(
    (p) => `- [${p.front.title}](${twinUrl(p.id)}): ${p.front.description}`,
  );
  const schemas = spec.source.schemas.map(
    (s) =>
      `- [${s.file}](${ORIGIN}/spec/${spec.version}/${s.file}): the JSON Schema, at its $id`,
  );
  return [
    "# Koopla",
    "",
    `> ${PITCH}`,
    "",
    "## Docs",
    "",
    ...docs,
    "",
    "## Spec",
    "",
    `- [${spec.header.title} ${spec.version}](${ORIGIN}/spec/${spec.version}.md): the specification: manifests, actions, events, versioning, transport, the hub's API and rules`,
    ...schemas,
    "",
    "## Changelog",
    "",
    `- [Changelog](${ORIGIN}/changelog.md): every release, breaking changes first`,
    "",
    "## Optional",
    "",
    `- [CLI reference](${ORIGIN}/docs/cli.md): every koopla command, its arguments and flags`,
    `- [Error and warning codes](${ORIGIN}/docs/errors.md): every code the CLI prints and the hub and SDK send`,
    "",
  ].join("\n");
}

export async function llmsFullTxt(): Promise<string> {
  const spec = currentSpec(specVersions());
  const parts = await Promise.all([
    ...navDocs().map(
      async (p) =>
        `<!-- ${p.id === "index" ? `${ORIGIN}/docs/` : `${ORIGIN}/docs/${p.id}/`} -->\n\n${await docsTwin(p)}`,
    ),
    specTwin(spec).then(
      (text) => `<!-- ${ORIGIN}/spec/${spec.version}/ -->\n\n${text}`,
    ),
  ]);
  return `${parts.join("\n\n---\n\n")}\n`;
}

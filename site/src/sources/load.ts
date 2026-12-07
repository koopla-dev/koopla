// The site's own content, read at build time through Vite (ADR-0028 §1). The
// spec comes from @koopla/spec instead (spec.ts).
import {
  parseCliProse,
  parseDocsPage,
  parseErrorPage,
  type CliProse,
  type DocsPage,
  type ErrorPage,
} from "./schema.ts";

type Raw = Record<string, string>;
const raw = (files: Raw): [string, string][] =>
  Object.entries(files).map(([path, text]) => [
    `site/src/${path.replace(/^\.\.\//u, "")}`,
    text,
  ]);

const docsFiles: Raw = import.meta.glob("../content/docs/*.md", {
  query: "?raw",
  import: "default",
  eager: true,
});
const cliFiles: Raw = import.meta.glob("../content/docs/cli/*.md", {
  query: "?raw",
  import: "default",
  eager: true,
});
const errorFiles: Raw = import.meta.glob("../content/errors/*.md", {
  query: "?raw",
  import: "default",
  eager: true,
});
const releaseFiles: Raw = import.meta.glob("../content/releases/*.md", {
  query: "?raw",
  import: "default",
  eager: true,
});
const nextFiles: Raw = import.meta.glob("../data/next.yaml", {
  query: "?raw",
  import: "default",
  eager: true,
});

export const docsPages = (): DocsPage[] =>
  raw(docsFiles).map(([path, text]) => parseDocsPage(path, text));

export const cliProse = (): CliProse[] =>
  raw(cliFiles).map(([path, text]) => parseCliProse(path, text));

export const errorPages = (): ErrorPage[] =>
  raw(errorFiles).map(([path, text]) => parseErrorPage(path, text));

/** [path from the repo root, text] of every release file. */
export const releaseSources = (): [string, string][] => raw(releaseFiles);

/** next.yaml's text, when the file exists. */
export const nextSource = (): string | undefined => Object.values(nextFiles)[0];

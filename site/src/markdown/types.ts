// What the Markdown pipeline takes and returns (ADR-0028 §3, §4, §9). Pages,
// the Markdown twins, llms-full.txt and release-notes all go through it, so
// the HTML and the Markdown of a page come from one source and one module.

/** Which plugins run: the spec's apply only to the spec (ADR-0028 §4). */
export type SourceKind = "docs" | "spec" | "release";

export interface RenderOptions {
  readonly kind: SourceKind;
  /**
   * The source file's path from the repo root, such as
   * "site/src/content/docs/quickstart.md" or "spec/README.md". Build errors
   * name it, and relative links resolve against it.
   */
  readonly path: string;
  /** The spec version a spec source belongs to, such as "0.1". */
  readonly specVersion?: string;
  /**
   * Where a repo path that isn't a page links on GitHub: "main" for the
   * draft and the docs, or a release tag for a frozen spec version.
   */
  readonly gitRef?: string;
}

/** A heading, for "On this page" and the spec's Contents. */
export interface Heading {
  readonly depth: 2 | 3;
  /** Its id: GitHub's slug, or a step's slug without its number. */
  readonly id: string;
  /** Its text, without a step or section number. */
  readonly text: string;
  /** The spec's section number ("1", "A"), when the heading has one. */
  readonly number?: string;
}

export interface Rendered {
  readonly html: string;
  readonly headings: readonly Heading[];
}

/** The spec README's header line (ADR-0028 §4), parsed strictly. */
export interface SpecHeader {
  /** The README's h1, such as "Koopla Manifest". */
  readonly title: string;
  /** "Draft", or another status such as "Final". */
  readonly status: string;
  /** "0.1" */
  readonly version: string;
  /** "Apache-2.0" */
  readonly licence: string;
  /** ISO date, "2026-12-07". */
  readonly date: string;
  /** The first paragraph after the header line, as HTML. */
  readonly leadHtml: string;
  /** The RFC 2119 paragraph, as HTML, with the keywords in <code>. */
  readonly keywordsHtml: string;
}

/** A Markdown source failed a rule: the build stops and names the file. */
export class MarkdownError extends Error {
  override readonly name = "MarkdownError";
  /** The source's path from the repo root. */
  readonly path: string;
  /** The 1-based line the problem starts on, when it has one. */
  readonly line: number | undefined;
  /** What is wrong, for people. */
  readonly problem: string;
  constructor(path: string, line: number | undefined, problem: string) {
    super(`${path}${line === undefined ? "" : `:${String(line)}`}: ${problem}`);
    this.path = path;
    this.line = line;
    this.problem = problem;
  }
}

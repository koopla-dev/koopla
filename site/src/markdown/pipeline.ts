// The Markdown pipeline (ADR-0028 §1, §3, §9): a source's body in, a page's
// HTML or its Markdown twin out, from one checked tree. Pages insert the HTML
// with set:html; twins, llms-full.txt and release-notes use renderTwin.
import type { Element, Root as HastRoot } from "hast";
import { toHtml } from "hast-util-to-html";
import type { Root } from "mdast";
import remarkGfm from "remark-gfm";
import remarkParse from "remark-parse";
import remarkRehype from "remark-rehype";
import remarkStringify from "remark-stringify";
import { unified } from "unified";
import { visit } from "unist-util-visit";
import { verifyCodeChecks } from "./checks.ts";
import { renderCodeBlocks, type CodeOverride } from "./code-blocks.ts";
import { renderDirectives, markDirectives } from "./directives-html.ts";
import { directivesToMarkdown } from "./directives-md.ts";
import { headingIds } from "./headings.ts";
import { rewriteLinks } from "./links.ts";
import { parseFenceMeta } from "./meta.ts";
import { parseMarkdown } from "./parse.ts";
import { renderTables, type SpecialTable } from "./tables.ts";
import { MarkdownError, type Rendered, type RenderOptions } from "./types.ts";

/** What the spec adds to the HTML step (spec.ts). */
export interface HtmlExtras {
  /** h2s carry section numbers ("1.", "A."). */
  readonly numbered?: boolean;
  readonly code?: CodeOverride;
  readonly table?: SpecialTable;
  /** Runs last, on the finished tree. */
  readonly finish?: (tree: HastRoot) => void;
}

/** A checked tree to HTML: links, directives, ids, code blocks and tables. */
export async function htmlFromTree(
  tree: Root,
  options: RenderOptions,
  extras: HtmlExtras = {},
): Promise<Rendered> {
  rewriteLinks(tree, options, "html");
  if (options.kind !== "spec") markDirectives(tree, options.path);
  const hast = await unified().use(remarkRehype).run(tree);
  const headings = headingIds(hast, extras.numbered ?? false);
  await renderCodeBlocks(hast, options.path, extras.code);
  renderDirectives(hast);
  renderTables(hast, extras.table);
  extras.finish?.(hast);
  return { html: toHtml(hast), headings };
}

/**
 * A source's body as a page's HTML, with its h2s and h3s for "On this page".
 * Docs and release sources also check their `file=` and `check=` blocks.
 *
 * @throws {MarkdownError} on any rule a source breaks.
 */
export async function renderHtml(
  source: string,
  options: RenderOptions,
): Promise<Rendered> {
  const tree = parseMarkdown(source, options);
  if (options.kind !== "spec") await verifyCodeChecks(source, options.path);
  return htmlFromTree(tree, options);
}

/** Drops <!-- … --> comments, such as the spec's fixture markers. */
function dropComments(tree: Root): void {
  visit(tree, "html", (_node, index, parent) => {
    if (parent === undefined || index === undefined) return undefined;
    parent.children.splice(index, 1);
    return index;
  });
}

/** A fence keeps only its title: file= and check= are for our tests. */
function keepTitles(tree: Root): void {
  visit(tree, "code", (node) => {
    const { title } = parseFenceMeta(node.meta);
    node.meta = title === undefined ? null : `title="${title}"`;
  });
}

/**
 * A source's Markdown twin (ADR-0028 §9): directives as plain Markdown, tabs
 * as consecutive titled blocks, links absolute and comments removed.
 *
 * @throws {MarkdownError} on any rule a source breaks.
 */
export function renderTwin(
  source: string,
  options: RenderOptions,
): Promise<string> {
  const tree = parseMarkdown(source, options);
  dropComments(tree);
  if (options.kind !== "spec") directivesToMarkdown(tree, options.path);
  rewriteLinks(tree, options, "twin");
  keepTitles(tree);
  const markdown = unified()
    .use(remarkGfm)
    .use(remarkStringify, {
      bullet: "-",
      emphasis: "_",
      fence: "`",
      fences: true,
      listItemIndent: "one",
      rule: "-",
    })
    .stringify(tree);
  return Promise.resolve(markdown);
}

const inlineClasses: Readonly<Record<string, string>> = {
  code: "font-mono text-text-primary",
  a: "text-accent-default underline hover:text-accent-hover",
};

/**
 * One line of inline Markdown as HTML, such as a changelog entry: code,
 * emphasis and links, with no block around it.
 *
 * @throws {MarkdownError} when the text holds more than one paragraph or raw HTML.
 */
export function renderInline(
  markdown: string,
  path = "inline Markdown",
): string {
  const tree = unified().use(remarkParse).use(remarkGfm).parse(markdown);
  const [paragraph, ...rest] = tree.children;
  if (paragraph === undefined) return "";
  if (paragraph.type !== "paragraph" || rest.length > 0) {
    throw new MarkdownError(
      path,
      undefined,
      "inline Markdown is one line of text",
    );
  }
  visit(tree, "html", (node) => {
    throw new MarkdownError(
      path,
      node.position?.start.line,
      "raw HTML isn't drawn",
    );
  });
  const hast = unified().use(remarkRehype).runSync(tree);
  const [p] = hast.children as Element[];
  visit(hast, "element", (node) => {
    const className = inlineClasses[node.tagName];
    if (className !== undefined)
      node.properties["className"] = className.split(" ");
  });
  return toHtml(p?.children ?? []);
}

// The spec page from the spec's README (ADR-0028 §4, spec §4). The README's
// head becomes the page's head; its body goes through the shared pipeline
// with the spec's own plugins: section numbers, RFC 2119 badges, keyword
// lists, the compatibility table and the overview diagram. None of them
// changes what the spec says.
import type { Element, ElementContent, Root as HastRoot } from "hast";
import { toHtml } from "hast-util-to-html";
import { h } from "hastscript";
import { toString } from "hast-util-to-string";
import type { Heading, Paragraph, Root, RootContent } from "mdast";
import remarkRehype from "remark-rehype";
import { unified } from "unified";
import { visit } from "unist-util-visit";
import { CompatKindError, compatTable } from "./compat.ts";
import { sectionNumber } from "./headings.ts";
import { rewriteLinks } from "./links.ts";
import { flowchartElement, MermaidError, parseFlowchart } from "./mermaid.ts";
import { parseMarkdown, parseTree } from "./parse.ts";
import { htmlFromTree } from "./pipeline.ts";
import {
  MarkdownError,
  type Rendered,
  type RenderOptions,
  type SpecHeader,
} from "./types.ts";

const months = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];

const headerLine = new RegExp(
  `^\\*\\*Specification\\*\\* · ([A-Z][a-z]+) · version (\\d+\\.\\d+) · ([A-Za-z0-9.-]+) · Last updated (\\d{1,2}) (${months.join("|")}) (\\d{4})$`,
  "u",
);

const keywords = new Set(["MUST", "MUST NOT", "SHOULD", "SHOULD NOT", "MAY"]);

const toPlain = (node: Heading): string =>
  node.children.map((c) => ("value" in c ? c.value : "")).join("");

/** The README's head: the nodes the page draws itself, and what they say. */
interface Head {
  readonly title: string;
  readonly status: string;
  readonly version: string;
  readonly licence: string;
  readonly date: string;
  readonly lead: Paragraph;
  readonly keywords: Paragraph;
  /** Every node the body drops: the head and `## Contents`. */
  readonly dropped: ReadonlySet<RootContent>;
}

function readHead(tree: Root, source: string, path: string): Head {
  const fail = (line: number | undefined, problem: string): never => {
    throw new MarkdownError(path, line, problem);
  };
  const [h1, line, lead] = tree.children;
  if (h1?.type !== "heading" || h1.depth !== 1) {
    return fail(1, "the spec starts with its # title");
  }
  if (line?.type !== "paragraph") {
    return fail(
      h1.position?.end.line,
      "the spec's title is followed by its header line",
    );
  }
  const text = source.slice(
    line.position?.start.offset,
    line.position?.end.offset,
  );
  const match = headerLine.exec(text);
  if (match === null) {
    return fail(
      line.position?.start.line,
      `the header line doesn't read "**Specification** · Draft · version 0.1 · Apache-2.0 · Last updated 7 December 2026": ${text}`,
    );
  }
  const [
    ,
    status = "",
    version = "",
    licence = "",
    day = "",
    month = "",
    year = "",
  ] = match;
  if (lead?.type !== "paragraph") {
    return fail(
      line.position?.end.line,
      "the header line is followed by the lead paragraph",
    );
  }
  const firstH2 = tree.children.findIndex(
    (n) => n.type === "heading" && n.depth === 2,
  );
  const intro = tree.children.slice(3, firstH2 === -1 ? undefined : firstH2);
  const rfc = intro.find(
    (n): n is Paragraph =>
      n.type === "paragraph" &&
      n.children.some((c) => c.type === "link" && /rfc ?2119/iu.test(c.url)),
  );
  if (rfc === undefined) {
    return fail(
      undefined,
      "the spec has no paragraph that links RFC 2119 for its key words",
    );
  }
  const dropped = new Set<RootContent>([h1, line, lead, rfc]);
  // `## Contents` and everything up to the next h2: the page draws its own.
  const contents = tree.children.findIndex(
    (n) => n.type === "heading" && n.depth === 2 && toPlain(n) === "Contents",
  );
  if (contents !== -1) {
    for (const node of tree.children.slice(contents)) {
      if (
        node !== tree.children[contents] &&
        node.type === "heading" &&
        node.depth <= 2
      )
        break;
      dropped.add(node);
    }
  }
  const monthNumber = String(months.indexOf(month) + 1).padStart(2, "0");
  return {
    title: toPlain(h1),
    status,
    version,
    licence,
    date: `${year}-${monthNumber}-${day.padStart(2, "0")}`,
    lead,
    keywords: rfc,
    dropped,
  };
}

/** One paragraph's content as HTML, links rewritten as in the body. */
function paragraphHtml(
  paragraph: Paragraph,
  options: RenderOptions,
  keywordsAsCode: boolean,
): string {
  const tree: Root = { type: "root", children: [structuredClone(paragraph)] };
  rewriteLinks(tree, options, "html");
  const hast = unified().use(remarkRehype).runSync(tree);
  if (keywordsAsCode) {
    visit(hast, "element", (node) => {
      if (node.tagName === "strong" && keywords.has(toString(node))) {
        node.tagName = "code";
        node.properties = { className: ["font-mono", "text-text-primary"] };
      }
    });
  }
  const [p] = hast.children as Element[];
  return toHtml(p?.children ?? []);
}

/**
 * Reads the README's head strictly (ADR-0028 §4): the title, the header line
 * `**Specification** · Draft · version 0.1 · Apache-2.0 · Last updated
 * 7 December 2026`, the lead paragraph and the RFC 2119 paragraph. leadHtml
 * and keywordsHtml are the paragraphs' content, without the <p>.
 *
 * @throws {MarkdownError} when any part is missing or reads otherwise.
 */
export function parseSpecHeader(
  readme: string,
  path: string,
  gitRef?: string,
): SpecHeader {
  const head = readHead(parseTree(readme, "spec"), readme, path);
  const options: RenderOptions = {
    kind: "spec",
    path,
    specVersion: head.version,
    ...(gitRef === undefined ? {} : { gitRef }),
  };
  return {
    title: head.title,
    status: head.status,
    version: head.version,
    licence: head.licence,
    date: head.date,
    leadHtml: paragraphHtml(head.lead, options, false),
    keywordsHtml: paragraphHtml(head.keywords, options, true),
  };
}

const isElement = (node: ElementContent): node is Element =>
  node.type === "element";
const isKeyword = (node: ElementContent | undefined): node is Element =>
  node?.type === "element" &&
  node.tagName === "strong" &&
  keywords.has(toString(node));

/** "1. Overview": the number becomes its own span (spec §4.3). */
function sectionNumbers(tree: HastRoot): void {
  visit(tree, "element", (node) => {
    if (node.tagName !== "h2") return;
    const [first] = node.children;
    if (first?.type !== "text") return;
    const match = sectionNumber.exec(first.value);
    if (match?.[1] === undefined) return;
    first.value = first.value.slice(match[0].length);
    node.children.unshift(
      h(
        "span",
        { class: "mr-12 font-mono text-18 text-text-subtle" },
        match[1],
      ),
    );
  });
}

/** An item's inline content, unwrapping a loose list's paragraph. */
function itemContent(item: Element): ElementContent[] {
  const blocks = item.children.filter(
    (c) => !(c.type === "text" && c.value.trim() === ""),
  );
  const [only] = blocks;
  return blocks.length === 1 && only?.type === "element" && only.tagName === "p"
    ? only.children
    : item.children;
}

/** Lists whose every item starts with a keyword: the board's §3 list. */
function keywordLists(tree: HastRoot): void {
  visit(tree, "element", (node) => {
    if (node.tagName !== "ul" && node.tagName !== "ol") return;
    const items = node.children.filter(isElement);
    if (
      items.length === 0 ||
      !items.every((item) => isKeyword(itemContent(item)[0]))
    )
      return;
    node.properties = {
      className:
        "mt-16 flex flex-col gap-10 text-15 leading-160 text-text-secondary".split(
          " ",
        ),
    };
    for (const item of items) {
      const [badge, ...rest] = itemContent(item) as [
        Element,
        ...ElementContent[],
      ];
      badge.properties = {
        className:
          "h-fit flex-none rounded-5 bg-bg-control px-7 py-2 font-mono text-12 font-regular text-text-primary".split(
            " ",
          ),
      };
      const [lead] = rest;
      if (lead?.type === "text") lead.value = lead.value.trimStart();
      for (const code of rest.filter(isElement)) {
        if (code.tagName === "code")
          code.properties = { className: ["font-mono", "text-text-primary"] };
      }
      item.properties = { className: ["flex", "gap-12"] };
      item.children = [badge, h("span", rest)];
    }
  });
}

/** Every other keyword in the text: the board's inline badge. */
function keywordBadges(tree: HastRoot): void {
  visit(tree, "element", (node) => {
    if (!isKeyword(node) || node.properties["className"] !== undefined) return;
    node.properties = {
      className:
        "rounded-5 bg-bg-control px-6 py-1 font-mono text-13 font-regular text-text-primary".split(
          " ",
        ),
    };
  });
}

function overview(path: string) {
  return (block: { lang: string; code: string; line: number | undefined }) => {
    if (block.lang !== "mermaid") return undefined;
    try {
      return flowchartElement(parseFlowchart(block.code));
    } catch (error) {
      if (error instanceof MermaidError)
        throw new MarkdownError(path, block.line, error.message);
      throw error;
    }
  };
}

function compat(path: string) {
  return (table: Element) => {
    try {
      return compatTable(table);
    } catch (error) {
      if (error instanceof CompatKindError)
        throw new MarkdownError(path, error.line, error.message);
      throw error;
    }
  };
}

/**
 * The spec page: its head parsed, and its body as HTML without the head and
 * `## Contents`. Headings keep GitHub's slugs and list their section numbers.
 *
 * @throws {MarkdownError} on a header line that doesn't parse, a version that
 *   differs from options.specVersion, a link to a missing file, a Kind outside
 *   the compatibility table's two, or a diagram outside the subset.
 */
export async function renderSpec(
  readme: string,
  options: Omit<RenderOptions, "kind">,
): Promise<{ readonly header: SpecHeader; readonly body: Rendered }> {
  const header = parseSpecHeader(readme, options.path, options.gitRef);
  if (
    options.specVersion !== undefined &&
    options.specVersion !== header.version
  ) {
    throw new MarkdownError(
      options.path,
      3,
      `the header line says version ${header.version}, not ${options.specVersion}`,
    );
  }
  const specOptions: RenderOptions = {
    ...options,
    kind: "spec",
    specVersion: header.version,
  };
  const tree = parseMarkdown(readme, specOptions);
  const head = readHead(tree, readme, options.path);
  tree.children = tree.children.filter((node) => !head.dropped.has(node));
  const body = await htmlFromTree(tree, specOptions, {
    numbered: true,
    code: overview(options.path),
    table: compat(options.path),
    finish: (hast) => {
      sectionNumbers(hast);
      keywordLists(hast);
      keywordBadges(hast);
    },
  });
  return { header, body };
}

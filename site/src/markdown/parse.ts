// Markdown in, a checked Markdown tree out. Every source goes through here
// before it is drawn as HTML or written as a twin, so both see one tree and
// fail on the same rules.
import type { Root } from "mdast";
import remarkDirective from "remark-directive";
import remarkGfm from "remark-gfm";
import remarkParse from "remark-parse";
import { unified } from "unified";
import { visit } from "unist-util-visit";
import { codeLanguages, isCodeLanguage } from "./code.ts";
import { checkDirectives } from "./directives.ts";
import { FenceMetaError, parseFenceMeta } from "./meta.ts";
import { MarkdownError, type RenderOptions } from "./types.ts";

const comment = /^<!--[\s\S]*-->$/u;

/**
 * Parses GitHub-flavoured Markdown. Docs and releases add directives; the
 * spec is plain GFM, as GitHub renders it.
 */
export function parseTree(source: string, kind: RenderOptions["kind"]): Root {
  const parser =
    kind === "spec"
      ? unified().use(remarkParse).use(remarkGfm)
      : unified().use(remarkParse).use(remarkGfm).use(remarkDirective);
  return parser.parse(source);
}

/**
 * Parses and checks a source: raw HTML other than comments, code languages
 * and fence meta, a second h1, and every directive rule.
 *
 * @throws {MarkdownError} naming the file, the line and the rule.
 */
export function parseMarkdown(source: string, options: RenderOptions): Root {
  const tree = parseTree(source, options.kind);
  const fail = (line: number | undefined, problem: string): never => {
    throw new MarkdownError(options.path, line, problem);
  };
  visit(tree, (node) => {
    const line = node.position?.start.line;
    if (node.type === "html" && !comment.test(node.value.trim())) {
      fail(line, "raw HTML isn't drawn: write Markdown or a directive");
    }
    if (
      node.type === "heading" &&
      node.depth === 1 &&
      options.kind !== "spec"
    ) {
      fail(line, "the page's h1 is its front matter title: start at ##");
    }
    if (node.type !== "code") return;
    const lang = node.lang ?? "";
    const known =
      isCodeLanguage(lang) || (lang === "mermaid" && options.kind === "spec");
    if (!known) {
      fail(
        line,
        lang === ""
          ? "a code block needs a language, such as text"
          : `unknown code language "${lang}": use one of ${codeLanguages.join(", ")}`,
      );
    }
    try {
      parseFenceMeta(node.meta);
    } catch (error) {
      if (error instanceof FenceMetaError) fail(line, error.message);
      throw error;
    }
  });
  if (options.kind !== "spec") checkDirectives(tree, options.path);
  return tree;
}

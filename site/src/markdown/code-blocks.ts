// Markdown code blocks to the one renderer (ADR-0028 §3). Consecutive blocks
// that each have a title become one tab group; fixture comments between them
// don't count, since they are invisible.
import type { Element, ElementContent, Root } from "hast";
import { toString } from "hast-util-to-string";
import {
  codeBlockElement,
  codeTabsElement,
  UnknownLanguageError,
  type CodeBlockInput,
} from "./code.ts";
import { parseFenceMeta } from "./meta.ts";
import { MarkdownError } from "./types.ts";

interface Block {
  readonly pre: Element;
  readonly input: CodeBlockInput;
  readonly line: number | undefined;
}

/** Draws a language the code renderer doesn't, such as the spec's mermaid. */
export type CodeOverride = (block: {
  readonly lang: string;
  readonly code: string;
  readonly line: number | undefined;
}) => Element | undefined;

/** The block a Markdown fence became: <pre><code class="language-x">. */
function block(node: ElementContent): Block | undefined {
  if (node.type !== "element" || node.tagName !== "pre") return undefined;
  const [code] = node.children;
  if (code?.type !== "element" || code.tagName !== "code") return undefined;
  const classes = code.properties["className"];
  const language = Array.isArray(classes)
    ? classes.map(String).find((c) => c.startsWith("language-"))
    : undefined;
  const meta = parseFenceMeta(code.data?.meta);
  return {
    pre: node,
    line: node.position?.start.line,
    input: {
      code: toString(code).replace(/\n$/u, ""),
      lang: language?.slice("language-".length) ?? "",
      ...(meta.title === undefined ? {} : { title: meta.title }),
    },
  };
}

const blank = (node: ElementContent): boolean =>
  node.type === "text" && node.value.trim() === "";

async function draw(
  group: readonly Block[],
  path: string,
  override: CodeOverride | undefined,
): Promise<Element> {
  const [first] = group;
  try {
    if (group.length > 1)
      return await codeTabsElement(group.map((b) => b.input));
    if (first === undefined) throw new Error("empty code group");
    const custom = override?.({ ...first.input, line: first.line });
    return custom ?? (await codeBlockElement(first.input));
  } catch (error) {
    if (error instanceof UnknownLanguageError) {
      throw new MarkdownError(path, first?.line, error.message);
    }
    throw error;
  }
}

async function renderIn(
  parent: Root | Element,
  path: string,
  override: CodeOverride | undefined,
): Promise<void> {
  const out: ElementContent[] = [];
  const nodes = parent.children as ElementContent[];
  for (let i = 0; i < nodes.length; i++) {
    const node = nodes[i];
    if (node === undefined) continue;
    const first = block(node);
    if (first === undefined) {
      if (node.type === "element") await renderIn(node, path, override);
      out.push(node);
      continue;
    }
    const group = [first];
    // Gather the following titled blocks, skipping the blank text between.
    let j = i + 1;
    while (first.input.title !== undefined) {
      const k = nodes.findIndex((n, at) => at >= j && !blank(n));
      const next = k === -1 ? undefined : nodes[k];
      const titled = next === undefined ? undefined : block(next);
      if (titled?.input.title === undefined) break;
      group.push(titled);
      j = k + 1;
    }
    out.push(await draw(group, path, override));
    i = j - 1;
  }
  parent.children = out;
}

/** Replaces every Markdown code block in a tree with the shared renderer's. */
export async function renderCodeBlocks(
  tree: Root,
  path: string,
  override?: CodeOverride,
): Promise<void> {
  await renderIn(tree, path, override);
}

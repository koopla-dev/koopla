// The directives' Markdown (spec §3.1–3.6), for the twins, llms-full.txt and
// the GitHub Release body (ADR-0028 §9): each becomes plain Markdown that
// reads the same on GitHub and to a coding agent.
import type {
  Blockquote,
  Code,
  List,
  ListItem,
  Paragraph,
  Parent,
  PhrasingContent,
  Root,
  RootContent,
} from "mdast";
import { toString } from "mdast-util-to-string";
import {
  directiveBody,
  directiveLabel,
  eventRow,
  isCallout,
  type ContainerDirective,
  type EventRow,
  type LeafDirective,
} from "./directives.ts";

const calloutName = { note: "Note", tip: "Tip", warning: "Warning" } as const;

/** `> **Label:** text`, or `> **Tip:** text` without a label. */
function callout(node: ContainerDirective): Blockquote {
  const name = isCallout(node.name) ? calloutName[node.name] : node.name;
  const label: PhrasingContent[] = directiveLabel(node)?.children ?? [
    { type: "text", value: name },
  ];
  const strong: PhrasingContent = {
    type: "strong",
    children: [...label, { type: "text", value: ":" }],
  };
  const body = directiveBody(node);
  const [first, ...rest] = body;
  const children: Blockquote["children"] =
    first?.type === "paragraph"
      ? [
          {
            ...first,
            children: [strong, { type: "text", value: " " }, ...first.children],
          },
          ...(rest as Blockquote["children"]),
        ]
      : [
          { type: "paragraph", children: [strong] },
          ...(body as Blockquote["children"]),
        ];
  return { type: "blockquote", children };
}

/** `## 1. Run the hub`: the steps' container goes, each h2 gets its number. */
function steps(node: ContainerDirective): RootContent[] {
  let n = 0;
  return node.children.map((child) => {
    if (child.type !== "heading" || child.depth !== 2) return child;
    n += 1;
    return {
      ...child,
      children: [{ type: "text", value: `${String(n)}. ` }, ...child.children],
    };
  });
}

/** `- [Title](/path/): Description.` */
function cards(node: ContainerDirective): List {
  const [list] = node.children as [List];
  return {
    ...list,
    children: list.children.map((item): ListItem => {
      const [paragraph] = item.children as [Paragraph];
      const [link, text] = paragraph.children;
      return {
        ...item,
        spread: false,
        children: [
          {
            type: "paragraph",
            children: [
              ...(link === undefined ? [] : [link]),
              {
                type: "text",
                value: `: ${text === undefined ? "" : toString(text).trim()}`,
              },
            ],
          },
        ],
      };
    }),
  };
}

/** One row as the CLI would print it. */
function eventLine(row: EventRow, text: string): string {
  if (row.kind !== "call") {
    return `${row.time}  ${row.kind === "breaking" ? "✕" : "❚❚"} ${text}`;
  }
  const result = row.status === "ok" ? `✓ ${row.ms} ms` : "✕ failed";
  return `${row.time}  ${row.on} → ${row.call}  ${result}`;
}

function eventsCode(rows: readonly LeafDirective[], path: string): Code {
  return {
    type: "code",
    lang: "text",
    value: rows
      .map((row) => eventLine(eventRow(row, path), toString(row)))
      .join("\n"),
  };
}

function replace(node: RootContent, path: string): RootContent[] {
  if (node.type === "leafDirective") return [eventsCode([node], path)];
  if (node.type !== "containerDirective") return [node];
  if (isCallout(node.name)) return [callout(node)];
  if (node.name === "steps")
    return steps(node).flatMap((c) => replace(c, path));
  if (node.name === "cards") return [cards(node)];
  return [eventsCode(node.children as LeafDirective[], path)];
}

function walk(parent: Parent, path: string): void {
  const children: RootContent[] = parent.children;
  parent.children = children.flatMap((child) => {
    const replaced = replace(child, path);
    for (const node of replaced) if ("children" in node) walk(node, path);
    return replaced;
  });
}

/**
 * Rewrites every directive as plain Markdown. The tree has passed
 * checkDirectives.
 */
export function directivesToMarkdown(tree: Root, path: string): void {
  walk(tree, path);
}

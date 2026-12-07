// The spec's one diagram (ADR-0028 §4, spec §4.4), drawn at build time from
// the Mermaid subset the spec uses: `flowchart LR` and one chain of nodes,
// each `id["Label<br/>second line"]`, optionally `:::accent`. Anything else
// fails, so the next diagram needs this renderer extended first.
import type { Element } from "hast";
import { h } from "hastscript";

export interface FlowNode {
  readonly label: string;
  readonly detail?: string;
  readonly accent: boolean;
}

/** The diagram is outside the subset this renderer draws. */
export class MermaidError extends Error {
  override readonly name = "MermaidError";
}

const node =
  /^([A-Za-z][\w-]*)\["([^"<]+)(?:<br\/>([^"<]+))?"\](?::::(\w+))?$/u;

/** Reads the subset, or throws MermaidError naming what it can't draw. */
export function parseFlowchart(code: string): FlowNode[] {
  const lines = code
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l !== "");
  const [kind, chain, ...more] = lines;
  if (kind !== "flowchart LR") {
    throw new MermaidError(
      `only "flowchart LR" diagrams are drawn, not "${kind ?? ""}"`,
    );
  }
  if (chain === undefined || more.length > 0) {
    throw new MermaidError(
      "the diagram is one chain of nodes on one line: a --> b --> c",
    );
  }
  const nodes = chain.split(/\s+-->\s+/u).map((part): FlowNode => {
    const match = node.exec(part);
    if (match === null) {
      throw new MermaidError(
        `"${part}" is not a node: write id["Label<br/>second line"]`,
      );
    }
    const [, , label = "", detail, className] = match;
    if (className !== undefined && className !== "accent") {
      throw new MermaidError(
        `class ${className} is not drawn: only :::accent is`,
      );
    }
    return {
      label: label.trim(),
      ...(detail === undefined ? {} : { detail: detail.trim() }),
      accent: className === "accent",
    };
  });
  if (nodes.length < 2) throw new MermaidError("a chain has two or more nodes");
  return nodes;
}

const connector = (): Element =>
  h("li", {
    ariaHidden: "true",
    class:
      "connector mx-6 h-2 w-connector flex-none max-md:connector-vertical max-md:mx-0 max-md:my-6 max-md:h-connector max-md:w-2 max-md:self-center",
  });

/** The board's boxes and dashed connectors, as an ordered list. */
export function flowchartElement(nodes: readonly FlowNode[]): Element {
  const boxes = nodes.map((n) =>
    h(
      "li",
      {
        class: `min-w-0 flex-1 rounded-12 border p-16 text-center ${n.accent ? "border-accent-default bg-bg-accent-subtle" : "border-border-control"}`,
      },
      [
        h("p", { class: "text-14 font-semibold text-text-primary" }, n.label),
        n.detail === undefined
          ? []
          : h(
              "p",
              { class: "mt-4 font-mono text-12 text-text-muted" },
              n.detail,
            ),
      ],
    ),
  );
  return h(
    "ol",
    {
      ariaLabel: "How a manifest reaches the hub",
      class: "mt-20 flex items-center max-md:flex-col max-md:items-stretch",
    },
    boxes.flatMap((box, i) => (i === 0 ? [box] : [connector(), box])),
  );
}

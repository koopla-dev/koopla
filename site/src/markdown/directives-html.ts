// The directives' HTML (spec §3.1–3.6). markDirectives tags each directive in
// the Markdown tree, so it reaches HTML as a <div data-directive>; then
// renderDirectives draws each one from the checked tree.
import type {
  Element,
  ElementContent,
  Root as HastRoot,
  RootContent,
} from "hast";
import { h } from "hastscript";
import type { Root } from "mdast";
import { visit } from "unist-util-visit";
import {
  directiveLabel,
  eventRow,
  isCallout,
  type Callout,
  type EventRow,
} from "./directives.ts";
import { calloutIcon } from "./icons.ts";

/** Tags directives for the HTML step. The tree has passed checkDirectives. */
export function markDirectives(tree: Root, path: string): void {
  visit(tree, (node) => {
    if (node.type === "leafDirective") {
      node.data = {
        ...node.data,
        hName: "div",
        hProperties: {
          dataDirective: node.name,
          dataEvent: JSON.stringify(eventRow(node, path)),
        },
      };
    }
    if (node.type !== "containerDirective") return;
    node.data = {
      ...node.data,
      hName: "div",
      hProperties: { dataDirective: node.name },
    };
    const label = directiveLabel(node);
    if (label !== undefined) {
      label.data = { ...label.data, hProperties: { dataDirectiveLabel: "" } };
    }
  });
}

const sr = (text: string): Element => h("span", { class: "sr-only" }, text);

const isElement = (node: RootContent | ElementContent): node is Element =>
  node.type === "element";

const calloutStyle: Readonly<
  Record<Callout, { box: string; icon: string; name: string }>
> = {
  note: {
    box: "border-border-control bg-bg-surface",
    icon: "text-text-muted",
    name: "Note",
  },
  tip: {
    box: "border-accent-default/55 bg-bg-accent-subtle",
    icon: "text-accent-default",
    name: "Tip",
  },
  warning: {
    box: "border-status-warning/55 bg-bg-surface",
    icon: "text-status-warning",
    name: "Warning",
  },
};

function callout(node: Element, kind: Callout, first: boolean): Element {
  const style = calloutStyle[kind];
  const label = node.children
    .filter(isElement)
    .find((child) => child.properties["dataDirectiveLabel"] !== undefined);
  const body = node.children.filter((child) => child !== label);
  const lead: ElementContent =
    label === undefined
      ? sr(`${style.name}: `)
      : h("strong", { class: "font-semibold text-text-primary" }, [
          ...label.children,
          ":",
        ]);
  const firstBlock = body.find(isElement);
  if (firstBlock?.tagName === "p") {
    firstBlock.children.unshift(lead, { type: "text", value: " " });
  } else {
    body.unshift(h("p", [lead]));
  }
  for (const list of body.filter(isElement)) {
    if (list.tagName === "ul" || list.tagName === "ol") {
      list.properties["className"] = [
        "flex",
        "flex-col",
        "gap-4",
        "pl-20",
        list.tagName === "ul" ? "list-disc" : "list-decimal",
      ];
    }
  }
  return h(
    "div",
    {
      role: "note",
      class: `${first ? "mt-28" : "mt-16"} flex gap-12 rounded-12 border px-16 py-14 text-14 leading-160 text-text-secondary ${style.box}`,
    },
    [
      calloutIcon(kind, style.icon),
      h("div", { class: "flex min-w-0 flex-col gap-8" }, body),
    ],
  );
}

/** Steps (spec §3.2): the container goes; each h2 gets its number. */
function steps(node: Element): ElementContent[] {
  let n = 0;
  for (const child of node.children.filter(isElement)) {
    if (child.tagName !== "h2") continue;
    n += 1;
    child.properties["className"] = ["flex", "items-center", "gap-12"];
    child.children.unshift(
      h(
        "span",
        {
          class:
            "flex size-step flex-none items-center justify-center rounded-8 bg-accent-default font-mono text-14 text-text-on-accent",
        },
        [sr("Step "), String(n)],
      ),
    );
  }
  return node.children;
}

/** Cards (spec §3.3): one link per card, the title and then the text. */
function cards(node: Element): Element {
  const list = node.children
    .filter(isElement)
    .find((c) => c.tagName === "ul" || c.tagName === "ol");
  const items = (list?.children ?? []).filter(isElement).map((item) => {
    const paragraph =
      item.children.filter(isElement).find((c) => c.tagName === "p") ?? item;
    const link = paragraph.children
      .filter(isElement)
      .find((c) => c.tagName === "a");
    const text = paragraph.children
      .filter((c) => c !== link)
      .map((c) => (c.type === "text" ? c.value : ""))
      .join("")
      .trim();
    return h("li", [
      h(
        "a",
        {
          href: link?.properties["href"],
          class:
            "block h-full rounded-12 border border-border-default p-18 text-text-primary hover:bg-bg-hover",
        },
        [
          h(
            "span",
            { class: "block text-15 font-semibold" },
            link?.children ?? [],
          ),
          h(
            "span",
            { class: "mt-6 block text-13 leading-150 text-text-muted" },
            text,
          ),
        ],
      ),
    ]);
  });
  return h(
    "ul",
    {
      class: "mt-16 grid grid-cols-cards gap-12 max-md:grid-cols-1",
      dataCards: "",
    },
    items,
  );
}

function monoCode(nodes: readonly ElementContent[]): ElementContent[] {
  for (const node of nodes) {
    if (isElement(node) && node.tagName === "code") {
      node.properties["className"] = ["font-mono"];
    }
  }
  return [...nodes];
}

/** One event row (spec §3.6): a sentence for screen readers. */
function event(node: Element, inPanel: boolean): Element {
  const row = JSON.parse(String(node.properties["dataEvent"])) as EventRow;
  const tag = inPanel ? "li" : "div";
  const margin = inPanel ? "" : "mt-16 ";
  if (row.kind === "call") {
    const ok = row.status === "ok";
    return h(
      tag,
      {
        class: `${margin}flex flex-wrap items-center gap-14 rounded-12 border border-border-default bg-bg-surface px-16 py-12 font-mono text-12-5`,
      },
      [
        h("span", { class: "text-text-subtle" }, row.time),
        sr(", "),
        h("span", { class: "text-text-primary" }, row.on),
        h("span", { class: "text-text-subtle", ariaHidden: "true" }, "→"),
        sr(" to "),
        h("span", { class: "text-text-muted" }, row.call),
        sr(ok ? `, succeeded in ${row.ms} ms` : ", failed"),
        h(
          "span",
          {
            class: `ml-auto rounded-6 border px-8 py-3 ${ok ? "border-accent-default/55 text-accent-fg" : "border-status-danger/55 text-status-danger"}`,
            ariaHidden: "true",
          },
          ok ? `✓ ${row.ms} ms` : "✕ failed",
        ),
      ],
    );
  }
  const breaking = row.kind === "breaking";
  return h(
    tag,
    {
      class: `${margin}flex items-center gap-12 rounded-10 border px-12 py-10 text-13 text-text-secondary ${breaking ? "border-status-danger/55 bg-bg-danger-subtle" : "border-border-control"}`,
    },
    [
      sr(`${row.time}, ${row.kind}: `),
      h(
        "span",
        {
          class: breaking ? "text-status-danger" : "text-text-muted",
          ariaHidden: "true",
        },
        breaking ? "✕" : "❚❚",
      ),
      h("span", { class: "flex-1" }, monoCode(node.children)),
      h(
        "span",
        { class: "font-mono text-12 text-text-subtle", ariaHidden: "true" },
        row.time,
      ),
    ],
  );
}

function events(node: Element): Element {
  return h(
    "ul",
    {
      ariaLabel: "Example events",
      class:
        "mt-20 flex flex-col gap-10 rounded-14 border border-border-default bg-bg-surface p-18",
    },
    node.children.filter(isElement).map((row) => event(row, true)),
  );
}

function render(node: Element, first: boolean): ElementContent[] {
  const name = String(node.properties["dataDirective"]);
  if (isCallout(name)) return [callout(node, name, first)];
  if (name === "steps") {
    renderChildren(node);
    return steps(node);
  }
  if (name === "cards") return [cards(node)];
  if (name === "events") return [events(node)];
  return [event(node, false)];
}

function renderChildren(parent: Element | HastRoot): void {
  const firstElement = parent.children.find(isElement);
  const nodes = parent.children as ElementContent[];
  parent.children = nodes.flatMap((child): ElementContent[] => {
    if (!isElement(child)) return [child];
    if (child.properties["dataDirective"] === undefined) {
      renderChildren(child);
      return [child];
    }
    return render(child, parent.type === "root" && child === firstElement);
  });
}

/** Draws every tagged directive in an HTML tree. */
export function renderDirectives(tree: HastRoot): void {
  renderChildren(tree);
}

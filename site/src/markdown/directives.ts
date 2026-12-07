// The closed set of directives (ADR-0028 §3, spec §3) and the rules that fail
// the build. The HTML renderings are in directives-html.ts and the Markdown
// renderings in directives-md.ts; both trust a tree that passed these checks.
import type {
  Nodes,
  Paragraph,
  PhrasingContent,
  Root,
  RootContent,
} from "mdast";
import type {} from "remark-directive";
import { toString } from "mdast-util-to-string";
import { visit } from "unist-util-visit";
import { MarkdownError } from "./types.ts";

export type ContainerDirective = Extract<
  RootContent,
  { type: "containerDirective" }
>;
export type LeafDirective = Extract<RootContent, { type: "leafDirective" }>;
type Directive = Extract<
  Nodes,
  { type: "containerDirective" | "leafDirective" | "textDirective" }
>;

export const callouts = ["note", "tip", "warning"] as const;
export type Callout = (typeof callouts)[number];
const containers = [...callouts, "steps", "cards", "events"] as const;

export const isCallout = (name: string): name is Callout =>
  (callouts as readonly string[]).includes(name);

/** A `::event`'s fields, checked (spec §3.6). */
export type EventRow =
  | {
      readonly kind: "call";
      readonly time: string;
      readonly on: string;
      readonly call: string;
      readonly status: "ok";
      readonly ms: string;
    }
  | {
      readonly kind: "call";
      readonly time: string;
      readonly on: string;
      readonly call: string;
      readonly status: "failed";
    }
  | { readonly kind: "breaking" | "paused"; readonly time: string };

/** A container's [label] paragraph, which remark-directive puts first. */
export function directiveLabel(
  node: ContainerDirective,
): Paragraph | undefined {
  const [first] = node.children;
  return first?.type === "paragraph" && first.data?.directiveLabel === true
    ? first
    : undefined;
}

/** A container's content, without its label. */
export function directiveBody(node: ContainerDirective): RootContent[] {
  return directiveLabel(node) === undefined
    ? node.children
    : node.children.slice(1);
}

class Checker {
  readonly path: string;
  constructor(path: string) {
    this.path = path;
  }

  fail(
    node: { position?: { start: { line: number } } | undefined },
    problem: string,
  ): never {
    throw new MarkdownError(this.path, node.position?.start.line, problem);
  }

  noAttributes(node: Directive): void {
    const names = Object.keys(node.attributes ?? {});
    if (names.length > 0) {
      this.fail(
        node,
        `:::${node.name} takes no attributes, got ${names.join(", ")}`,
      );
    }
  }
}

function checkCallout(c: Checker, node: ContainerDirective): void {
  c.noAttributes(node);
  const body = directiveBody(node);
  if (body.length === 0) c.fail(node, `:::${node.name} is empty`);
  for (const child of body) {
    visit(child, (inner) => {
      if (inner.type === "code") {
        c.fail(
          inner,
          `a ${node.name} holds no code block: it is a short aside`,
        );
      }
      if (inner.type === "heading") {
        c.fail(inner, `a ${node.name} holds no heading: it is a short aside`);
      }
      if (
        inner.type === "containerDirective" ||
        inner.type === "leafDirective" ||
        inner.type === "textDirective"
      ) {
        c.fail(inner, `a ${node.name} holds no other directive`);
      }
    });
  }
}

function checkSteps(c: Checker, node: ContainerDirective, parent: Nodes): void {
  c.noAttributes(node);
  if (directiveLabel(node) !== undefined)
    c.fail(node, ":::steps takes no label");
  if (parent.type !== "root")
    c.fail(
      node,
      ":::steps goes at the top of the page, not inside another block",
    );
  const [first] = node.children;
  if (first === undefined || !(first.type === "heading" && first.depth === 2)) {
    c.fail(node, ":::steps starts with its first step's ## heading");
  }
}

function checkCards(c: Checker, node: ContainerDirective): void {
  c.noAttributes(node);
  if (directiveLabel(node) !== undefined)
    c.fail(node, ":::cards takes no label");
  const [list, ...rest] = node.children;
  if (list?.type !== "list" || rest.length > 0) {
    c.fail(node, ":::cards holds one list: - [Title](/path/) Description.");
  }
  if (list.children.length < 2 || list.children.length > 6) {
    c.fail(
      node,
      `:::cards holds 2 to 6 cards, got ${String(list.children.length)}`,
    );
  }
  for (const item of list.children) {
    const [paragraph, ...more] = item.children;
    const [link, text, ...extra] =
      paragraph?.type === "paragraph" ? paragraph.children : [];
    const plainTitle =
      link?.type === "link" && link.children.every((ch) => ch.type === "text");
    if (
      more.length > 0 ||
      extra.length > 0 ||
      !plainTitle ||
      text?.type !== "text" ||
      text.value.trim() === ""
    ) {
      c.fail(
        item,
        "a card is a link and then plain text: - [Title](/path/) Description.",
      );
    }
    if (!/^\/(?!\/)/u.test(link.url)) {
      c.fail(
        item,
        `a card links inside the site, such as /docs/rules/, not ${link.url}`,
      );
    }
  }
}

const eventKinds = ["call", "breaking", "paused"] as const;

/**
 * Checks a `::event`'s kind, attributes and label.
 *
 * @throws {MarkdownError} with the rule it breaks.
 */
export function eventRow(node: LeafDirective, path: string): EventRow {
  const c: Checker = new Checker(path);
  const attributes = node.attributes ?? {};
  const get = (name: string): string | undefined =>
    attributes[name] ?? undefined;
  const kind = get("kind") ?? "call";
  if (!(eventKinds as readonly string[]).includes(kind)) {
    c.fail(
      node,
      `::event kind="${kind}" is not one of ${eventKinds.join(", ")}`,
    );
  }
  const allowed =
    kind === "call"
      ? ["kind", "time", "on", "call", "status", "ms"]
      : ["kind", "time"];
  const extra = Object.keys(attributes).filter((a) => !allowed.includes(a));
  if (extra.length > 0) {
    c.fail(
      node,
      `::event of kind ${kind} takes ${allowed.join(", ")}, not ${extra.join(", ")}`,
    );
  }
  const required = (name: string): string => {
    const value = get(name);
    if (value === undefined || value.trim() === "") {
      c.fail(node, `::event of kind ${kind} needs ${name}`);
    }
    return value;
  };
  const time = required("time");
  const label = toString(node).trim();
  if (kind !== "call") {
    if (label === "")
      c.fail(node, `::event of kind ${kind} needs its text: ::event[…]`);
    return { kind: kind === "breaking" ? "breaking" : "paused", time };
  }
  if (label !== "")
    c.fail(node, "a call ::event has no text: its row comes from on and call");
  const on = required("on");
  const call = required("call");
  const status = required("status");
  if (status === "ok") {
    const ms = required("ms");
    if (!/^\d+$/u.test(ms))
      c.fail(node, `::event ms="${ms}" is not whole milliseconds`);
    return { kind: "call", time, on, call, status, ms };
  }
  if (status !== "failed")
    c.fail(node, `::event status="${status}" is not ok or failed`);
  if (get("ms") !== undefined) c.fail(node, "a failed ::event has no ms");
  return { kind: "call", time, on, call, status };
}

function checkEvents(c: Checker, node: ContainerDirective): void {
  c.noAttributes(node);
  if (directiveLabel(node) !== undefined)
    c.fail(node, ":::events takes no label");
  const count = node.children.length;
  for (const child of node.children) {
    if (child.type !== "leafDirective" || child.name !== "event") {
      c.fail(child, ":::events holds only ::event rows");
    }
  }
  if (count < 2 || count > 6) {
    c.fail(node, `:::events holds 2 to 6 rows, got ${String(count)}`);
  }
}

/**
 * Fails on any directive outside the set, and on every rule of spec §3 that
 * fails the build.
 *
 * @throws {MarkdownError} naming the file, the line and the rule.
 */
export function checkDirectives(tree: Root, path: string): void {
  const c: Checker = new Checker(path);
  let steps = 0;
  visit(tree, (node, _index, parent) => {
    if (
      node.type === "paragraph" &&
      node.children.length === 1 &&
      node.children[0]?.type === "text" &&
      /^:{3,}$/u.test(node.children[0].value.trim())
    ) {
      // A fence of the same length closes the innermost container, so the
      // outer one has already ended and this fence would print as text.
      c.fail(
        node,
        "this fence closes nothing: an inner directive's fence closed the outer one. Give the outer one more colons, as ::::steps … ::::",
      );
    }
    if (node.type === "textDirective") {
      c.fail(
        node,
        `unknown directive :${node.name}: write \\: for a colon before a letter`,
      );
    }
    if (node.type === "leafDirective") {
      if (node.name !== "event") {
        c.fail(
          node,
          (containers as readonly string[]).includes(node.name)
            ? `${node.name} is a container: write :::${node.name} … :::`
            : `unknown directive ::${node.name}`,
        );
      }
      eventRow(node, path);
    }
    if (node.type !== "containerDirective") return;
    if (isCallout(node.name)) checkCallout(c, node);
    else if (node.name === "steps") {
      steps += 1;
      if (steps > 1) c.fail(node, "a page has one :::steps block");
      checkSteps(c, node, parent ?? tree);
    } else if (node.name === "cards") checkCards(c, node);
    else if (node.name === "events") checkEvents(c, node);
    else {
      c.fail(
        node,
        node.name === "event"
          ? "event is a leaf: write ::event{…} on its own line"
          : `unknown directive :::${node.name}: use one of ${containers.join(", ")}, or ::event`,
      );
    }
  });
}

/** The label's text content, for twins and screen-reader text. */
export const plainText = (nodes: readonly PhrasingContent[]): string =>
  nodes.map((n) => toString(n)).join("");

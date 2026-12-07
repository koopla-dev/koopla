// Heading ids and "On this page" (ADR-0028 §3, §4). Ids are GitHub's slugs,
// so a link written for the source on GitHub works on the site too.
import GithubSlugger from "github-slugger";
import type { Root } from "hast";
import { toString } from "hast-util-to-string";
import { visit } from "unist-util-visit";
import type { Heading } from "./types.ts";

/** A spec section number: "1." or "A." before the title (spec §4.3). */
export const sectionNumber = /^([0-9]+|[A-Z])\.\s+/u;

/**
 * Gives every heading its GitHub slug and lists the h2s and h3s. With
 * `numbered`, an h2's leading section number goes into `number`, not `text`.
 */
export function headingIds(tree: Root, numbered: boolean): Heading[] {
  const slugger = new GithubSlugger();
  const headings: Heading[] = [];
  visit(tree, "element", (node) => {
    const depth = /^h([1-6])$/u.exec(node.tagName)?.[1];
    if (depth === undefined) return;
    const full = toString(node);
    const id = slugger.slug(full);
    node.properties["id"] = id;
    if (depth !== "2" && depth !== "3") return;
    const match = numbered && depth === "2" ? sectionNumber.exec(full) : null;
    headings.push({
      depth: depth === "2" ? 2 : 3,
      id,
      text: match === null ? full : full.slice(match[0].length),
      ...(match?.[1] === undefined ? {} : { number: match[1] }),
    });
  });
  return headings;
}

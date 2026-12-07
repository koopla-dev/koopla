// How a change to koopla.json is worded, shared by koopla init's plan and
// koopla test's drift (ADR-0021 §11.4, spec cli-init §6.1). It defines no
// command: command folders may import commands/shared, and never each other.
import {
  itemsOf,
  plainText,
  t,
  type PlanItem,
  type Span,
  type Text,
} from "../../kit/index.js";
import type { Change, Detail, Origin } from "../../manifest/index.js";

/** An offered item no finder found: its row's detail, and a Found part. */
export const ONLY_IN_FILE = "only in koopla.json";
/** One piece of a Text. */
type Item = string | Span;

/**
 * The width of the longest route method among origins, so the paths in one
 * list line up: 4 for GET, POST and PUT, 6 once a DELETE is listed.
 */
export function methodWidth(origins: Iterable<Origin | undefined>): number {
  let width = 0;
  for (const origin of origins) {
    if (origin?.kind === "route")
      width = Math.max(width, origin.label.indexOf(" "));
  }
  return width;
}

/**
 * Where a candidate came from, as its row's detail (spec cli-init §1). A
 * route's method is padded to the list's methodWidth.
 */
export function originDetail(origin: Origin | undefined, methods = 0): Text {
  if (origin === undefined) return t.detail(ONLY_IN_FILE);
  switch (origin.kind) {
    case "sdk":
      return [
        t.detail(origin.label),
        t.detail(`${origin.file}:${String(origin.line)}`),
      ];
    case "route":
      // GET    /api/orders/[id], beside DELETE /api/orders/[id]
      return t.detail(
        origin.label.replace(
          /^(\S+) /u,
          (_, verb: string) => `${verb.padEnd(methods)} `,
        ),
      );
    case "server-action":
      return [t.detail(origin.label), t.detail(origin.file)];
    case "db-write":
      return t.detail(`${origin.file}:${String(origin.line)}`);
  }
}

/** A plan row for a change in koopla.json (spec cli-init §6.1). */
export function planItem(
  change: Change,
  origin: Origin | undefined,
  methods: number,
  stale: boolean,
): PlanItem {
  return {
    change: change.change,
    name: change.name,
    detail: changeDetail(change, origin, methods, stale),
  };
}

function changeDetail(
  change: Change,
  origin: Origin | undefined,
  methods: number,
  stale: boolean,
): Text {
  const kind = t.detail(change.kind);
  switch (change.change) {
    case "added":
      if (change.kind === "schema")
        return change.usedBy === undefined
          ? kind
          : [kind, t.detail(`used by ${change.usedBy}`)];
      return origin === undefined
        ? kind
        : [kind, ...itemsOf(originDetail(origin, methods))];
    case "removed":
      return [
        kind,
        t.detail(
          change.kind === "schema"
            ? "nothing uses it now"
            : stale
              ? "no code found"
              : "not chosen",
        ),
      ];
    case "changed": {
      const shown = change.details.slice(0, 2).map(detailText);
      const more = change.details.length - shown.length;
      return [
        ...(change.kind === "schema" ? [kind] : []),
        ...shown.flat(),
        ...(more > 0 ? [t.detail(`+${String(more)} more`)] : []),
      ];
    }
  }
}

/** One thing that changed, starting with a detail span so items separate. */
export function detailText(detail: Detail): Item[] {
  const at = (path: string, rest: string): Item[] =>
    path === "" ? [t.detail(rest.trimStart())] : [t.detail(path), rest];
  switch (detail.kind) {
    case "adds":
      return at(detail.path, ` adds ${detail.what}`);
    case "drops":
      return at(detail.path, ` drops ${detail.what}`);
    case "type":
      return [
        ...at(detail.path, " is now "),
        t.type(detail.now),
        ", was ",
        t.type(detail.was),
      ];
    case "required":
      return at(
        detail.path,
        detail.required ? " is now required" : " is now optional",
      );
    case "any":
      return [...at(detail.path, " is now "), t.type("any")];
    case "other":
      return [
        t.detail(detail.path === "" ? "changes it" : `changes ${detail.path}`),
      ];
  }
}

/** A detail's words, for --json. */
export function detailPlain(detail: Detail): string {
  return plainText(detailText(detail));
}

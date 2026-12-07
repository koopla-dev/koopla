// What init says, built from facts (spec cli-init §1, §4, §6, §9). The
// session in index.ts decides when; this file decides the words.
import {
  count,
  itemsOf,
  plainText,
  t,
  type PlanItem,
  type Span,
  type Text,
  type Warning,
} from "../../kit/index.js";
import {
  majorOf,
  pointer,
  type ActionCandidate,
  type Change,
  type Detail,
  type Gap,
  type Origin,
  type Project,
} from "../../manifest/index.js";

export const TAGLINE = "describe this app so other apps can use it";
export const ACTIONS_QUESTION =
  "Which of these should other apps be able to call?";
export const EVENTS_QUESTION = "Which events should this app publish?";
export const EVENTS_TITLE =
  "found in your webhook handlers and database writes";
export const NO_EVENTS =
  "none found in your webhook handlers and database writes";
/** An offered item no finder found: its row's detail, and a Found part. */
const ONLY_IN_FILE = "only in koopla.json";
/** One piece of a Text. */
type Item = string | Span;

const GAP_FIX =
  "accepts any value for now. Type it in code or set it in koopla.json.";

/** "Next.js 16 and Express 5", or "a JavaScript app" without a framework. */
export function detected(project: Project): {
  readonly subject: string;
  readonly details: readonly string[];
} {
  const names = project.frameworks.map((f) =>
    `${f.name} ${majorOf(f.version)}`.trim(),
  );
  return {
    subject:
      names.length === 0 ? `a ${project.language} app` : names.join(" and "),
    details: [
      ...project.frameworks.flatMap((f) =>
        f.detail === undefined ? [] : [f.detail],
      ),
      ...(names.length === 0 ? [] : [project.language]),
      project.packageManager,
    ],
  };
}

/**
 * "Found 3 routes and 1 server action": every item the actions question
 * offers, so its total is the number of choices (spec cli-init §1).
 * onlyInFile counts the actions in koopla.json that no finder found.
 */
export function foundText(
  actions: readonly ActionCandidate[],
  onlyInFile: number,
): Text {
  const by = (kind: Origin["kind"]): number =>
    actions.filter((action) => action.origin.kind === kind).length;
  const counted = (
    parts: readonly (readonly [number, string, string])[],
  ): Item[][] =>
    parts
      .filter(([n]) => n > 0)
      .map(([n, one, many]) => [
        t.subject(String(n)),
        ` ${n === 1 ? one : many}`,
      ]);
  const found = counted([
    [by("sdk"), "declared with the SDK", "declared with the SDK"],
    [by("route"), "route", "routes"],
    [by("server-action"), "server action", "server actions"],
  ]);
  const inFile = counted([[onlyInFile, ONLY_IN_FILE, ONLY_IN_FILE]]);
  if (found.length === 0)
    return [
      "Found no routes or server actions",
      ...inFile.flatMap((item) => [", and ", ...item]),
    ];
  return ["Found ", ...listOf([...found, ...inFile])];
}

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

/** A W-SCHEMA-ANY warning for a gap that still accepts any value. */
export function gapWarning(gap: Gap): Warning {
  return {
    code: "W-SCHEMA-ANY",
    at: gap.at,
    message: [t.subject(gap.path), ...reasonText(gap.reason)],
    context: [`${gap.file}:${String(gap.line)}`],
    fix: `It ${GAP_FIX}`,
    details: { reason: gap.reason, file: gap.file, line: gap.line },
  };
}

/** The one fix line under every gap. */
export function gapFix(gaps: number): Text {
  return `${gaps === 1 ? "It" : "Each"} ${GAP_FIX}`;
}

function reasonText(reason: Gap["reason"]): Item[] {
  switch (reason) {
    case "any":
    case "unknown":
    case "never":
      return [" is ", t.type(reason)];
    case "bigint":
    case "symbol":
    case "function":
      return [" is a ", t.type(reason)];
    case "map":
      return [" is a ", t.type("Map")];
    case "set":
      return [" is a ", t.type("Set")];
    case "recursive":
      return [" refers to itself"];
    case "missing":
      return [" has no type"];
  }
}

export function versionWarning(version: string): Warning {
  return {
    code: "W-VERSION-UNCHANGED",
    at: "/version",
    message: ["koopla.json changes, and version is still ", t.subject(version)],
    fix: `If a hub already has ${version}, bump version: a major bump if it breaks callers.`,
    details: { version },
  };
}

export function mismatchWarnings(
  onlyInManifest: readonly string[],
  onlyInCode: readonly string[],
): Warning[] {
  const details = {
    only_in_manifest: [...onlyInManifest],
    only_in_code: [...onlyInCode],
  };
  const warnings: Warning[] = [];
  if (onlyInManifest.length > 0) {
    const one = onlyInManifest.length === 1;
    warnings.push({
      code: "W-MANIFEST-MISMATCH",
      message: [
        "koopla.json names ",
        count(onlyInManifest.length, "thing"),
        " your code doesn't declare",
      ],
      context: onlyInManifest,
      fix: `Serve ${one ? "it" : "them"} with @koopla/sdk, or connect() fails. AGENTS.md says how.`,
      details,
    });
  }
  if (onlyInCode.length > 0) {
    const one = onlyInCode.length === 1;
    warnings.push({
      code: "W-MANIFEST-MISMATCH",
      message: [
        "your code declares ",
        count(onlyInCode.length, "thing"),
        " koopla.json leaves out",
      ],
      context: onlyInCode,
      fix: `Choose ${one ? "it" : "them"} here or remove ${one ? "it" : "them"} from the code, or connect() fails.`,
      details,
    });
  }
  return warnings;
}

export const markersWarning: Warning = {
  code: "W-AGENTS-MD-MARKERS",
  message: ["left ", t.subject("AGENTS.md"), " alone"],
  context: ["its koopla markers don't pair up"],
  fix: "Keep one <!-- koopla:begin --> and one <!-- koopla:end -->, or delete both.",
};

/** An action or event in koopla.json that no finder traces (§2.1). */
export interface Stale {
  readonly kind: "action" | "event";
  readonly name: string;
}

/** A W-MANIFEST-STALE warning for an entry the written file keeps (§9.1). */
export function staleWarning(entry: Stale): Warning {
  return {
    code: "W-MANIFEST-STALE",
    at: pointer(entry.kind === "action" ? "actions" : "events", entry.name),
    message: [
      "koopla.json keeps ",
      t.subject(entry.name),
      ", and init can't find its code",
    ],
    fix: staleFix(1),
    details: { kind: entry.kind, name: entry.name },
  };
}

/** The one fix line under every W-MANIFEST-STALE. */
export function staleFix(entries: number): Text {
  return entries === 1
    ? ["Remove it with ", t.koopla("init"), ", or restore its code."]
    : ["Remove them with ", t.koopla("init"), ", or restore their code."];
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

/** "1 added · 2 changed · 1 removed", zero parts left out. */
export function changeCounts(changes: readonly Change[]): string[] {
  return (["added", "changed", "removed"] as const)
    .map(
      (what) =>
        [changes.filter((c) => c.change === what).length, what] as const,
    )
    .filter(([n]) => n > 0)
    .map(([n, what]) => `${String(n)} ${what}`);
}

/** "A, B and C" */
function listOf(items: readonly (readonly Item[])[]): Item[] {
  return items.flatMap((item, i) => [
    ...(i === 0 ? [] : [i === items.length - 1 ? " and " : ", "]),
    ...item,
  ]);
}

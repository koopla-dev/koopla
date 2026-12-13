// What init says, built from facts (spec cli-init §1, §4, §6, §9). The
// session in index.ts decides when; this file decides the words.
import {
  count,
  t,
  type NextStep,
  type Span,
  type Text,
  type Warning,
} from "../../kit/index.js";
import {
  majorOf,
  pointer,
  type ActionCandidate,
  type Change,
  type EventCandidate,
  type Found,
  type Gap,
  type Origin,
  type Project,
  type Unread,
} from "../../manifest/index.js";
import { ONLY_IN_FILE } from "../shared/plan.js";
import { AGENTS_FILE } from "./agents-md.js";

export const TAGLINE = "describe this app so other apps can use it";
export const ACTIONS_QUESTION =
  "Which of these should other apps be able to call?";
export const EVENTS_QUESTION = "Which events should this app publish?";
/** One piece of a Text. */
type Item = string | Span;

/** The words that differ by language (spec cli-init §1, §12). */
export interface LanguageCopy {
  /** The Found line when the scan found nothing. */
  readonly nothingFound: string;
  /** Where the code declares actions, for W-NOTHING-FOUND's fix. */
  readonly declareWith: string;
  /** The events list's title, and its line when there are none. */
  readonly eventsTitle: string;
  readonly noEvents: string;
  /** The Built step's spinner label. */
  readonly building: string;
  /** The SDK, as W-MANIFEST-MISMATCH names it. */
  readonly sdk: string;
}

export const JAVASCRIPT_COPY: LanguageCopy = {
  nothingFound: "Found no routes or server actions",
  declareWith: "@koopla/sdk",
  eventsTitle: "found in your webhook handlers and database writes",
  noEvents: "none found in your webhook handlers and database writes",
  building: "Building schemas from your TypeScript types",
  sdk: "@koopla/sdk",
};

/** Python has no webhook or database finder: the SDK is the only source of events. */
export const PYTHON_COPY: LanguageCopy = {
  nothingFound: "Found no routes",
  declareWith: "@app.action",
  eventsTitle: "declared with app.event",
  noEvents: "none declared with app.event",
  building: "Building schemas from your type hints",
  sdk: "koopla",
};

const AGAIN: readonly Item[] = [", then run ", t.koopla("init"), " again."];

const GAP_FIX =
  "accepts any value for now. Type it in code or set it in koopla.json.";

/**
 * The note before Next on a first run whose code declares nothing through
 * the SDK and that offered something (spec cli-init §1, §1.2): the wiring
 * note when koopla.json has something in it, otherwise the empty note,
 * which points back at the choice. W-NOTHING-FOUND (§1.1) covers a run
 * that offered nothing, so neither prints with it.
 */
export function firstRunNote(written: {
  readonly actions: number;
  readonly events: number;
}): Text {
  return written.actions + written.events > 0
    ? [
        "Your code doesn't serve these yet. ",
        t.path(AGENTS_FILE),
        " tells your coding tool how.",
      ]
    : [
        "Other apps can't use this app yet. Choose what they can with ",
        t.koopla("init"),
        ".",
      ];
}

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
 * "Found 1 action and 1 event declared with the SDK, and 1 route": every
 * item the actions question offers, so its actions total the number of
 * choices, and every event the SDK declares (spec cli-init §1). Events from
 * other finders are suggestions, counted by their own list. onlyInFile
 * counts the actions in koopla.json that no finder found.
 */
export function foundText(
  found: Pick<Found<unknown>, "actions" | "events">,
  onlyInFile: number,
  nothingFound: string,
): Text {
  const by = (
    candidates: readonly (ActionCandidate<unknown> | EventCandidate<unknown>)[],
    kind: Origin["kind"],
  ): number =>
    candidates.filter((candidate) => candidate.origin.kind === kind).length;
  const counted = (
    parts: readonly (readonly [number, string, string])[],
  ): Item[][] =>
    parts
      .filter(([n]) => n > 0)
      .map(([n, one, many]) => [
        t.subject(String(n)),
        ` ${n === 1 ? one : many}`,
      ]);
  const sdkKinds = counted([
    [by(found.actions, "sdk"), "action", "actions"],
    [by(found.events, "sdk"), "event", "events"],
  ]);
  const sdk: Item[][] =
    sdkKinds.length === 0
      ? []
      : [[...listOf(sdkKinds), " declared with the SDK"]];
  const parts = [
    ...sdk,
    ...counted([
      [by(found.actions, "route"), "route", "routes"],
      [by(found.actions, "server-action"), "server action", "server actions"],
    ]),
  ];
  const inFile = counted([[onlyInFile, ONLY_IN_FILE, ONLY_IN_FILE]]);
  if (parts.length === 0)
    return [nothingFound, ...inFile.flatMap((item) => [", and ", ...item])];
  // Two "and"s around "declared with the SDK" read as one list: the last
  // joiner becomes ", and" instead.
  return [
    "Found ",
    ...listOf([...parts, ...inFile], sdkKinds.length > 1 ? ", and " : " and "),
  ];
}

/** Why the scan found nothing (spec cli-init §1.1). */
export type NothingFoundReason = "not-installed" | "no-matches";

/**
 * W-NOTHING-FOUND, in the Found line's place: the same words with the
 * reason, how many files the scan read, and the fix.
 */
export function nothingFoundWarning(
  reason: NothingFoundReason,
  files: number,
  elapsed: string,
  install: string,
  copy: LanguageCopy,
): Warning {
  return {
    code: "W-NOTHING-FOUND",
    message: [
      copy.nothingFound,
      ...(reason === "not-installed"
        ? [t.advice("this app's dependencies aren't installed")]
        : []),
    ],
    context: [`${count(files, "file")} in ${elapsed}`],
    fix:
      reason === "not-installed"
        ? ["Install them with ", t.command(install), ...AGAIN]
        : [`Declare actions with ${copy.declareWith}`, ...AGAIN],
    details: { reason, files },
  };
}

/** What W-NOTHING-FOUND's fix line runs, for --json's next. */
export function nothingFoundSteps(
  reason: NothingFoundReason,
  install: string,
): NextStep[] {
  return [
    ...(reason === "not-installed" ? [{ command: t.command(install) }] : []),
    { command: t.koopla("init") },
  ];
}

/**
 * W-SDK-UNRESOLVED: the SDK calls init found by their syntax and can't read
 * until the SDK is installed, named in source order (spec cli-init §1.1).
 */
export function unreadWarning(unread: readonly Unread[]): Warning {
  const names = unread.flatMap((u) => (u.name === undefined ? [] : [u.name]));
  return {
    code: "W-SDK-UNRESOLVED",
    message: [
      t.subject(String(unread.length)),
      ` declared with the SDK, and init can't read ${unread.length === 1 ? "it" : "them"} yet`,
    ],
    context: names,
    fix: unreadFix(unread.length),
    details: { names, files: [...new Set(unread.map((u) => u.file))] },
  };
}

/** W-SDK-UNRESOLVED's fix line: the command is in the Next block. */
export function unreadFix(calls: number): string {
  return `init reads ${calls === 1 ? "it" : "them"} once @koopla/sdk is installed.`;
}

/** A W-SCHEMA-ANY warning for a gap that still accepts any value. */
export function gapWarning(gap: Gap): Warning {
  return {
    code: "W-SCHEMA-ANY",
    at: gap.at,
    message: [t.subject(gap.path), ...reasonText(gap)],
    context: [`${gap.file}:${String(gap.line)}`],
    fix: `It ${GAP_FIX}`,
    details: { reason: gap.reason, file: gap.file, line: gap.line },
  };
}

/**
 * The one fix line under every gap. Flask never types a request body, so
 * when every gap is one, "type it in code" has no Flask form (spec §12.5).
 */
export function gapFix(gaps: readonly Gap[]): Text {
  if (gaps.length > 0 && gaps.every((gap) => gap.body === true))
    return `Flask doesn't type request bodies. Declare ${gaps.length === 1 ? "it" : "them"} with @app.action, or set it in koopla.json.`;
  return `${gaps.length === 1 ? "It" : "Each"} ${GAP_FIX}`;
}

/**
 * Why a gap accepts any value. A Python gap names the type as the code
 * writes it: "is Any", "is a Callable" (spec cli-init §12.5).
 */
function reasonText(gap: Gap): Item[] {
  if (gap.type !== undefined && gap.reason !== "missing")
    return gap.reason === "any"
      ? [" is ", t.type(gap.type)]
      : [" is a ", t.type(gap.type)];
  switch (gap.reason) {
    case "any":
    case "unknown":
    case "never":
      return [" is ", t.type(gap.reason)];
    case "bigint":
    case "symbol":
    case "function":
      return [" is a ", t.type(gap.reason)];
    case "map":
      return [" is a ", t.type("Map")];
    case "set":
      return [" is a ", t.type("Set")];
    case "recursive":
      return [" refers to itself"];
    case "missing":
      return [" has no type"];
    case "unsupported":
      return [" is a type init can't describe"];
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
  sdk: string,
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
      fix: `Serve ${one ? "it" : "them"} with ${sdk}, or connect() fails. AGENTS.md says how.`,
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
function listOf(
  items: readonly (readonly Item[])[],
  lastJoiner = " and ",
): Item[] {
  return items.flatMap((item, i) => [
    ...(i === 0 ? [] : [i === items.length - 1 ? lastJoiner : ", "]),
    ...item,
  ]);
}

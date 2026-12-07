// The check → one line per part, and the uses of each rule it breaks
// (ADR-0021 §4.2, spec cli-test §1.3 to §1.6 and §5). The report lists only
// changes, so the parts that match come from koopla.json. Pure: copy.ts
// words what this returns.
import type { CompatFinding, ContractCheck } from "@koopla/spec/types";
import type { JsonObject } from "../../kit/index.js";
import { pointer } from "../../manifest/index.js";

/** Above this many parts and whole actions or events, matching parts collapse. */
export const COLLAPSE_ABOVE = 8;

/** Which value a line is about: a part, or an action or event as a whole. */
export type Part = "input" | "output" | "payload" | "action" | "event";

/** Where a line points: the action's or event's name, the part and the field. */
export interface Place {
  readonly name: string;
  readonly part: Part;
  /** Member names from the part's root; empty for the root or a whole one. */
  readonly path: readonly string[];
}

/**
 * What a finding means for the run: it breaks a rule (✕), it is breaking
 * and no rule uses it (!), or it is safe (✓).
 */
export type Verdict = "breaks" | "unused" | "safe";

export type Line =
  /** A part with no breaking finding, or a whole action or event added. */
  | {
      readonly kind: "passed";
      readonly place: Place;
      readonly says:
        | { readonly kind: "matches" }
        | { readonly kind: "added" }
        | {
            readonly kind: "safe";
            readonly count: number;
            readonly additions: boolean;
          };
    }
  /** One finding of a part with a breaking finding, or a whole one removed. */
  | {
      readonly kind: "finding";
      readonly place: Place;
      readonly finding: CompatFinding;
      readonly verdict: Verdict;
    }
  /** The parts that match, as one line, when there are many (spec §5). */
  | { readonly kind: "collapsed"; readonly count: number };

export interface Lines {
  readonly lines: readonly Line[];
  /** Parts and whole actions or events with no breaking finding. */
  readonly passed: number;
  /** Breaking findings, whether a rule uses them or not. */
  readonly breaking: number;
}

/**
 * The lines of a check, in the report's order. None when nothing is live:
 * listing every part as new says nothing the user doesn't know (spec §2).
 */
export function linesOf(manifest: JsonObject, check: ContractCheck): Lines {
  if (check.live === null) return { lines: [], passed: 0, breaking: 0 };
  const { findings } = check.report;
  const byAt = new Map<string, CompatFinding[]>();
  for (const finding of findings) {
    const list = byAt.get(finding.at) ?? [];
    list.push(finding);
    byAt.set(finding.at, list);
  }
  const added = new Set(
    findings
      .filter((f) => f.code === "action_added" || f.code === "event_added")
      .map((f) => f.at),
  );
  const slots = new Set(byAt.keys());
  for (const at of partsOf(manifest))
    if (!added.has(wholeOf(at))) slots.add(at);
  const ordered = [...slots].sort(byBytes);

  const lines: Line[] = [];
  let passed = 0;
  for (const at of ordered) {
    const place = placeOf(at);
    const here = byAt.get(at) ?? [];
    if (here.some((f) => f.effect === "breaking")) {
      for (const finding of here)
        lines.push({
          kind: "finding",
          place: { ...place, path: finding.path },
          finding,
          verdict: verdictOf(finding),
        });
      continue;
    }
    passed += 1;
    lines.push({ kind: "passed", place, says: saysOf(here) });
  }

  const matching = lines.filter(
    (line) => line.kind === "passed" && line.says.kind === "matches",
  ).length;
  const collapse = ordered.length > COLLAPSE_ABOVE && matching > 0;
  return {
    lines: collapse
      ? [
          ...lines.filter(
            (line) => !(line.kind === "passed" && line.says.kind === "matches"),
          ),
          { kind: "collapsed", count: matching },
        ]
      : lines,
    passed,
    breaking: findings.filter((f) => f.effect === "breaking").length,
  };
}

function verdictOf(finding: CompatFinding): Verdict {
  if (finding.effect === "safe") return "safe";
  return finding.rules.length > 0 ? "breaks" : "unused";
}

function saysOf(
  findings: readonly CompatFinding[],
): Extract<Line, { kind: "passed" }>["says"] {
  const [first] = findings;
  if (first === undefined) return { kind: "matches" };
  if (first.code === "action_added" || first.code === "event_added")
    return { kind: "added" };
  return {
    kind: "safe",
    count: findings.length,
    additions: findings.every((f) => f.code === "field_added"),
  };
}

/** Every part koopla.json declares: each action's input and output, each event's payload. */
function partsOf(manifest: JsonObject): string[] {
  const names = (key: string): string[] => {
    const value = manifest[key];
    return typeof value === "object" && value !== null && !Array.isArray(value)
      ? Object.keys(value)
      : [];
  };
  return [
    ...names("actions").flatMap((name) => [
      pointer("actions", name, "input"),
      pointer("actions", name, "output"),
    ]),
    ...names("events").map((name) => pointer("events", name, "payload")),
  ];
}

/** "/actions/add_row/input" → "/actions/add_row". */
function wholeOf(at: string): string {
  return at.split("/").slice(0, 3).join("/");
}

/** Where a finding's at points: /actions/<name>[/<part>] or /events/<name>[/payload]. */
export function placeOf(at: string): Place {
  const [, kind = "", name = "", part] = at.split("/").map(unescape);
  const whole: Part = kind === "events" ? "event" : "action";
  return {
    name,
    part:
      part === "input" || part === "output" || part === "payload"
        ? part
        : whole,
    path: [],
  };
}

function unescape(token: string): string {
  return token.replaceAll("~1", "/").replaceAll("~0", "~");
}

/** UTF-8 byte order, as the hub sorts a report's at (ADR-0020 §2). */
function byBytes(a: string, b: string): number {
  return Buffer.compare(Buffer.from(a), Buffer.from(b));
}

/** What a rule uses of a breaking finding, as one line of "Rules this would break". */
export type Use =
  /** Through a map entry: the rule's expression and the field it sets. */
  | {
      readonly kind: "maps";
      readonly expression: string;
      /** The rule's call, without the app when it is this app's action. */
      readonly target: string;
      readonly field: string;
    }
  /** A new required input field the rule doesn't set. */
  | { readonly kind: "unset"; readonly target: string; readonly field: string }
  /** An action the rule calls, removed. */
  | { readonly kind: "calls-removed"; readonly action: string }
  /** An event the rule runs on, removed. */
  | { readonly kind: "runs-on-removed"; readonly event: string }
  /** An action's input, or an event's payload, as a whole. */
  | { readonly kind: "input-changed"; readonly action: string }
  | { readonly kind: "payload-changed"; readonly event: string };

export interface BrokenRule {
  readonly rule: string;
  readonly uses: readonly Use[];
}

/**
 * The rules the check would break, each with what it uses, in the order of
 * the first breaking finding each uses, ties by id (spec §1.4). Only
 * breaking findings give uses, in the report's order; identical uses once.
 */
export function brokenRules(check: ContractCheck): BrokenRule[] {
  const uses = new Map<string, Use[]>();
  for (const finding of check.report.findings) {
    if (finding.effect !== "breaking") continue;
    for (const { rule, uses: found } of usesOf(finding, check)) {
      const list = uses.get(rule) ?? [];
      for (const one of found)
        if (!list.some((seen) => sameUse(seen, one))) list.push(one);
      uses.set(rule, list);
    }
  }
  return [...uses].map(([rule, list]) => ({ rule, uses: list }));
}

/** What each rule that a finding lists uses of it, in the finding's order. */
export function usesOf(
  finding: CompatFinding,
  check: ContractCheck,
): BrokenRule[] {
  const place = placeOf(finding.at);
  return finding.rules.map((use) => {
    const rule = check.rules.find((r) => r.rule === use.rule);
    const target =
      rule === undefined ? place.name : callTarget(rule.call, check.app);
    return {
      rule: use.rule,
      uses:
        use.fields.length > 0
          ? use.fields.map((field): Use => ({
              kind: "maps",
              expression: oneLine(rule?.map[field] ?? ""),
              target,
              field,
            }))
          : [wholeUse(finding, place)],
    };
  });
}

function wholeUse(finding: CompatFinding, place: Place): Use {
  switch (finding.code) {
    case "action_removed":
      return { kind: "calls-removed", action: place.name };
    case "event_removed":
      return { kind: "runs-on-removed", event: place.name };
    case "required_added":
      return {
        kind: "unset",
        target: place.name,
        field: finding.path.join("."),
      };
  }
  return place.part === "payload"
    ? { kind: "payload-changed", event: place.name }
    : { kind: "input-changed", action: place.name };
}

/** "budget.add_row" → "add_row" for this app's action, else as it is. */
function callTarget(call: string, app: string): string {
  return call.startsWith(`${app}.`) ? call.slice(app.length + 1) : call;
}

/** Runs of whitespace, newlines included, as one space (spec §1.4). */
function oneLine(expression: string): string {
  return expression.replace(/\s+/gu, " ").trim();
}

function sameUse(a: Use, b: Use): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

// What koopla test says, built from facts (spec cli-test). The session in
// index.ts decides when; this file decides the words.
import type { CompatFinding } from "@koopla/spec/types";
import {
  cells,
  COLUMN_CAP,
  count,
  duration,
  itemsOf,
  t,
  type Row,
  type SymbolName,
  type Text,
  type Warning,
} from "../../kit/index.js";
import { hostOf } from "../../hub/index.js";
import type { BrokenRule, Line, Place, Use, Verdict } from "./lines.js";
import type { TokenKind } from "./token.js";

/** The spinner's label (§1.2). */
export const STEP = "Fetching the live contract";

/** The columns' gaps: name + 4, field + 2, reason + 4 (§1.3). */
export const PART_GAPS = [4, 2, 4] as const;
/** The rule id's column: the longest id + 3 (§1.4). */
export const RULE_GAPS = [3] as const;
/** The fix's number and its text (§1.5). */
export const FIX_GAPS = [2] as const;

export const RULES_TITLE = "Rules this would break";
export const FIXES_TITLE = "Two ways to fix it";
const DOCS_SHOWN = "koopla.dev/docs/contracts";

/**
 * "budget@3.1.0 against hub.local · 2 rules use this app" (§1.1): the
 * subject, then details that a joined line puts one space after it.
 */
export function header(
  app: string,
  version: string,
  hub: string,
  using: number,
): { readonly text: Text; readonly details: readonly string[] } {
  return {
    text: t.subject(`${app}@${version}`),
    details: [`against ${hub}`, usingText(using)],
  };
}

function usingText(using: number): string {
  if (using === 0) return "no rules use this app";
  return using === 1
    ? "1 rule uses this app"
    : `${String(using)} rules use this app`;
}

/** "Compared with v3.0.2, live on hub.local" (§1.2). */
export function compared(live: string, hub: string): Text {
  return ["Compared with ", t.subject(`v${live}`), `, live on ${hub}`];
}

/** "budget isn't on hub.local yet · its first deploy adds it" (§2). */
export function notOnHub(app: string, hub: string): Text {
  return [
    t.subject(app),
    ` isn't on ${hub} yet`,
    t.detail("its first deploy adds it"),
  ];
}

/** "input.category", "payload.customer.email", "action" (§1.3). */
export function fieldText(place: Place): string {
  return [place.part, ...place.path.map(fieldName)].join(".");
}

/** A field name that holds ., a space or a quote prints as a JSON string. */
function fieldName(name: string): string {
  return name === "" || /[.\s"]/u.test(name) ? JSON.stringify(name) : name;
}

/** The hub's reason, dim, with → as the kit's symbol. */
export function reasonText(reason: string): Text {
  return reason
    .split("→")
    .flatMap((part, i) =>
      i === 0 ? [t.detail(part)] : [t.symbol("flowsTo"), t.detail(part)],
    );
}

const SYMBOLS: Readonly<Record<Verdict, SymbolName>> = {
  breaks: "failed",
  unused: "attention",
  safe: "done",
};

/** One line of the parts block, as a row of four columns (§1.3, §5). */
export function partRow(line: Line): Row {
  switch (line.kind) {
    case "collapsed":
      return {
        symbol: "done",
        cells: [
          line.count === 1
            ? "1 other part matches"
            : `${String(line.count)} other parts match`,
        ],
      };
    case "passed":
      return {
        symbol: "done",
        cells: [
          line.place.name,
          fieldText(line.place),
          t.detail(says(line.says)),
        ],
      };
    case "finding":
      return {
        symbol: SYMBOLS[line.verdict],
        cells: [
          line.place.name,
          fieldText(line.place),
          reasonText(line.finding.reason),
          line.verdict === "breaks"
            ? t.bad("breaking")
            : line.verdict === "unused"
              ? t.attention("breaking")
              : t.detail("safe"),
        ],
        ...(line.verdict === "unused" ? { details: [NO_RULE] } : {}),
      };
  }
}

const NO_RULE = "no rule uses it";

function says(said: Extract<Line, { kind: "passed" }>["says"]): string {
  switch (said.kind) {
    case "matches":
      return "matches";
    case "added":
      return "added";
    case "safe":
      return said.additions
        ? count(said.count, "safe addition")
        : count(said.count, "safe change");
  }
}

/**
 * A rule's rows: its id and first use, then one row per other use (§1.4).
 * An id over the column cap is alone on its row, with its uses under it at
 * indent 4, so a long target has the line's width (§9).
 */
export function ruleRows(rule: BrokenRule): Row[] {
  if (cells(rule.rule) > COLUMN_CAP)
    return [
      { symbol: "failed", cells: [rule.rule] },
      ...rule.uses.map((use): Row => ({ symbol: null, cells: [useText(use)] })),
    ];
  return rule.uses.map((use, i): Row =>
    i === 0
      ? { symbol: "failed", cells: [rule.rule, useText(use)] }
      : { symbol: null, cells: ["", useText(use)] },
  );
}

/** What a rule uses, dim, with → in the default foreground (§1.4). */
export function useText(use: Use): Text {
  switch (use.kind) {
    case "maps":
      return [
        t.detail(`maps ${use.expression} `),
        t.symbol("flowsTo"),
        t.detail(` ${use.target}.${fieldName(use.field)}`),
      ];
    case "unset":
      return t.detail(`doesn't set ${use.target}.${use.field}, now required`);
    case "calls-removed":
      return t.detail(`calls ${use.action}, which is removed`);
    case "runs-on-removed":
      return t.detail(`runs on ${use.event}, which is removed`);
    case "input-changed":
      return t.detail(`calls ${use.action}, whose input changed`);
    case "payload-changed":
      return t.detail(`runs on ${use.event}, whose payload changed`);
  }
}

/** The two ways to fix it, numbered (§1.5). */
export function fixRows(version: string): Row[] {
  return [
    {
      cells: [
        t.detail("1"),
        [
          "Keep the old fields and add the new ones beside them ",
          t.detail("(safe)"),
        ],
      ],
    },
    {
      cells: [
        t.detail("2"),
        [
          "Release ",
          t.subject(version),
          " and update the rules  ",
          t.koopla("rules", "apply"),
        ],
      ],
    },
  ];
}

/** What the summary line counts (§1.6). */
export interface Tally {
  readonly live: boolean;
  /** A rule uses a breaking change. */
  readonly affected: boolean;
  readonly breaking: number;
  readonly findings: number;
  readonly passed: number;
  /** A new major version is needed and not yet set. */
  readonly bump: boolean;
  /** The whole run, in milliseconds. */
  readonly took: number;
}

/** The summary line: its symbol, its text and its details (§1.6). */
export function summary(tally: Tally): {
  readonly symbol: SymbolName;
  readonly text: Text;
  readonly details: readonly string[];
} {
  const took = duration(tally.took);
  if (!tally.live)
    return {
      symbol: "done",
      text: t.good("Nothing to compare"),
      details: [took],
    };
  const details = [`${String(tally.passed)} passed`, took];
  if (tally.affected)
    return {
      symbol: "failed",
      text: t.bad(count(tally.breaking, "breaking change")),
      details,
    };
  if (tally.breaking > 0) {
    const text = `${count(tally.breaking, "breaking change")}, no rule uses ${
      tally.breaking === 1 ? "it" : "them"
    }`;
    return tally.bump
      ? { symbol: "attention", text: t.attention(text), details }
      : { symbol: "done", text: t.good(text), details };
  }
  return {
    symbol: "done",
    text: t.good(tally.findings > 0 ? "No breaking changes" : "No changes"),
    details,
  };
}

/** "exit code 1 · koopla.dev/docs/contracts", under the summary (§1.6). */
export function closing(exit: number): Text {
  return [t.detail(`exit code ${String(exit)}`), t.detail(DOCS_SHOWN)];
}

/** The failure of a run a rule breaks: its line in JSON and annotations (§7.2). */
export function rulesFailure(
  breaking: number,
  rules: number,
  hub: string,
): Text {
  return [
    count(breaking, "breaking change"),
    t.detail(`${count(rules, "rule")} would break on ${hub}`),
  ];
}

/** The conflict's fix line (§1.7). */
export function conflictFix(next: string | null): string {
  return next === null
    ? "Bump version in koopla.json, or the deploy gets version_conflict."
    : `Set version to ${next} in koopla.json, or the deploy gets version_conflict.`;
}

/** W-MAJOR-VERSION-NEEDED (§4.4). */
export function majorWarning(
  breaking: number,
  from: string,
  to: string,
): Warning {
  const one = breaking === 1;
  return {
    code: "W-MAJOR-VERSION-NEEDED",
    message: `${count(breaking, "breaking change")} ${one ? "needs" : "need"} a new major version`,
    context: [[from, " ", t.symbol("flowsTo"), " ", to]],
    fix: `No rule uses ${one ? "it" : "them"}, but other apps may. Set version to ${to} in koopla.json.`,
    details: { version: to },
  };
}

/** W-PLAIN-HTTP, naming the token's kind (§6.1). */
export function plainHttpWarning(hub: string, kind: TokenKind): Warning {
  return {
    code: "W-PLAIN-HTTP",
    message: `The ${kind === "ci" ? "CI" : "app"} token will cross the network unencrypted`,
    context: [`plain HTTP to ${hostOf(hub)}`],
    fix: "Fine on a network you trust. Otherwise serve the hub over HTTPS first.",
    details: { hub },
  };
}

/** What an annotation says of a finding (§7.2). */
export function findingTitle(place: Place, finding: CompatFinding): string {
  const subject = `${place.name} ${fieldText(place)}`;
  return finding.rules.length > 0
    ? `${subject} breaks ${count(finding.rules.length, "rule")}`
    : `${subject} is a breaking change`;
}

/** A used finding's message: the reason, each rule's use, the fix (§7.2). */
export function brokenMessage(
  finding: CompatFinding,
  rules: readonly BrokenRule[],
  version: string,
): Text[] {
  return [
    reasonText(finding.reason),
    ...rules.flatMap((rule) =>
      rule.uses.map((use): Text => [
        `Rule ${rule.rule} `,
        ...itemsOf(useText(use)),
        ".",
      ]),
    ),
    `Keep the old fields and add the new ones beside them, or release ${version} and update the rules.`,
  ];
}

/** An unused breaking finding's message (§7.2). */
export function unusedMessage(
  finding: CompatFinding,
  next: string | null,
): Text[] {
  return [
    reasonText(finding.reason),
    "No rule uses it, but other apps may.",
    ...(next === null ? [] : [`Release it as ${next}.`]),
  ];
}

/** The conflict annotation's title and message (§7.2). */
export function conflictAnnotation(
  hub: string,
  app: string,
  version: string,
  next: string | null,
): { readonly title: string; readonly message: Text[] } {
  return {
    title: `${hub} already has ${app}@${version}`,
    message: [
      "It has a different contract, and a published version can't change: the deploy would get version_conflict.",
      next === null ? "Bump the version." : `Set version to ${next}.`,
    ],
  };
}

/** When the hub answers the check with a problem (E-HUB-ERROR). */
export const COULDNT_CHECK = "The hub couldn't check koopla.json";

/** In CI with no hub set (§6): the usual first CI failure. */
export const CI_NO_HUB = {
  why: "KOOPLA_HUB isn't set, so test tried localhost.",
  try: "set KOOPLA_HUB in the job's env to an address the runner can reach",
} as const;

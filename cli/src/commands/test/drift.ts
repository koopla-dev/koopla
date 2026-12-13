// What koopla test says about drift: koopla.json behind the code (spec
// cli-test §10, ADR-0021 §11). The session in index.ts decides when; this
// file decides the words. The plan's own wording is commands/shared/plan.ts,
// so these lines read like the plan koopla init shows next.
import {
  count,
  t,
  type JsonObject,
  type PlanItem,
  type Span,
  type Text,
  type Warning,
} from "../../kit/index.js";
import { pointer, type Drift, type Drifted } from "../../manifest/index.js";
import { detailPlain, methodWidth, planItem } from "../shared/plan.js";

/** The second step's spinner (§10.1). */
export const CODE_STEP = "Reading the code";
/** The section's title (§10.2). */
export const DRIFT_TITLE = "What koopla init would change";

const COMPARED = "Compared with the code";

/** The step's line, or the aside that says why it was skipped (§10.1, §10.4). */
export type CodeLine =
  | {
      readonly kind: "line";
      readonly text: Text;
      readonly details: readonly string[];
    }
  | { readonly kind: "aside"; readonly text: Text };

export function codeLine(drift: Drift): CodeLine {
  switch (drift.status) {
    case "current":
      return {
        kind: "line",
        text: COMPARED,
        details: ["koopla.json is up to date"],
      };
    case "behind":
      return {
        kind: "line",
        text: COMPARED,
        details: [
          "koopla.json is behind",
          count(drift.changes.length, "change"),
        ],
      };
    case "skipped":
      return {
        kind: "aside",
        text: ["Didn't compare with the code", skippedText(drift)],
      };
  }
}

/** Why, dim; not_installed is an instruction, so it isn't only dim (§10.4). */
function skippedText(drift: Extract<Drift, { status: "skipped" }>): Span {
  switch (drift.reason) {
    case "no_project":
      return t.detail("no package.json beside koopla.json");
    case "python":
      return t.detail("a Python app: koopla init --dry-run compares it");
    case "not_installed":
      return t.advice("install the app's dependencies to compare");
    case "nothing_found":
      return t.detail("init finds no actions or events in it");
    case "scan_failed":
      return t.detail(`reading it failed: ${drift.message ?? "unknown error"}`);
  }
}

/** init's plan items, word for word (§10.2). */
export function driftItems(changes: readonly Drifted[]): PlanItem[] {
  const methods = methodWidth(changes.map((change) => change.origin));
  return changes.map((change) =>
    planItem(change, change.origin, methods, false),
  );
}

/** W-MANIFEST-DRIFT (§10.3). */
export function driftWarning(changes: number): Warning {
  return {
    code: "W-MANIFEST-DRIFT",
    message: [
      "This checked ",
      t.subject("koopla.json"),
      ", which is behind the code",
    ],
    fix: [
      "Update it with ",
      t.koopla("init"),
      ", then run ",
      t.koopla("test"),
      " again.",
    ],
    details: { changes },
  };
}

/** The last line of every drift annotation (§10.8). */
const ANNOTATION_FIX =
  "This check used koopla.json as it is. Update it with koopla init, then run koopla test again.";

/** A drift annotation: where, title and message (§10.8, ADR-0021 §11.6). */
export function driftAnnotation(change: Drifted): {
  readonly at: string;
  readonly title: string;
  readonly message: Text[];
} {
  const at = pointer(sectionOf(change), change.name);
  switch (change.change) {
    case "changed":
      return {
        at,
        title: `${change.name} is behind the code`,
        message: [...change.details.map(detailPlain), ANNOTATION_FIX],
      };
    case "added":
      return {
        at,
        title: `${change.name} is missing from koopla.json`,
        message: [addedText(change), ANNOTATION_FIX],
      };
    case "removed":
      return {
        at,
        title: `${change.name} is no longer used`,
        message: [
          change.kind === "schema"
            ? "Nothing in koopla.json uses this schema now."
            : `koopla init would remove this ${change.kind}.`,
          ANNOTATION_FIX,
        ],
      };
  }
}

function addedText(change: Drifted): string {
  if (change.kind === "schema")
    return change.usedBy === undefined
      ? "The code defines this schema."
      : `The code uses this schema in ${change.usedBy}.`;
  const origin = change.origin;
  if (origin === undefined) return `The code declares this ${change.kind}.`;
  return origin.kind === "sdk"
    ? `The code declares this ${change.kind} with @koopla/sdk at ${origin.file}:${String(origin.line)}.`
    : `The code declares this ${change.kind} at ${origin.label}.`;
}

function sectionOf(change: Drifted): "actions" | "events" | "schemas" {
  switch (change.kind) {
    case "action":
      return "actions";
    case "event":
      return "events";
    case "schema":
      return "schemas";
  }
}

/** TestResult.drift (ADR-0021 §11.6). */
export function driftJson(drift: Drift): JsonObject {
  return {
    status: drift.status,
    reason: drift.status === "skipped" ? drift.reason : null,
    message: drift.status === "skipped" ? (drift.message ?? null) : null,
    changes:
      drift.status === "behind"
        ? drift.changes.map((change) => ({
            kind: change.kind,
            name: change.name,
            change: change.change,
            ...(change.details.length > 0
              ? { details: change.details.map(detailPlain) }
              : {}),
          }))
        : [],
  };
}

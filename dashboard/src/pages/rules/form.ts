// Editing as a form (ADR-0023 §3, spec §6): the rule's fields, and the
// definition they make. Pure.
import { mapRows, retryOf, type Definition } from "./model.js";

/** One Mapping row while editing. key keeps React's rows stable. */
export interface FormRow {
  key: number;
  field: string;
  expr: string;
}

export interface RuleForm {
  id: string;
  source: string;
  /** The File field was typed in, so it no longer follows the id. */
  sourceEdited: boolean;
  on: string;
  call: string;
  /** Empty leaves attempts out (spec §6.2). */
  attempts: string;
  rows: FormRow[];
  /** The digest the edit started from, or null for a new rule. */
  base: string | null;
  isNew: boolean;
  /** The definition it started from, whose other keys it keeps. */
  start: Definition;
}

let nextKey = 1;
const key = () => nextKey++;

/** A form over a definition: the deployed rule, or a draft. */
export function formOf(
  def: Definition,
  source: string,
  base: string | null,
  isNew = false,
): RuleForm {
  const attempts = retryOf(def).attempts;
  return {
    id: typeof def["rule"] === "string" ? def["rule"] : "",
    source,
    sourceEdited: true,
    on: typeof def["on"] === "string" ? def["on"] : "",
    call: typeof def["call"] === "string" ? def["call"] : "",
    attempts: attempts === undefined ? "" : String(attempts),
    rows: mapRows(def).map((r) => ({ key: key(), ...r })),
    base,
    isNew,
    start: def,
  };
}

/** An empty form for "+ New rule" (spec §6.5). */
export function newForm(): RuleForm {
  return {
    id: "",
    source: sourceFor(""),
    sourceEdited: false,
    on: "",
    call: "",
    attempts: "",
    rows: [],
    base: null,
    isNew: true,
    start: {},
  };
}

export function emptyRow(field = ""): FormRow {
  return { key: key(), field, expr: "" };
}

/** The file a new rule proposes: rules/<id>.yaml. */
export function sourceFor(id: string): string {
  return `rules/${id === "" ? "new-rule" : id}.yaml`;
}

/** A row both of whose parts are filled: the only kind that is sent. */
const complete = (r: FormRow) => r.field !== "" && r.expr !== "";

/**
 * The definition the form makes, in the key order it started with: rule,
 * on, call, map and retry where they were, and any other key kept.
 * Empty rows are dropped, and half-filled ones aren't sent (spec §6.2).
 */
export function definitionOf(form: RuleForm): Definition {
  const map: Record<string, string> = {};
  for (const r of form.rows) if (complete(r)) map[r.field] = r.expr;
  const { backoff } = retryOf(form.start);
  const startRetry = form.start["retry"];
  const retry: Record<string, unknown> =
    typeof startRetry === "object" && startRetry !== null
      ? { ...(startRetry as Record<string, unknown>) }
      : {};
  const n = Number(form.attempts);
  if (form.attempts !== "" && Number.isInteger(n)) retry["attempts"] = n;
  else delete retry["attempts"];
  if (backoff !== undefined) retry["backoff"] = backoff;
  const parts: Definition = {
    rule: form.id,
    on: form.on,
    call: form.call,
    map,
    retry,
  };
  const out: Definition = {};
  for (const k of [...Object.keys(form.start), ...Object.keys(parts)]) {
    if (k in out) continue;
    out[k] = k in parts ? parts[k] : form.start[k];
  }
  if (Object.keys(retry).length === 0) delete out["retry"];
  return out;
}

/** A row's problem found before saving (spec §6.2). */
export type RowProblem = "field" | "expr" | "duplicate";

/** Each row's problem by key: half-filled rows, and repeated fields. */
export function rowProblems(rows: readonly FormRow[]): Map<number, RowProblem> {
  const out = new Map<number, RowProblem>();
  const seen = new Set<string>();
  for (const r of rows) {
    if (r.field === "" && r.expr === "") continue;
    if (r.field === "") out.set(r.key, "field");
    else if (seen.has(r.field)) out.set(r.key, "duplicate");
    else if (r.expr === "") out.set(r.key, "expr");
    seen.add(r.field);
  }
  return out;
}

/** rule.schema.json's id: the app id's rules (spec §6.5). */
export const RULE_ID = /^[a-z][a-z0-9]*(-[a-z0-9]+)*$/;

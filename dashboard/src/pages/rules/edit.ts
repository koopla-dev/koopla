// Edit mode's state (spec §6): the form, what it started as, and what the
// last Save answered. Pure.
import type { CheckProblem } from "@koopla/spec/types";
import { ApiError } from "../../api/errors.js";
import {
  definitionOf,
  formOf,
  newForm,
  RULE_ID,
  sourceFor,
  type RuleForm,
} from "./form.js";
import type { RuleItem } from "./model.js";
import { intoRule } from "./problems.js";

/** The selection key of an unsaved new rule; never a rule id. */
export const NEW = "\u0000new";

/** What the last Save answered, when it wasn't 200 (spec §6.4). */
export type SaveAnswer =
  | { kind: "invalid"; problems: CheckProblem[] }
  | { kind: "unchanged" }
  /** 409 draft_stale: digest is the active rule's now, null when removed. */
  | { kind: "stale"; digest: string | null }
  | { kind: "tooMany" }
  | { kind: "failed"; error: unknown };

export interface EditState {
  /** The rule id it edits, or NEW. */
  key: string;
  form: RuleForm;
  /** The saved draft's id it edits, for a rename (spec §6.5). */
  from: string | undefined;
  /** The form as it started or was last saved: dirty when it differs. */
  initial: string;
  /** Save was tried: half-filled rows and id problems show. */
  tried: boolean;
  answer: SaveAnswer | undefined;
  /** "Show what's deployed" is pressed (spec §6.4). */
  showDeployed: boolean;
}

const fingerprint = (form: RuleForm) =>
  JSON.stringify([definitionOf(form), form.source]);

function stateOf(key: string, form: RuleForm, from?: string): EditState {
  return {
    key,
    form,
    from,
    initial: fingerprint(form),
    tried: false,
    answer: undefined,
    showDeployed: false,
  };
}

/**
 * "✎ Edit rule" starts from the deployed rule with its digest as base;
 * "✎ Edit draft" from the draft with the draft's base (spec §6.1). A draft
 * of a rule git doesn't have keeps its id editable.
 */
export function startEdit(item: RuleItem, fromDraft: boolean): EditState {
  const draft = item.draft;
  if (fromDraft && draft !== undefined)
    // A draft of a new rule keeps its id editable, for Rename… (§4.2).
    return stateOf(
      item.id,
      formOf(draft.definition, draft.source, draft.base, draft.base === null),
      draft.rule,
    );
  const active = item.active;
  if (active === undefined) return startNew();
  return stateOf(
    item.id,
    formOf(active.definition, active.source, active.digest),
  );
}

export function startNew(): EditState {
  return stateOf(NEW, newForm());
}

export function isDirty(edit: EditState): boolean {
  return fingerprint(edit.form) !== edit.initial;
}

/** The new form after a change, with File following the id (§6.2). */
export function withForm(edit: EditState, patch: Partial<RuleForm>): EditState {
  const form = { ...edit.form, ...patch };
  if (patch.id !== undefined && !form.sourceEdited)
    form.source = sourceFor(patch.id);
  return { ...edit, form, answer: clearsAnswer(edit.answer) };
}

// A change keeps a conflict on screen, and clears the rest of an answer.
const clearsAnswer = (a: SaveAnswer | undefined) =>
  a?.kind === "stale" || a?.kind === "tooMany" ? a : undefined;

/** Save's answer, from its error (spec §6.4). */
export function answerOf(error: unknown): SaveAnswer {
  if (error instanceof ApiError) {
    const problems = error.problem?.problems ?? [];
    if (error.code === "draft_stale")
      return { kind: "stale", digest: error.problem?.digest ?? null };
    if (error.code === "too_many_drafts") return { kind: "tooMany" };
    if (error.code === "rules_invalid") {
      if (problems.some((p) => p.code === "draft_unchanged"))
        return { kind: "unchanged" };
      return { kind: "invalid", problems: intoRule(problems) };
    }
  }
  return { kind: "failed", error };
}

/** The rule id's problem, checked in the browser before saving (§6.5). */
export type IdProblem = "pattern" | "exists" | undefined;

/** The ids a new rule can't take: git's rules, and the other drafts. */
export interface Taken {
  rules: ReadonlySet<string>;
  drafts: ReadonlySet<string>;
}

export function idProblem(
  form: RuleForm,
  from: string | undefined,
  taken: Taken,
): IdProblem {
  if (!form.isNew) return undefined;
  if (!RULE_ID.test(form.id)) return "pattern";
  if (taken.rules.has(form.id)) return "exists";
  if (form.id !== from && taken.drafts.has(form.id)) return "exists";
  return undefined;
}

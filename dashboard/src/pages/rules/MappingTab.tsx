import type { CheckProblem, RulePreview } from "@koopla/spec/types";
import { useId, type ReactNode, type Ref } from "react";
import { ApiError } from "../../api/errors.js";
import { Combobox, type ComboOption } from "./Combobox.js";
import { EventLine } from "./EventLine.js";
import type { RowProblem, RuleForm } from "./form.js";
import { mapRows, type DraftDiff, type Definition } from "./model.js";
import { Delayed, Mark, reason, RetryButton } from "./parts.js";
import type { Placed } from "./problems.js";
import type { PreviewView } from "./usePreview.js";

/** What the Mapping tab edits while in edit mode (spec §6.2). */
export interface MappingEdit {
  form: RuleForm;
  fieldOptions: readonly ComboOption[];
  rowProblems: ReadonlyMap<number, RowProblem>;
  /** Save was tried: half-filled rows say what they lack. */
  showIncomplete: boolean;
  setRow: (key: number, patch: { field?: string; expr?: string }) => void;
  removeRow: (key: number) => void;
  addRow: () => void;
  firstExpr: Ref<HTMLInputElement>;
}

const GRID = "grid gap-12 grid-cols-mapping";
const GRID_EDIT = "grid gap-12 grid-cols-mapping-edit";

/** A value as SAMPLE shows it (spec §5.1). */
export function sampleText(value: unknown): string {
  if (Array.isArray(value)) {
    const n = value.length;
    return n === 0 ? "no items" : `${String(n)} ${n === 1 ? "item" : "items"}`;
  }
  if (typeof value === "object" && value !== null)
    return `{ ${String(Object.keys(value).length)} fields }`;
  return JSON.stringify(value);
}

/** The JSON type of a value: string, number, boolean, null, array, object. */
export function jsonType(value: unknown): string {
  if (value === null) return "null";
  if (Array.isArray(value)) return "array";
  return typeof value;
}

interface Type {
  text: string;
  tone: string;
  title?: string;
}

/** TYPE for one field (spec §5.1). */
export function typeOf(
  field: string,
  preview: RulePreview | undefined,
  problems: readonly CheckProblem[],
): Type | undefined {
  if (preview === undefined) return undefined;
  const run = preview.run;
  const has = run !== undefined && Object.hasOwn(run.input, field);
  const bad = problems.length > 0;
  if (!bad && preview.check.unchecked?.includes(field))
    return {
      text: "? unchecked",
      tone: "text-text-muted",
      title: "Not checked: the expression reads input it doesn't name",
    };
  if (run === undefined)
    return bad ? { text: "✕ error", tone: "text-status-danger" } : undefined;
  if (has) {
    const t = jsonType(run.input[field]);
    return bad
      ? { text: `✕ ${t}`, tone: "text-status-danger" }
      : { text: `✓ ${t}`, tone: "text-accent-fg" };
  }
  if (!bad && run.missing.includes(field))
    return { text: "– none", tone: "text-text-subtle" };
  return { text: "✕ error", tone: "text-status-danger" };
}

/** The Mapping tab (Rules.dc.html, spec §5, §6.2). */
export function MappingTab({
  def,
  preview,
  placed,
  now,
  diff,
  edit,
  waiting,
}: {
  def: Definition;
  preview: PreviewView;
  placed: Placed;
  now: number;
  diff: DraftDiff | undefined;
  edit: MappingEdit | undefined;
  /** A new rule without WHEN and THEN: nothing to map yet (§6.5). */
  waiting: boolean;
}) {
  const answer = preview.preview.data;
  const first = preview.preview.isPending && answer === undefined;
  // A gone event and a schema too large to sample have their own words.
  const error = preview.preview.error;
  const failed =
    preview.preview.isError &&
    !(
      error instanceof ApiError &&
      (error.code === "event_not_found" || error.code === "sample_too_large")
    );
  const on = typeof def["on"] === "string" ? def["on"] : "";
  const rows = edit
    ? edit.form.rows
    : mapRows(def).map((r, i) => ({ key: i, ...r }));

  if (waiting)
    return (
      <p className="m-0 px-12 py-20 text-13 text-text-subtle">
        Pick an event and an action to map their fields.
      </p>
    );

  return (
    <div>
      <EventLine
        on={on}
        preview={preview}
        now={now}
        checking={preview.stale || (preview.preview.isFetching && !first)}
      />
      {failed && (
        <div className="mx-12 mb-12 flex flex-wrap items-center gap-10 text-12-5 text-text-muted">
          <span className="text-status-danger">Couldn't run the preview.</span>{" "}
          {reason(preview.preview.error)}
          <RetryButton onClick={() => void preview.preview.refetch()} />
        </div>
      )}
      {placed.general.length > 0 && (
        <ProblemLines problems={placed.general} className="px-12 pb-10" />
      )}
      <div
        aria-hidden="true"
        className={`${edit ? GRID_EDIT : GRID} px-12 pb-8 font-mono text-11 tracking-40 text-text-subtle`}
      >
        <span>TARGET FIELD</span>
        <span>FROM EVENT</span>
        <span>SAMPLE</span>
        <span>TYPE</span>
      </div>
      <div role="table" aria-label="Mapping">
        <div role="rowgroup" className="sr-only">
          <div role="row">
            <span role="columnheader">Target field</span>
            <span role="columnheader">From event</span>
            <span role="columnheader">Sample</span>
            <span role="columnheader">Type</span>
          </div>
        </div>
        <div role="rowgroup">
          {rows.map((r, i) => (
            <MapRowView
              key={r.key}
              index={i}
              field={r.field}
              expr={r.expr}
              rowKey={r.key}
              preview={answer}
              stale={preview.stale}
              first={first}
              problems={placed.byField.get(r.field) ?? []}
              mark={diff?.rows.get(r.field)}
              edit={edit}
            />
          ))}
        </div>
      </div>
      {rows.length === 0 && !edit && (
        <p className="m-0 border-t border-border-divider px-12 py-12 text-13 text-text-subtle">
          This rule maps no fields.
        </p>
      )}
      {edit && (
        <button
          type="button"
          onClick={edit.addRow}
          className="focus-ring mt-10 ml-12 rounded-4 text-13 text-accent-fg hover:text-accent-hover"
        >
          + Add field
        </button>
      )}
      {diff && diff.removed.length > 0 && (
        <p className="m-0 mt-10 px-12 text-12-5 text-text-subtle">
          Removed: {diff.removed.join(", ")}
        </p>
      )}
      <p className="m-0 mx-12 mt-16 text-12-5 text-text-subtle">
        Expressions are{" "}
        <a
          href="https://docs.jsonata.org/"
          className="focus-ring rounded-4 text-text-muted underline underline-offset-3 hover:text-text-primary"
        >
          JSONata
        </a>{" "}
        over the event's payload. Values come from the event above. Every field
        is checked against both apps' contracts when the rule is deployed.
        {edit && (
          <>
            {" "}
            A text value needs quotes: <code className="font-mono">"EUR"</code>.
          </>
        )}
      </p>
    </div>
  );
}

function MapRowView({
  index,
  field,
  expr,
  rowKey,
  preview,
  stale,
  first,
  problems,
  mark,
  edit,
}: {
  index: number;
  field: string;
  expr: string;
  rowKey: number;
  preview: RulePreview | undefined;
  stale: boolean;
  first: boolean;
  problems: readonly CheckProblem[];
  mark: "changed" | "added" | undefined;
  edit: MappingEdit | undefined;
}) {
  const id = useId();
  const run = preview?.run;
  const has = run !== undefined && Object.hasOwn(run.input, field);
  const value = has ? run.input[field] : undefined;
  const type = typeOf(field, preview, problems);
  const rowProblem = edit?.rowProblems.get(rowKey);
  const formLine =
    rowProblem === "duplicate"
      ? `${field} is already mapped above`
      : edit?.showIncomplete && rowProblem === "field"
        ? "Add a target field"
        : edit?.showIncomplete && rowProblem === "expr"
          ? "Add an expression"
          : undefined;
  const describedBy =
    problems.length > 0 || formLine !== undefined
      ? `${id}-problems`
      : undefined;
  const full = value === undefined ? "" : JSON.stringify(value).slice(0, 2_000);

  let sample: ReactNode;
  if (first) {
    sample = (
      <Delayed>
        <span
          aria-hidden="true"
          className="block h-12 w-60 rounded-4 bg-bg-control"
        />
      </Delayed>
    );
  } else if (run === undefined) sample = "–";
  else if (has) sample = sampleText(value);
  else if (run.missing.includes(field))
    sample = <span className="text-text-subtle">nothing</span>;
  else sample = "–";

  const tone = stale ? "text-text-subtle" : "";
  return (
    <div
      role="row"
      aria-describedby={describedBy}
      className={`border-t border-l-2 border-t-border-divider font-mono text-12-5 ${mark ? "border-l-accent-fg" : "border-l-transparent"} animate-rise motion-reduce:animate-none`}
      style={{ animationDelay: `${String(Math.min(index, 10) * 40)}ms` }}
    >
      <div className={`${edit ? GRID_EDIT : GRID} items-center px-12 py-11`}>
        <span
          role="cell"
          className="flex min-w-0 items-center gap-6 text-text-primary"
        >
          {edit ? (
            <Combobox
              label={`Target field, row ${String(index + 1)}`}
              value={field}
              options={edit.fieldOptions}
              invalid={
                rowProblem === "duplicate" ||
                (edit.showIncomplete && rowProblem === "field")
              }
              describedBy={describedBy}
              onChange={(v) => {
                edit.setRow(rowKey, { field: v });
              }}
              className="min-w-0 flex-1 text-12-5"
            />
          ) : (
            <span title={field} className="truncate">
              <bdi>{field}</bdi>
            </span>
          )}
          {mark && <Mark mark="draft" text={mark} />}
        </span>
        <span
          role="cell"
          className="flex min-w-0 items-center gap-6 text-accent-fg"
        >
          <span aria-hidden="true">←</span>
          {edit ? (
            <input
              ref={index === 0 ? edit.firstExpr : undefined}
              aria-label={`Expression for ${field === "" ? `row ${String(index + 1)}` : field}`}
              aria-invalid={
                problems.length > 0 ||
                (edit.showIncomplete && rowProblem === "expr") ||
                undefined
              }
              aria-describedby={describedBy}
              value={expr}
              spellCheck={false}
              autoCapitalize="off"
              autoComplete="off"
              onChange={(e) => {
                edit.setRow(rowKey, { expr: e.target.value });
              }}
              className={`focus-ring h-32 min-w-0 flex-1 rounded-8 border bg-bg-canvas px-10 font-mono text-12-5 text-text-primary outline-none ${problems.length > 0 ? "border-status-danger" : "border-border-field"}`}
            />
          ) : (
            <span title={expr} className="truncate">
              <bdi>{expr}</bdi>
            </span>
          )}
        </span>
        <span
          role="cell"
          title={full || undefined}
          className={`truncate text-text-muted ${tone}`}
        >
          {sample}
        </span>
        <span
          role="cell"
          title={type?.title}
          className={`truncate ${stale ? "text-text-subtle" : (type?.tone ?? "text-text-subtle")}`}
        >
          {first ? (
            <Delayed>
              <span
                aria-hidden="true"
                className="block h-12 w-60 rounded-4 bg-bg-control"
              />
            </Delayed>
          ) : (
            (type?.text ?? "–")
          )}
        </span>
        {edit && (
          <span role="cell">
            <button
              type="button"
              aria-label={`Remove field ${field === "" ? `row ${String(index + 1)}` : field}`}
              onClick={() => {
                edit.removeRow(rowKey);
              }}
              className="focus-ring inline-flex size-copy items-center justify-center rounded-6 font-sans text-14 text-text-muted hover:text-text-primary"
            >
              ×
            </button>
          </span>
        )}
      </div>
      {describedBy !== undefined && (
        // The row's last cell, across every column: a row holds only
        // cells (WCAG 1.3.1).
        <div
          id={`${id}-problems`}
          role="cell"
          aria-colspan={edit ? 5 : 4}
          className="block px-12 pb-10"
        >
          {formLine !== undefined && (
            <p className="m-0 font-sans text-12 text-status-danger">
              ✕ {formLine}
            </p>
          )}
          <ProblemLines problems={problems} />
        </div>
      )}
    </div>
  );
}

/** "✕ The event has no field customer.emial · source_not_found" (§5.1). */
export function ProblemLines({
  problems,
  className = "",
}: {
  problems: readonly CheckProblem[];
  className?: string;
}) {
  if (problems.length === 0) return null;
  return (
    <ul className={`m-0 list-none p-0 font-sans ${className}`}>
      {problems.map((p) => (
        <li
          key={`${p.code} ${p.at} ${p.message}`}
          className="text-12 text-status-danger"
        >
          <span aria-hidden="true">✕ </span>
          {p.message}{" "}
          <span className="font-mono text-text-subtle">· {p.code}</span>
        </li>
      ))}
    </ul>
  );
}

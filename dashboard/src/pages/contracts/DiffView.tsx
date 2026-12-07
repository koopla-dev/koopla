import type { CompatFinding, ManifestDetail } from "@koopla/spec/types";
import type { UseQueryResult } from "@tanstack/react-query";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { problemTitle } from "../../api/errors.js";
import { count } from "../../features/apps/format.js";
import { Icon } from "../../ui/Icon.js";
import { RetryButton, useShownAfterDelay } from "../../ui/LoadStates.js";
import { versionText } from "../../ui/version.js";
import { useWide } from "../../ui/wide.js";
import type { ChangeGroup, SchemaPart } from "./changes.js";
import { foldRows, rowOf, unified, type Line, type Row } from "./schemaDiff.js";

/** One part drawn as rows, with what the view says about it. */
export interface PartDiff {
  rows: readonly Row[];
  /** A side stopped inlining at the budget (spec §6.4). */
  cut: boolean;
  /** The group is new or gone (spec §6.5). */
  notInFrom: boolean;
  notInTo: boolean;
}

/** A single column longer than this shows its first lines (spec §6.6). */
const LONG = 80;
const SHOWN_LONG = 60;
/** How long "Show in the diff" outlines its row (spec §5.5). */
const FLASH_MS = 1_200;

/**
 * The schema diff of one part (Contracts.dc.html, spec §6): two aligned
 * columns, from on the left, with unchanged runs folded; one unified
 * column below wide; one plain column for an unchanged group or a first
 * version.
 */
export function DiffView({
  group,
  part,
  diff,
  loading,
  error,
  from,
  to,
  single,
  breakingOnly,
  flash,
}: {
  group: ChangeGroup;
  part: SchemaPart;
  diff: PartDiff | undefined;
  loading: boolean;
  error: UseQueryResult<ManifestDetail> | undefined;
  from: string | undefined;
  to: string;
  /** Unchanged, or a first version: the to schema alone. */
  single: boolean;
  breakingOnly: boolean;
  flash: { finding: CompatFinding; n: number } | undefined;
}) {
  const wide = useWide();
  const [open, setOpen] = useState<ReadonlySet<number>>(new Set());
  // The row Show in the diff outlines, with the click that lit it, so a
  // second click on the same row flashes again.
  const [lit, setLit] = useState<{ at: number; n: number } | undefined>(
    undefined,
  );
  const rowRefs = useRef(new Map<number, HTMLTableRowElement>());

  const rows = diff?.rows;
  const segments = rows ? foldRows(rows, breakingOnly) : [];

  // Show in the diff: open the fold that hides the row, then scroll to it
  // and outline it for 1.2 s (spec §5.5).
  const [seenFlash, setSeenFlash] = useState(flash?.n);
  if (flash && flash.n !== seenFlash && rows) {
    setSeenFlash(flash.n);
    const at = rowOf(rows, flash.finding);
    if (at !== -1) {
      const fold = segments.find(
        (s) => s.kind === "fold" && s.start <= at && at < s.end,
      );
      if (fold && !open.has(fold.start)) setOpen(new Set(open).add(fold.start));
      setLit({ at, n: flash.n });
    }
  }
  useEffect(() => {
    if (lit === undefined) return;
    rowRefs.current.get(lit.at)?.scrollIntoView({ block: "nearest" });
    const t = setTimeout(() => {
      setLit(undefined);
    }, FLASH_MS);
    return () => {
      clearTimeout(t);
    };
  }, [lit]);

  if (!diff) {
    if (error)
      return (
        <Box>
          <div className="flex flex-wrap items-center gap-12 px-20 py-14">
            <p className="m-0 text-13 text-text-muted">
              Couldn&apos;t load the schemas.{" "}
              {error.error ? problemTitle(error.error) : ""}
            </p>
            <RetryButton onClick={() => void error.refetch()} />
          </div>
        </Box>
      );
    return loading ? <DiffSkeleton /> : null;
  }

  const name = `${group.name} ${part}, ${
    single || from === undefined
      ? versionText(to)
      : `${versionText(from)} compared with ${versionText(to)}`
  }`;
  const ref = (i: number) => (el: HTMLTableRowElement | null) => {
    if (el) rowRefs.current.set(i, el);
    else rowRefs.current.delete(i);
  };

  if (single)
    return (
      <Box>
        {diff.cut && <CutNote />}
        <SingleColumn
          rows={diff.rows}
          name={name}
          header={
            from === undefined
              ? versionText(to)
              : `${versionText(to)} · unchanged since ${versionText(from)}`
          }
        />
      </Box>
    );

  const toggle = (start: number) => {
    const next = new Set(open);
    if (next.has(start)) next.delete(start);
    else next.add(start);
    setOpen(next);
  };

  const body: ReactNode[] = [];
  for (const seg of segments) {
    if (seg.kind === "fold") {
      const n = seg.end - seg.start;
      const isOpen = open.has(seg.start);
      body.push(
        <FoldRow
          key={`f${String(seg.start)}`}
          span={wide ? 2 : 1}
          open={isOpen}
          n={n}
          onClick={() => {
            toggle(seg.start);
          }}
        />,
      );
      if (isOpen)
        diff.rows.slice(seg.start, seg.end).forEach((r, k) => {
          body.push(
            ...rowCells(r, seg.start + k, wide, lit?.at, ref, diff, from, to),
          );
        });
    } else {
      seg.rows.forEach((r, k) => {
        body.push(
          ...rowCells(r, seg.start + k, wide, lit?.at, ref, diff, from, to),
        );
      });
    }
  }

  return (
    <Box>
      {diff.cut && <CutNote />}
      <table
        aria-label={name}
        className="w-full table-fixed border-collapse font-mono text-12-5"
      >
        <thead>
          <tr>
            {wide ? (
              <>
                <ColumnHeader className="border-r border-border-row">
                  {versionText(from ?? "")}
                </ColumnHeader>
                <ColumnHeader>{versionText(to)}</ColumnHeader>
              </>
            ) : (
              <ColumnHeader>
                {`${versionText(from ?? "")} → ${versionText(to)}`}
              </ColumnHeader>
            )}
          </tr>
        </thead>
        <tbody>{body}</tbody>
      </table>
    </Box>
  );
}

/** The table rows of one diff row: one aligned row, or unified lines. */
function rowCells(
  r: Row,
  i: number,
  wide: boolean,
  lit: number | undefined,
  ref: (i: number) => (el: HTMLTableRowElement | null) => void,
  diff: PartDiff,
  from: string | undefined,
  to: string,
): ReactNode[] {
  const flash = i === lit ? "diff-flash" : "";
  if (!wide)
    return unified(r).map((u, k) => (
      <tr
        key={`${String(i)}.${String(k)}`}
        ref={k === 0 ? ref(i) : undefined}
        className={flash}
      >
        <Cell line={u.line} side={u.side === "from" ? "left" : "right"} />
      </tr>
    ));
  return [
    <tr key={String(i)} ref={ref(i)} className={flash}>
      {r.left ? (
        <Cell line={r.left} side="left" border />
      ) : (
        <Blank
          border
          note={
            diff.notInFrom && i === 0
              ? `Not in ${versionText(from ?? "")}`
              : undefined
          }
        />
      )}
      {r.right ? (
        <Cell line={r.right} side="right" />
      ) : (
        <Blank
          note={
            diff.notInTo && i === 0 ? `Not in ${versionText(to)}` : undefined
          }
        />
      )}
    </tr>,
  ];
}

/** How a changed line draws (spec §6.2). */
function tone(l: Line): {
  row: string;
  mark: string;
  said: string;
} {
  if (l.change === null) return { row: "text-text-muted", mark: "", said: "" };
  const what = l.change;
  switch (l.effect) {
    case "breaking":
      return {
        row: "diff-bar bg-status-danger/14 text-text-primary",
        mark: "text-status-danger",
        said: `${what}, breaking: `,
      };
    case "safe":
      return {
        row: "bg-accent-default/12 text-text-primary",
        mark: "text-accent-fg",
        said: `${what}, safe: `,
      };
    default:
      return {
        row: "bg-bg-hover text-text-secondary",
        mark: "text-text-subtle",
        said: `${what}, not checked: `,
      };
  }
}

function Cell({
  line,
  side,
  border = false,
}: {
  line: Line;
  side: "left" | "right";
  border?: boolean;
}) {
  const t = tone(line);
  const mark =
    line.change === null
      ? ""
      : line.change === "removed" ||
          (line.change === "changed" && side === "left")
        ? "−"
        : "+";
  const indent = /^ */.exec(line.text)?.[0] ?? "";
  return (
    <td
      className={`p-0 align-top ${border ? "border-r border-border-row" : ""} ${t.row}`}
    >
      {/* A long line wraps under its own indent rather than scrolling:
          a scrolling cell can't be reached by keyboard (named in the PR). */}
      <div className="flex px-16 leading-185">
        <span
          aria-hidden="true"
          className={`mr-12 w-diff-mark shrink-0 ${t.mark}`}
        >
          {mark}
        </span>
        <span className="shrink-0 whitespace-pre">{indent}</span>
        <span className="min-w-0 whitespace-pre-wrap wrap-anywhere">
          {t.said !== "" && <span className="sr-only">{t.said}</span>}
          {line.text.slice(indent.length)}
        </span>
      </div>
    </td>
  );
}

/** A side with nothing on this row (spec §6.1). */
function Blank({
  border = false,
  note,
}: {
  border?: boolean;
  note?: string | undefined;
}) {
  return (
    <td
      className={`bg-bg-inset p-0 align-top ${border ? "border-r border-border-row" : ""}`}
    >
      {note === undefined ? (
        <span className="sr-only">not in this version</span>
      ) : (
        <span className="block px-16 py-10 font-sans text-12-5 text-text-subtle">
          {note}
        </span>
      )}
    </td>
  );
}

/** "⋯ 14 unchanged lines", and "Hide 14 lines" when open (spec §6.3). */
function FoldRow({
  span,
  open,
  n,
  onClick,
}: {
  span: number;
  open: boolean;
  n: number;
  onClick: () => void;
}) {
  return (
    <tr>
      <td colSpan={span} className="p-0">
        <button
          type="button"
          aria-expanded={open}
          onClick={onClick}
          className="focus-inset flex h-compact w-full items-center bg-bg-inset px-16 text-left font-mono text-12 text-text-subtle hover:text-text-primary"
        >
          {open ? `Hide ${count(n)} lines` : `⋯ ${count(n)} unchanged lines`}
        </button>
      </td>
    </tr>
  );
}

function ColumnHeader({
  children,
  className = "",
}: {
  children: ReactNode;
  className?: string;
}) {
  return (
    <th
      scope="col"
      className={`border-b border-border-divider px-16 py-10 text-left font-mono text-12 font-regular text-text-subtle wrap-anywhere ${className}`}
    >
      {children}
    </th>
  );
}

/** An unchanged group or a first version: the to schema alone (spec §6.6). */
function SingleColumn({
  rows,
  name,
  header,
}: {
  rows: readonly Row[];
  name: string;
  header: string;
}) {
  const [all, setAll] = useState(false);
  const long = rows.length > LONG;
  const shown = long && !all ? rows.slice(0, SHOWN_LONG) : rows;
  return (
    <table
      aria-label={name}
      className="w-full table-fixed border-collapse font-mono text-12-5"
    >
      <thead>
        <tr>
          <ColumnHeader>{header}</ColumnHeader>
        </tr>
      </thead>
      <tbody>
        {shown.map((r, i) =>
          r.right ? (
            <tr key={i}>
              <Cell line={r.right} side="right" />
            </tr>
          ) : null,
        )}
        {long && (
          <FoldRow
            span={1}
            open={all}
            n={rows.length}
            onClick={() => {
              setAll(!all);
            }}
          />
        )}
      </tbody>
    </table>
  );
}

function CutNote() {
  return (
    <p className="m-0 flex items-start gap-8 px-20 py-10 text-12-5 text-text-muted">
      <span className="text-status-info">
        <Icon name="info" size={14} />
      </span>
      <span>
        This schema is too large to expand every shared schema, so the deeper{" "}
        <code className="font-mono">$ref</code>s show as written. The change
        list above has every change.
      </span>
    </p>
  );
}

function Box({ children }: { children: ReactNode }) {
  return <div className="mt-4 border-t border-border-row py-8">{children}</div>;
}

/** 8 skeleton lines in each column after 300 ms (spec §9). */
function DiffSkeleton() {
  const shown = useShownAfterDelay();
  return (
    <div
      aria-busy="true"
      aria-label="Schema diff"
      role="region"
      className="mt-4 grid grid-cols-2 border-t border-border-row"
    >
      {shown &&
        [0, 1].map((c) => (
          <div key={c} className="flex flex-col gap-10 px-16 py-12">
            {Array.from({ length: 8 }, (_, i) => (
              <span
                key={i}
                aria-hidden="true"
                className="block h-10 rounded-4 bg-bg-control"
              />
            ))}
          </div>
        ))}
    </div>
  );
}

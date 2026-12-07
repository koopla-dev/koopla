import type { CompatFinding } from "@koopla/spec/types";
import { Link } from "@tanstack/react-router";
import { useId, useState } from "react";
import { plural } from "../../features/apps/format.js";
import { MoreList } from "../../ui/MoreList.js";
import {
  findingsOf,
  PARTS,
  placeOf,
  whereText,
  type ChangeGroup,
  type SchemaPart,
} from "./changes.js";

/** Rule links shown before "+N more" (spec §5.4). */
const RULES_SHOWN = 3;

/**
 * The change list (spec §5.4): every finding in the group, both parts, as
 * `koopla test` writes it. In a group with a breaking finding, the safe
 * ones start folded.
 */
export function ChangeList({
  group,
  breakingOnly,
  drawn,
  onShow,
}: {
  group: ChangeGroup;
  breakingOnly: boolean;
  /** Whether the diff draws a line for the finding, in that part. */
  drawn: (f: CompatFinding, part: SchemaPart) => boolean;
  onShow: (f: CompatFinding, part: SchemaPart) => void;
}) {
  const all = findingsOf(group);
  const breaking = all.filter((f) => f.effect === "breaking");
  const safe = all.filter((f) => f.effect === "safe");
  const [safeOpen, setSafeOpen] = useState(group.breaking === 0);
  const name = useId();
  const safeId = useId();
  const showSafe = !breakingOnly && safe.length > 0;
  const foldSafe = showSafe && breaking.length > 0;

  const line = (f: CompatFinding, i: number) => {
    const place = placeOf(f.at);
    const part: SchemaPart =
      place === undefined || place.part === "whole"
        ? (PARTS[group.kind][0] ?? "input")
        : place.part;
    return (
      <FindingLine
        key={`${f.at}|${f.path.join("\u0000")}|${f.code}|${String(i)}`}
        finding={f}
        drawn={drawn(f, part)}
        onShow={() => {
          onShow(f, part);
        }}
      />
    );
  };

  return (
    <div className="px-20 pt-10 pb-14">
      <p id={name} className="sr-only">
        Changes in {group.name}
      </p>
      <ul aria-labelledby={name} className="m-0 list-none p-0">
        {breaking.map(line)}
        {foldSafe && (
          <li className="py-5">
            <button
              type="button"
              aria-expanded={safeOpen}
              aria-controls={safeId}
              onClick={() => {
                setSafeOpen(!safeOpen);
              }}
              className="focus-ring flex min-h-24 items-center gap-12 rounded-4 text-12-5 text-text-muted hover:text-text-primary"
            >
              <span aria-hidden="true" className="w-16 text-accent-fg">
                ✓
              </span>
              {safeOpen
                ? `Hide ${plural(safe.length, "safe change")}`
                : plural(safe.length, "safe change")}
            </button>
          </li>
        )}
      </ul>
      {showSafe && (!foldSafe || safeOpen) && (
        <ul
          id={safeId}
          aria-label={`Safe changes in ${group.name}`}
          className="m-0 list-none p-0"
        >
          {safe.map(line)}
        </ul>
      )}
    </div>
  );
}

/**
 * "input.amount   number → string   breaking", with the rules that use it
 * under (spec §5.4). Where is a button that shows the line in the diff.
 */
function FindingLine({
  finding: f,
  drawn,
  onShow,
}: {
  finding: CompatFinding;
  drawn: boolean;
  onShow: () => void;
}) {
  const breaking = f.effect === "breaking";
  const where = whereText(f);
  const describe = useId();
  const rules = f.rules.map((r) => r.rule);
  return (
    <li
      aria-label={`${where}, ${f.reason}, ${f.effect}${rules.length > 0 ? `, used by ${rules.join(", ")}` : ""}`}
      className="grid grid-cols-change gap-x-12 py-5"
    >
      <span
        aria-hidden="true"
        className={`text-12-5 ${breaking ? "text-status-danger" : "text-accent-fg"}`}
      >
        {breaking ? "✕" : "✓"}
      </span>
      <span className="min-w-0">
        <button
          type="button"
          aria-describedby={describe}
          onClick={onShow}
          className="focus-ring rounded-2 text-left font-mono text-12-5 text-text-primary wrap-anywhere hover:text-accent-fg"
        >
          {where}
        </button>
        <span id={describe} hidden>
          {drawn ? "Show in the diff" : "Not drawn in the diff"}
        </span>
      </span>
      <span className="min-w-0 text-12-5 text-text-muted wrap-anywhere">
        {f.reason}
      </span>
      <span
        className={`font-mono text-12 ${breaking ? "text-status-danger" : "text-accent-fg"}`}
      >
        {f.effect}
      </span>
      {rules.length > 0 && (
        <span className="col-span-2 col-start-2 mt-2 flex flex-wrap items-center gap-6 text-12 text-text-subtle">
          used by{" "}
          <MoreList
            items={rules}
            separator=", "
            shown={RULES_SHOWN}
            label={(r) => r}
            render={(r) => (
              <Link
                key={r}
                to="/rules/$id"
                params={{ id: r }}
                className="focus-ring rounded-2 font-mono text-12 text-text-muted no-underline hover:text-text-primary"
              >
                {r}
              </Link>
            )}
          />
        </span>
      )}
    </li>
  );
}

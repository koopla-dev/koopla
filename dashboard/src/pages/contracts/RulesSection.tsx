import type {
  CheckProblem,
  CompatReport,
  RuleSet,
  RuleState,
} from "@koopla/spec/types";
import { useQueryClient, type UseQueryResult } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { ApiError, problemTitle } from "../../api/errors.js";
import { pinRule, queryKeys, unpinRule } from "../../api/queries.js";
import { count, plural } from "../../features/apps/format.js";
import type { Announce } from "../../features/pairing/announce.js";
import {
  announceForbidden,
  Forbidden,
  useGuard,
} from "../../features/roles/guard.js";
import { useCan } from "../../features/roles/useYou.js";
import { RetryButton } from "../../ui/LoadStates.js";
import { MoreList } from "../../ui/MoreList.js";
import { versionText } from "../../ui/version.js";
import {
  pauseAt,
  pinGroups,
  rulesTitle,
  rulesUsing,
  type RuleUse,
} from "./ruleUse.js";

/** Rows before "Show all" (spec §7). */
const ROWS_SHOWN = 8;
/** Fields named under a rule before "+N more" (spec §7). */
const FIELDS_SHOWN = 3;

/** Why a pin or an undo of one rule failed (spec §7.1). */
export type PinFailure =
  /** 403: the role changed. The words are settings spec §6.4's. */
  | { kind: "forbidden"; words: string }
  | { kind: "incompatible"; version: string; problems: readonly CheckProblem[] }
  | { kind: "removed" }
  | { kind: "problem"; title: string; undo: boolean }
  | { kind: "network"; undo: boolean };

export function pinFailure(
  error: unknown,
  version: string,
  undo: boolean,
): PinFailure {
  if (error instanceof Forbidden)
    return { kind: "forbidden", words: error.message };
  if (error instanceof ApiError) {
    if (!undo && error.code === "rule_incompatible")
      return {
        kind: "incompatible",
        version,
        problems: error.problem?.problems ?? [],
      };
    if (error.code === "rule_not_found") return { kind: "removed" };
    return { kind: "problem", title: problemTitle(error), undo };
  }
  return { kind: "network", undo };
}

/** What one pin button did: the pins it holds and the rules it couldn't pin. */
interface PinRun {
  version: string;
  /** Rules the click asked to pin. */
  asked: readonly string[];
  /** Rules it pinned that undo can still remove. */
  pinned: readonly string[];
  phase: "sending" | "done" | "undoing";
}

/**
 * The rules that use the app (Contracts.dc.html, spec §7): each with its
 * state at this app, the pin buttons, and a callout under each rule a pin
 * couldn't hold.
 */
export function RulesSection({
  app,
  current,
  rules,
  states,
  report,
  announce,
}: {
  app: string;
  current: string;
  rules: UseQueryResult<RuleSet>;
  states: UseQueryResult<RuleState[]>;
  report: CompatReport | undefined;
  announce: Announce;
}) {
  const queryClient = useQueryClient();
  const guard = useGuard();
  // Pinning is for editors and owners (settings spec §6.2).
  const mayPin = useCan()("editor");
  const heading = useId();
  const [all, setAll] = useState(false);
  const [runs, setRuns] = useState<ReadonlyMap<string, PinRun>>(new Map());
  const [failures, setFailures] = useState<ReadonlyMap<string, PinFailure>>(
    new Map(),
  );
  const [unpinning, setUnpinning] = useState<ReadonlySet<string>>(new Set());

  const refresh = () =>
    queryClient.invalidateQueries({ queryKey: queryKeys.rules });

  if (rules.isError || states.isError)
    return (
      <Shell heading={heading} title="Rules">
        <div className="flex flex-wrap items-center gap-12">
          <p className="m-0 text-13 text-text-muted">
            Couldn&apos;t load rules.
          </p>
          <RetryButton
            onClick={() => {
              void rules.refetch();
              void states.refetch();
            }}
          />
        </div>
      </Shell>
    );
  if (rules.data === undefined || states.data === undefined)
    return <Shell heading={heading} title="Rules" busy />;

  const uses = rulesUsing(app, rules.data.rules, states.data, report);
  const stateOf = new Map(states.data.map((s) => [s.rule, s]));
  const title = rulesTitle(uses, report);
  if (uses.length === 0)
    return (
      <Shell heading={heading} title={title}>
        <p className="m-0 text-13 text-text-muted">
          No rules use {app} yet. A rule that calls its actions or listens to
          its events shows here.
        </p>
      </Shell>
    );

  // A rule a pin can't fit isn't counted again (spec §7.1).
  const groups = pinGroups(uses).map((g) => ({
    version: g.version,
    rules: g.rules.filter((r) => failures.get(r)?.kind !== "incompatible"),
  }));
  const versions = [
    ...new Set([
      ...groups.filter((g) => g.rules.length > 0).map((g) => g.version),
      ...[...runs.values()]
        .filter((r) => r.pinned.length > 0 || r.phase !== "done")
        .map((r) => r.version),
    ]),
  ];
  const several = versions.length > 1;

  const setRun = (run: PinRun) => {
    setRuns((m) => new Map(m).set(run.version, run));
  };
  const setFailed = (patch: ReadonlyMap<string, PinFailure | undefined>) => {
    setFailures((m) => {
      const next = new Map(m);
      for (const [rule, f] of patch)
        if (f === undefined) next.delete(rule);
        else next.set(rule, f);
      return next;
    });
  };

  const pin = async (
    version: string,
    asked: readonly string[],
    kept: readonly string[],
  ) => {
    setRun({ version, asked, pinned: kept, phase: "sending" });
    const results = await Promise.allSettled(
      asked.map((r) => guard(() => pinRule(r, app, version))),
    );
    const pinned = asked.filter((_, i) => results[i]?.status === "fulfilled");
    const failed = new Map<string, PinFailure | undefined>();
    asked.forEach((r, i) => {
      const res = results[i];
      failed.set(
        r,
        res?.status === "rejected"
          ? pinFailure(res.reason, version, false)
          : undefined,
      );
    });
    setFailed(failed);
    const held = [...kept, ...pinned];
    setRun({
      version,
      asked: [...new Set([...asked, ...kept])],
      pinned: held,
      phase: "done",
    });
    await refresh();
    const lost = asked.filter((r) => !pinned.includes(r));
    const refused = results.find(
      (res) => res.status === "rejected" && res.reason instanceof Forbidden,
    );
    if (refused?.status === "rejected")
      announceForbidden(refused.reason, announce);
    else
      announce(pinWords(version, held.length, held.length + lost.length, lost));
  };

  const undo = async (run: PinRun) => {
    setRun({ ...run, phase: "undoing" });
    const results = await Promise.allSettled(
      run.pinned.map((r) => guard(() => unpinRule(r, app))),
    );
    const still = run.pinned.filter(
      (_, i) => results[i]?.status === "rejected",
    );
    const failed = new Map<string, PinFailure | undefined>();
    run.pinned.forEach((r, i) => {
      const res = results[i];
      failed.set(
        r,
        res?.status === "rejected"
          ? pinFailure(res.reason, run.version, true)
          : undefined,
      );
    });
    setFailed(failed);
    // Done only once the states say the rules are paused again, so the
    // button never leaves in between and focus stays on it.
    await refresh();
    setRun({ ...run, pinned: still, phase: "done" });
    const removed = run.pinned.length - still.length;
    if (removed > 0)
      announce(
        `Pins removed. ${plural(removed, "rule")} ${removed === 1 ? "is" : "are"} paused again.`,
      );
  };

  const unpin = async (rule: string) => {
    setUnpinning((s) => new Set(s).add(rule));
    try {
      const state = await guard(() => unpinRule(rule, app));
      setFailed(new Map([[rule, undefined]]));
      if (pauseAt(state, app))
        announce(
          `${rule} is paused again: ${versionText(current)} still breaks it.`,
        );
    } catch (e) {
      announceForbidden(e, announce);
      setFailed(new Map([[rule, pinFailure(e, "", true)]]));
    } finally {
      setUnpinning((s) => {
        const next = new Set(s);
        next.delete(rule);
        return next;
      });
      await refresh();
      // The row loses its Unpin button: focus goes to the rules h3, as
      // when the pin buttons leave (spec §7.1).
      requestAnimationFrame(() => {
        if (document.activeElement === document.body)
          document.getElementById(heading)?.focus();
      });
    }
  };

  const retry = (rule: string) => {
    const f = failures.get(rule);
    const use = uses.find((u) => u.rule === rule);
    if (f && "undo" in f && f.undo) {
      const run = [...runs.values()].find((r) => r.pinned.includes(rule));
      if (run) void undo({ ...run, pinned: [rule] });
      else void unpin(rule);
      return;
    }
    if (use?.line.kind === "pausedHere") {
      const version = use.line.good;
      const run = runs.get(version);
      void pin(version, [rule], run?.pinned ?? []);
    }
  };

  const shown = all ? uses : uses.slice(0, ROWS_SHOWN);
  return (
    <Shell heading={heading} title={title}>
      <ul
        aria-labelledby={heading}
        className="m-0 flex list-none flex-col gap-12 p-0"
      >
        {shown.map((u) => (
          <RuleRow
            key={u.rule}
            use={u}
            held={stateOf.get(u.rule)?.held ?? 0}
            failure={failures.get(u.rule)}
            unpinning={unpinning.has(u.rule)}
            onUnpin={mayPin ? () => void unpin(u.rule) : undefined}
            onRetry={() => {
              retry(u.rule);
            }}
          />
        ))}
      </ul>
      {uses.length > ROWS_SHOWN && (
        <button
          type="button"
          aria-expanded={all}
          onClick={() => {
            setAll(!all);
          }}
          className="focus-ring self-start rounded-4 text-12-5 text-text-muted hover:text-text-primary"
        >
          {all ? "Show fewer rules" : `Show all ${count(uses.length)} rules`}
        </button>
      )}
      {mayPin && versions.length > 0 && (
        <PinArea heading={heading}>
          <div className="flex flex-wrap gap-8">
            {versions.map((v) => {
              const run = runs.get(v);
              const paused = groups.find((g) => g.version === v)?.rules ?? [];
              return (
                <PinButton
                  key={v}
                  version={v}
                  paused={paused}
                  run={run}
                  several={several}
                  failed={run?.asked.filter((r) => failures.has(r)).length ?? 0}
                  onPin={() => void pin(v, paused, run?.pinned ?? [])}
                  onUndo={() => {
                    if (run) void undo(run);
                  }}
                />
              );
            })}
          </div>
          <p className="m-0 mt-8 text-12-5 text-text-subtle">
            A pinned rule keeps running against {versionText(versions[0] ?? "")}{" "}
            until the rule changes or a new version of {app} works with it
            again.
          </p>
        </PinArea>
      )}
    </Shell>
  );
}

/** "2 of 3 rules pinned to v3.0.2. invoice-to-budget couldn't be pinned." */
export function pinWords(
  version: string,
  pinned: number,
  asked: number,
  lost: readonly string[],
): string {
  const v = versionText(version);
  if (lost.length === 0)
    return `${plural(pinned, "rule")} pinned to ${v} and running.`;
  const names = `${joinNames(lost)} couldn't be pinned.`;
  if (pinned === 0) return `No rules were pinned. ${names}`;
  return `${count(pinned)} of ${plural(asked, "rule")} pinned to ${v}. ${names}`;
}

function joinNames(names: readonly string[]): string {
  if (names.length <= 2) return names.join(" and ");
  return `${names.slice(0, -1).join(", ")} and ${names.at(-1) ?? ""}`;
}

/**
 * One pin button (spec §7.1): Pin, Pinning…, ✓ Pinned · undo and
 * Undoing… are the same element, so focus stays on it.
 */
function PinButton({
  version,
  paused,
  run,
  several,
  failed,
  onPin,
  onUndo,
}: {
  version: string;
  paused: readonly string[];
  run: PinRun | undefined;
  several: boolean;
  failed: number;
  onPin: () => void;
  onUndo: () => void;
}) {
  const v = versionText(version);
  const holds = run?.pinned.length ?? 0;
  const busy = run?.phase === "sending" || run?.phase === "undoing";
  let label: string;
  let pinned = false;
  if (run?.phase === "sending")
    label = `Pinning ${plural(run.asked.length, "rule")}…`;
  else if (run?.phase === "undoing") label = "Undoing…";
  else if (holds > 0 && paused.length === 0) {
    pinned = true;
    const of = holds + failed;
    label =
      failed > 0
        ? `✓ Pinned ${count(holds)} of ${plural(of, "rule")} to ${v} · undo`
        : `✓ Pinned to ${v} · undo`;
  } else if (several || failed > 0 || holds > 0)
    label = `Pin ${plural(paused.length, "rule")} to ${v}`;
  else
    label = paused.length === 1 ? `Pin the rule to ${v}` : `Pin rules to ${v}`;
  return (
    <button
      type="button"
      // aria-disabled, not disabled: a disabled button drops focus, and
      // focus stays on this one through every state (spec §7.1).
      aria-disabled={busy}
      aria-busy={busy}
      onClick={() => {
        if (busy) return;
        if (pinned) onUndo();
        else onPin();
      }}
      // Pinned inverts the theme's text and surface: text.on-accent on
      // text.primary is 1:1 in light (dashboard-contracts.md §7.1, named
      // in the PR).
      className={`focus-ring btn-lift h-pin rounded-9 px-14 text-13 font-semibold aria-disabled:cursor-default ${pinned || run?.phase === "undoing" ? "bg-text-primary text-bg-surface" : "bg-status-danger-fill text-text-on-accent"}`}
    >
      {label}
    </button>
  );
}

/**
 * The pin buttons and their description. When they leave while one has
 * focus (the last pin made elsewhere), focus moves to the rules h3
 * (spec §7.1).
 */
function PinArea({
  heading,
  children,
}: {
  heading: string;
  children: ReactNode;
}) {
  const area = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = area.current;
    if (!el) return;
    // Removing a focused element can blur it with no relatedTarget, so
    // only a move to another element counts as leaving.
    let focused = false;
    const track = (e: FocusEvent) => {
      if (e.type === "focusin") focused = true;
      else if (e.relatedTarget !== null) focused = false;
    };
    el.addEventListener("focusin", track);
    el.addEventListener("focusout", track);
    return () => {
      el.removeEventListener("focusin", track);
      el.removeEventListener("focusout", track);
      if (focused && !el.isConnected) document.getElementById(heading)?.focus();
    };
  }, [heading]);
  return (
    <div ref={area} className="mt-4">
      {children}
    </div>
  );
}

function Shell({
  heading,
  title,
  busy = false,
  children,
}: {
  heading: string;
  title: string;
  busy?: boolean;
  children?: ReactNode;
}) {
  return (
    <div
      aria-busy={busy || undefined}
      className="flex flex-col gap-12 border-t border-border-row px-20 pt-18 pb-20"
    >
      <h3
        id={heading}
        tabIndex={-1}
        className="m-0 text-14 font-medium outline-none"
      >
        {title}
      </h3>
      {children}
    </div>
  );
}

/** How a rule's state reads (spec §7). */
function stateText(
  use: RuleUse,
  held: number,
): { dot: string; text: string; tone: string } {
  const line = use.line;
  switch (line.kind) {
    case "pausedHere":
      return {
        dot: "bg-status-danger",
        text: `paused automatically${held > 0 ? ` · ${count(held)} held` : ""}`,
        tone: "text-status-danger",
      };
    case "pinnedHere":
      return line.running
        ? {
            dot: "bg-accent-fg",
            text: `pinned to ${versionText(line.version)} · running`,
            tone: "text-text-muted",
          }
        : {
            dot: "bg-status-danger",
            text: `pinned to ${versionText(line.version)} · paused`,
            tone: "text-text-muted",
          };
    case "manual":
      return {
        dot: "bg-text-subtle",
        text: "paused by hand",
        tone: "text-text-muted",
      };
    case "pausedElsewhere":
      return { dot: "bg-status-danger", text: "", tone: "text-text-muted" };
    case "affected":
      return {
        dot: "bg-status-warning",
        text: "running · uses a breaking change",
        tone: "text-status-warning",
      };
    case "compatible":
      return {
        dot: "bg-accent-fg",
        text: "compatible",
        tone: "text-text-muted",
      };
  }
}

function RuleRow({
  use,
  held,
  failure,
  unpinning,
  onUnpin,
  onRetry,
}: {
  use: RuleUse;
  held: number;
  failure: PinFailure | undefined;
  unpinning: boolean;
  /** Undefined for a viewer: there is no Unpin. */
  onUnpin: (() => void) | undefined;
  onRetry: () => void;
}) {
  const s = stateText(use, held);
  return (
    <li className="overflow-hidden rounded-10 border border-border-default">
      <div className="flex items-center gap-12 px-12 py-10">
        <span
          aria-hidden="true"
          className={`size-dot shrink-0 rounded-circle ${s.dot}`}
        />
        <span className="min-w-0 flex-1">
          <Link
            to="/rules/$id"
            params={{ id: use.rule }}
            className="focus-ring block truncate rounded-2 font-mono text-12-5 text-text-primary no-underline hover:underline"
          >
            {use.rule}
          </Link>
          {use.fields.length > 0 && (
            <span className="mt-2 flex flex-wrap gap-4 text-12 text-text-subtle">
              uses{" "}
              <MoreList
                items={use.fields}
                separator=", "
                shown={FIELDS_SHOWN}
                label={(f) => f}
                render={(f) => (
                  <span key={f} className="font-mono">
                    {f}
                  </span>
                )}
              />
            </span>
          )}
        </span>
        <span
          className={`flex shrink-0 items-center gap-8 text-right text-12 ${s.tone}`}
        >
          {use.line.kind === "pausedElsewhere" ? (
            <span>
              paused by{" "}
              <Link
                to="/contracts/$app"
                params={{ app: use.line.app }}
                className="focus-ring rounded-2 text-text-muted underline underline-offset-3 hover:text-text-primary"
              >
                {use.line.app}
              </Link>
              &apos;s contract
            </span>
          ) : (
            <span>{s.text}</span>
          )}
          {use.line.kind === "pinnedHere" && onUnpin !== undefined && (
            <button
              type="button"
              aria-disabled={unpinning}
              onClick={() => {
                if (!unpinning) onUnpin();
              }}
              className="focus-ring h-unpin rounded-4 px-4 text-12 text-text-muted hover:text-text-primary aria-disabled:cursor-default"
            >
              {unpinning ? "Unpinning…" : "Unpin"}
            </button>
          )}
        </span>
      </div>
      {failure && (
        <Callout failure={failure} rule={use.rule} onRetry={onRetry} />
      )}
    </li>
  );
}

/** A pin's failure under its rule (spec §7.1). */
function Callout({
  failure,
  rule,
  onRetry,
}: {
  failure: PinFailure;
  rule: string;
  onRetry: () => void;
}) {
  const box =
    "flex flex-col gap-6 border-t border-status-danger/40 bg-bg-danger-subtle px-12 py-10 text-12-5";
  switch (failure.kind) {
    case "forbidden":
      return (
        <div className={box}>
          <p className="m-0 text-status-danger">{failure.words}</p>
        </div>
      );
    case "incompatible":
      return (
        <div className={box}>
          <p className="m-0 text-status-danger">
            Couldn&apos;t pin: {versionText(failure.version)} doesn&apos;t fit
            this rule either.
          </p>
          {failure.problems.length > 0 && (
            <ul className="m-0 flex list-none flex-col gap-2 p-0 font-mono text-12">
              {failure.problems.map((p, i) => (
                <li key={i} className="text-text-secondary">
                  {p.message} <span className="text-text-subtle">{p.at}</span>
                </li>
              ))}
            </ul>
          )}
          <Link
            to="/rules/$id"
            params={{ id: rule }}
            className="focus-ring self-start rounded-2 text-accent-fg no-underline hover:text-accent-hover"
          >
            Open the rule →
          </Link>
        </div>
      );
    case "removed":
      return (
        <div className={box}>
          <p className="m-0 text-status-danger">
            {rule} was removed, so it wasn&apos;t pinned.
          </p>
        </div>
      );
    case "problem":
    case "network":
      return (
        <div className={box}>
          <div className="flex flex-wrap items-center gap-12">
            <p className="m-0 text-status-danger">
              {failure.kind === "network"
                ? "Couldn't reach the hub."
                : failure.undo
                  ? `Couldn't undo the pin: ${failure.title}.`
                  : `Couldn't pin: ${failure.title}.`}
            </p>
            <RetryButton onClick={onRetry} />
          </div>
        </div>
      );
  }
}

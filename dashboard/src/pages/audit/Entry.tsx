import type { AuditEntry } from "@koopla/spec/types";
import { Link } from "@tanstack/react-router";
import { useId, useState, type ReactNode } from "react";
import { ApiError } from "../../api/errors.js";
import { count } from "../../features/apps/format.js";
import { useReplay } from "../../features/events/useReplay.js";
import type { Announce } from "../../features/pairing/announce.js";
import { hoursMinutes } from "../../ui/time.js";
import {
  appFilterName,
  describe,
  failedLines,
  initials,
  kindFilterName,
  replayResult,
  type DetailLine,
  type Part,
  type TextLine,
} from "./describe.js";
import { CopyButton } from "../../ui/CopyButton.js";
import { fullTime } from "./time.js";

/** Details show this many lines of one key before "Show all" (spec §3). */
export const LINES_SHOWN = 10;

const AVATAR = {
  operator: "rounded-circle bg-border-control text-text-primary",
  member: "rounded-circle bg-border-control text-text-primary",
  app: "rounded-7 bg-accent-default/22 text-accent-fg",
  hub: "rounded-7 bg-bg-control text-text-muted",
  link: "rounded-7 border border-border-control text-text-secondary",
} as const;

/**
 * One entry of the log (Audit.dc.html, spec §2): the time, the avatar, who
 * and the sentence, the kind's tag, which filters by kind, and Details.
 */
export function Entry({
  entry,
  open,
  onToggle,
  onKind,
  onApp,
  announce,
  delay,
}: {
  entry: AuditEntry;
  open: boolean;
  onToggle: () => void;
  onKind: (kind: string) => void;
  onApp: (app: string) => void;
  announce: Announce;
  /** Rises in after this many ms; undefined, it doesn't animate (§2). */
  delay: number | undefined;
}) {
  const said = describe(entry);
  const ids = { sentence: useId(), details: useId() };
  const at = Date.parse(entry.at);
  const danger = said.tone === "danger";
  return (
    <li
      className={`px-16 ${delay === undefined ? "" : "animate-entry motion-reduce:animate-none"}`}
      style={
        delay === undefined
          ? undefined
          : { animationDelay: `${String(delay)}ms` }
      }
    >
      <div className="flex items-start gap-14 border-t border-border-divider py-12">
        <time
          dateTime={entry.at}
          title={Number.isNaN(at) ? entry.at : fullTime(at)}
          className="w-40 shrink-0 pt-6 font-mono text-12 text-text-subtle tabular-nums"
        >
          {Number.isNaN(at) ? "" : hoursMinutes(at)}
          <span className="name-comma">, </span>
        </time>
        <span
          aria-hidden="true"
          className={`flex size-28 shrink-0 items-center justify-center text-11 font-semibold ${AVATAR[entry.actor]}`}
        >
          {initials(entry)}
        </span>
        <div className="min-w-0 flex-1">
          <p
            id={ids.sentence}
            className="m-0 text-13-5 leading-150 wrap-anywhere text-text-secondary"
          >
            <span className="font-medium text-text-primary">
              {said.actorLabel === undefined ? "" : `${said.actorLabel} `}
              <bdi>{said.actor}</bdi>
            </span>{" "}
            <Parts parts={said.sentence} />
            <span className="name-comma">, </span>
          </p>
          <div className="mt-6 flex flex-wrap items-center gap-10">
            <button
              type="button"
              aria-label={kindFilterName(entry.kind)}
              onClick={() => {
                onKind(entry.kind);
              }}
              className={`focus-ring inline-flex items-center rounded-5 border px-7 font-mono text-11 ${danger ? "border-status-danger/55 text-status-danger hover:border-status-danger" : "border-border-tag text-text-muted hover:border-border-hover"}`}
            >
              {entry.kind}
            </button>
            <button
              type="button"
              aria-expanded={open}
              aria-controls={ids.details}
              aria-describedby={ids.sentence}
              onClick={onToggle}
              className="focus-ring rounded-4 text-12 text-text-muted hover:text-text-primary"
            >
              {open ? "Hide details" : "Details"}
            </button>
          </div>
          {open && (
            <div
              id={ids.details}
              className="mt-10 animate-details rounded-9 border border-border-row bg-bg-canvas px-12 py-10 font-mono text-12 leading-175 motion-reduce:animate-none"
            >
              <Lines lines={said.details} onApp={onApp} announce={announce} />
            </div>
          )}
        </div>
      </div>
    </li>
  );
}

/** A sentence's or a value's parts, ids in <bdi> (spec §3). */
function Parts({ parts }: { parts: readonly Part[] }) {
  return parts.map((p, i) => {
    const tone =
      p.tone === "accent"
        ? "text-accent-fg"
        : p.tone === "secondary"
          ? "text-text-secondary"
          : undefined;
    const text: ReactNode = p.id ? <bdi>{p.text}</bdi> : p.text;
    if (p.event !== undefined)
      return (
        <Link
          key={i}
          to="/events"
          search={{ event: p.event }}
          className="focus-ring rounded-4 text-text-secondary underline decoration-dotted underline-offset-2 hover:text-text-primary hover:decoration-solid"
        >
          {text}
        </Link>
      );
    return tone === undefined ? (
      <span key={i}>{text}</span>
    ) : (
      <span key={i} className={tone}>
        {text}
      </span>
    );
  });
}

/** A run of lines that share a key, folded after LINES_SHOWN. */
type Group =
  | { kind: "text"; key: string; lines: TextLine[] }
  | Exclude<DetailLine, TextLine>;

function groups(lines: readonly DetailLine[]): Group[] {
  const out: Group[] = [];
  for (const l of lines) {
    const last = out.at(-1);
    if (l.kind !== "text") out.push(l);
    else if (last?.kind === "text" && last.key === l.key) last.lines.push(l);
    else out.push({ kind: "text", key: l.key, lines: [l] });
  }
  return out;
}

function Lines({
  lines,
  onApp,
  announce,
}: {
  lines: readonly DetailLine[];
  onApp: (app: string) => void;
  announce: Announce;
}) {
  return groups(lines).map((g, i) => {
    if (g.kind === "apps")
      return (
        <Line key={i} name="apps">
          <span className="flex flex-wrap gap-x-12">
            {g.apps.map((app) => (
              <button
                key={app}
                type="button"
                aria-label={appFilterName(app)}
                onClick={() => {
                  onApp(app);
                }}
                className="focus-ring min-h-24 rounded-4 text-left wrap-anywhere text-text-secondary underline decoration-dotted underline-offset-2 hover:decoration-solid"
              >
                <bdi>{app}</bdi>
              </button>
            ))}
          </span>
        </Line>
      );
    if (g.kind === "replay") return <ReplayLines key={i} replay={g.replay} />;
    if (g.kind === "hash")
      return (
        <Line key={i} name="hash">
          <span className="flex flex-wrap items-center gap-8">
            <span title={g.hash}>{`${g.hash.slice(0, 12)}…`}</span>
            <CopyButton text={g.hash} label="Copy hash" announce={announce} />
          </span>
        </Line>
      );
    return <TextGroup key={i} lines={g.lines} />;
  });
}

const RESULT_TONE = {
  accent: "text-accent-fg",
  danger: "text-status-danger",
  secondary: "text-text-secondary",
} as const;

/**
 * A replay's result and the calls that failed again (spec §3.14), read when
 * Details opens and again on activity while calls run.
 */
function ReplayLines({ replay }: { replay: string }) {
  const query = useReplay(replay);
  if (query.data === undefined) {
    if (query.isError) {
      const gone =
        query.error instanceof ApiError &&
        query.error.problem?.code === "replay_not_found";
      return (
        <Line name="result">
          <span className="flex flex-wrap items-center gap-8 text-text-muted">
            {gone ? "not on this hub" : "couldn't load"}
            {!gone && (
              <button
                type="button"
                onClick={() => void query.refetch()}
                className="focus-ring min-h-24 rounded-4 font-sans text-12 text-text-muted underline decoration-dotted underline-offset-2 hover:text-text-primary hover:decoration-solid"
              >
                Retry
              </button>
            )}
          </span>
        </Line>
      );
    }
    return (
      <Line name="result">
        <span className="text-text-subtle">checking…</span>
      </Line>
    );
  }
  const result = replayResult(query.data);
  const failed = failedLines(query.data);
  return (
    <>
      <Line name="result">
        <span className={RESULT_TONE[result.tone]}>{result.text}</span>
      </Line>
      {failed.length > 0 && <TextGroup lines={failed} />}
    </>
  );
}

function TextGroup({ lines }: { lines: readonly TextLine[] }) {
  const [all, setAll] = useState(false);
  const shown = all ? lines : lines.slice(0, LINES_SHOWN);
  return (
    <>
      {shown.map((l, i) => (
        <Line key={i} name={l.key} again={i > 0} danger={l.danger === true}>
          <Parts parts={l.parts} />
        </Line>
      ))}
      {!all && lines.length > LINES_SHOWN && (
        <Line name="">
          <button
            type="button"
            onClick={() => {
              setAll(true);
            }}
            className="focus-ring min-h-24 rounded-4 font-sans text-12 text-text-muted underline decoration-dotted underline-offset-2 hover:text-text-primary hover:decoration-solid"
          >
            Show all {count(lines.length)}
          </button>
        </Line>
      )}
    </>
  );
}

/**
 * One Details line. A key's later lines leave it blank, as the board's
 * breaking lines do, and keep it for screen readers.
 */
function Line({
  name,
  again = false,
  danger = false,
  children,
}: {
  name: string;
  again?: boolean;
  danger?: boolean;
  children: ReactNode;
}) {
  return (
    <div className="flex gap-12">
      <span className="min-w-detail-key shrink-0 text-text-subtle">
        {again ? <span className="sr-only">{name}</span> : name}
      </span>
      <span
        className={`min-w-0 whitespace-pre-wrap wrap-anywhere ${danger ? "text-status-danger" : "text-text-secondary"}`}
      >
        {children}
      </span>
    </div>
  );
}

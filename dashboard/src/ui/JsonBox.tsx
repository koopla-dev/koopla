// The Events JSON box (BORG-405 spec §5), which the Rules page's Test run
// shares (dashboard-rules.md §8).
import { useEffect, useRef, useState, type ReactNode } from "react";

/** Says something in the page's polite live region. */
type Announce = (text: string) => void;

/** Over this size, a box shows its first lines until asked (spec §5). */
export const LARGE_BYTES = 200_000;
/** The lines a large box shows first. */
export const LARGE_LINES = 500;

/** "1.2 MB", "340 KB". */
export function size(bytes: number): string {
  if (bytes >= 1_000_000) return `${(bytes / 1_000_000).toFixed(1)} MB`;
  return `${String(Math.round(bytes / 1_000))} KB`;
}

/**
 * A JSON value, formatted from the parsed value (ADR-0015 §11), in the
 * board's colours: keys text.primary, strings accent.fg, other values
 * text.secondary, punctuation text.subtle.
 */
export function JsonBox({
  value,
  label,
  name = `${label}, JSON`,
  copyLabel,
  announce,
  note,
}: {
  value: unknown;
  /** "Payload", "Input sent" or "Response": the box's heading. */
  label: string;
  /** A line under the heading, such as how a replay mapped the input. */
  note?: ReactNode;
  /**
   * The box's accessible name, "Payload, JSON" unless set. A box the detail
   * can show more than once names its call, so each region's name is unique.
   */
  name?: string;
  /** "Copy payload", "Copy input" or "Copy response". */
  copyLabel: string;
  announce: Announce;
}) {
  const text = JSON.stringify(value, null, 2);
  const lines = text.split("\n");
  const large = text.length > LARGE_BYTES;
  const [all, setAll] = useState(false);
  const shown = large && !all ? lines.slice(0, LARGE_LINES) : lines;
  return (
    <div>
      <div className="mb-8 flex items-center justify-between">
        <p className="m-0 text-12 text-text-subtle">{label}</p>
        <CopyText text={text} label={copyLabel} announce={announce} />
      </div>
      {note !== undefined && (
        <p className="m-0 mb-8 text-12 text-text-subtle">{note}</p>
      )}
      <div
        // A keyboard can scroll the box sideways (spec §5).
        // eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- a scrollable region must be focusable (WCAG 2.1.1)
        tabIndex={0}
        role="region"
        aria-label={name}
        className="focus-ring overflow-x-auto rounded-10 border border-border-row bg-bg-canvas px-14 py-12 font-mono text-12 leading-170 whitespace-pre"
      >
        {shown.map((line, i) => (
          <div key={i}>{colour(line)}</div>
        ))}
      </div>
      {large && !all && (
        <button
          type="button"
          onClick={() => {
            setAll(true);
          }}
          className="focus-ring mt-8 h-compact rounded-8 border border-border-control px-12 text-12 text-text-secondary hover:border-border-hover hover:text-text-primary"
        >
          Show all {size(text.length)}
        </button>
      )}
    </div>
  );
}

/** A copy button that says "Copied" in accent.fg for 1.4 s (spec §5). */
export function CopyText({
  text,
  label,
  announce,
}: {
  text: string;
  label: string;
  announce: Announce;
}) {
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(
    () => () => {
      clearTimeout(timer.current);
    },
    [],
  );
  return (
    <button
      type="button"
      aria-label={label}
      onClick={() => {
        void navigator.clipboard.writeText(text).then(() => {
          setCopied(true);
          announce("Copied");
          clearTimeout(timer.current);
          timer.current = setTimeout(() => {
            setCopied(false);
          }, 1_400);
        });
      }}
      className={`focus-ring h-24 rounded-4 px-4 font-mono text-12 ${copied ? "text-accent-fg" : "text-text-muted hover:text-text-primary"}`}
    >
      {copied ? "Copied" : "Copy"}
    </button>
  );
}

const TOKEN =
  /("(?:[^"\\]|\\.)*")(\s*:)?|(-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?|true|false|null)|([{}[\],:])/g;

/** One formatted line, coloured token by token. */
function colour(line: string): ReactNode[] {
  const out: ReactNode[] = [];
  let at = 0;
  for (const m of line.matchAll(TOKEN)) {
    const i = m.index;
    if (i > at) out.push(line.slice(at, i));
    const [whole, str, colon, literal, punct] = m;
    if (str !== undefined && colon !== undefined) {
      out.push(
        <span key={i} className="text-text-primary">
          {str}
        </span>,
        <span key={`${String(i)}:`} className="text-text-subtle">
          {colon}
        </span>,
      );
    } else if (str !== undefined) {
      out.push(
        <span key={i} className="text-accent-fg">
          {str}
        </span>,
      );
    } else if (literal !== undefined) {
      out.push(
        <span key={i} className="text-text-secondary">
          {literal}
        </span>,
      );
    } else if (punct !== undefined) {
      out.push(
        <span key={i} className="text-text-subtle">
          {punct}
        </span>,
      );
    }
    at = i + whole.length;
  }
  if (at < line.length) out.push(line.slice(at));
  return out;
}

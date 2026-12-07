import type { Pill, PillTone } from "./wording.js";

/** Each status's text and border colours (spec §1). */
const TONES: Record<PillTone, string> = {
  delivered: "text-accent-fg border-accent-fg/40",
  retrying: "text-text-secondary border-border-hover",
  pending: "text-text-muted border-border-control",
  paused: "text-text-muted border-border-hover",
  unmatched: "text-text-subtle border-border-control",
  failed: "text-status-danger border-status-danger/66",
};

/**
 * A status pill: mono 11.5px on the Events list and Live events, 12px on
 * the Event stream. The glyph is hidden; the row's or the line's name
 * carries the spoken words, so the pill itself is hidden too.
 */
export function StatusPill({
  pill,
  size = "text-11-5",
}: {
  pill: Pill;
  size?: "text-11-5" | "text-12";
}) {
  return (
    <span
      aria-hidden="true"
      title={pill.spoken}
      className={`inline-block max-w-full truncate rounded-6 border px-8 py-3 font-mono whitespace-nowrap ${size} ${TONES[pill.tone]}`}
    >
      {pill.glyph} {pill.text}
    </span>
  );
}

/** The colour of a timeline dot or a sub line, by a pill's tone. */
export const TONE_TEXT: Record<PillTone, string> = {
  delivered: "text-accent-fg",
  retrying: "text-text-secondary",
  pending: "text-text-muted",
  paused: "text-text-muted",
  unmatched: "text-text-subtle",
  failed: "text-status-danger",
};

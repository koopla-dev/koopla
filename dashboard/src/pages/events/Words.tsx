import type { Words } from "../../features/events/replay.js";

/**
 * Replay words with their strong runs, an action or a rule id, in
 * text.primary weight 600 and <bdi>. mono sets the first, a skip note's
 * action, in mono (spec §12.5).
 */
export function WordsOf({
  words,
  mono = false,
}: {
  words: readonly Words[];
  mono?: boolean;
}) {
  return words.map((x, i) =>
    x.strong ? (
      <span
        key={i}
        className={`font-semibold text-text-primary ${mono && i === 0 ? "font-mono" : ""}`}
      >
        <bdi>{x.text}</bdi>
      </span>
    ) : (
      <span key={i}>{x.text}</span>
    ),
  );
}

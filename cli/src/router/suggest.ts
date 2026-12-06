// Did you mean: the single closest candidate, or none (ADR-0006 §4).

export const MAX_DISTANCE = 2;

/** Optimal string alignment distance: edits, with swaps of neighbours. */
export function distance(a: string, b: string): number {
  const rows = a.length + 1;
  const cols = b.length + 1;
  const d: number[][] = Array.from({ length: rows }, (_, i) =>
    Array.from({ length: cols }, (_, j) => (i === 0 ? j : j === 0 ? i : 0)),
  );
  const at = (i: number, j: number): number => d[i]?.[j] ?? 0;
  for (let i = 1; i < rows; i++) {
    for (let j = 1; j < cols; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let best = Math.min(
        at(i - 1, j) + 1,
        at(i, j - 1) + 1,
        at(i - 1, j - 1) + cost,
      );
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        best = Math.min(best, at(i - 2, j - 2) + 1);
      }
      const row = d[i];
      if (row) row[j] = best;
    }
  }
  return at(a.length, b.length);
}

/**
 * The closest candidate at a distance of 2 or less, or one that differs only
 * by a plural "s". Ties go to the earlier candidate.
 */
export function closest(
  input: string,
  candidates: readonly string[],
): string | undefined {
  let best: { candidate: string; distance: number } | undefined;
  for (const candidate of candidates) {
    const plural = `${input}s` === candidate || `${candidate}s` === input;
    const d = plural ? 1 : distance(input, candidate);
    if (d <= MAX_DISTANCE && (best === undefined || d < best.distance)) {
      best = { candidate, distance: d };
    }
  }
  return best?.candidate;
}

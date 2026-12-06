/** A series as a line, oldest first (Dashboard.dc.html, AppsTable.dc.html). */
interface SparklineProps {
  counts: readonly number[];
  /** A stroke utility, such as stroke-accent-fg. */
  stroke: string;
  /** The SVG's box: width and height utilities. */
  className: string;
  /** The viewBox's size. */
  width: number;
  height: number;
  strokeWidth?: number;
}

/**
 * Points for counts in a box, with the line kept 2 units inside it. All zero,
 * or no counts, draws a flat line along the bottom.
 */
export function sparkPoints(
  counts: readonly number[],
  width: number,
  height: number,
): string {
  const n = counts.length;
  if (n === 0)
    return `0,${String(height - 2)} ${String(width)},${String(height - 2)}`;
  const max = Math.max(...counts);
  const step = n === 1 ? width : width / (n - 1);
  return counts
    .map((c, i) => {
      const x = n === 1 ? (i === 0 ? 0 : width) : i * step;
      const y = max === 0 ? height - 2 : height - 2 - (c / max) * (height - 4);
      return `${round(x)},${round(y)}`;
    })
    .join(" ");
}

const round = (v: number) => String(Math.round(v * 10) / 10);

/** Decoration only: the text beside it says the same (spec §6). */
export function Sparkline({
  counts,
  stroke,
  className,
  width,
  height,
  strokeWidth = 1.5,
}: SparklineProps) {
  return (
    <svg
      viewBox={`0 0 ${String(width)} ${String(height)}`}
      preserveAspectRatio="none"
      aria-hidden="true"
      className={`block ${className}`}
    >
      <polyline
        points={sparkPoints(counts, width, height)}
        className={`fill-none ${stroke}`}
        strokeWidth={strokeWidth}
        strokeLinejoin="round"
        vectorEffect="non-scaling-stroke"
      />
    </svg>
  );
}

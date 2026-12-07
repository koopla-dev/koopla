import type { EventStats } from "@koopla/spec/types";
import { useState } from "react";
import type { EventRange } from "../../api/queries.js";
import { count, plural } from "../../features/apps/format.js";
import { Icon } from "../../ui/Icon.js";
import { hoursMinutes, hoursMinutesSeconds } from "../../ui/time.js";

/** Each range's words (Events.dc.html RANGES, spec §2). */
export const RANGE: Record<
  EventRange,
  { name: string; bucket: string; start: string; mid: string; buckets: number }
> = {
  "15m": {
    name: "the last 15 min",
    bucket: "15 seconds",
    start: "15 min ago",
    mid: "7 min ago",
    buckets: 60,
  },
  "1h": {
    name: "the last hour",
    bucket: "minute",
    start: "60 min ago",
    mid: "30 min ago",
    buckets: 60,
  },
  "24h": {
    name: "the last 24 h",
    bucket: "24 minutes",
    start: "24 h ago",
    mid: "12 h ago",
    buckets: 60,
  },
  "7d": {
    name: "the last 7 days",
    bucket: "3 hours",
    start: "7 days ago",
    mid: "3.5 days ago",
    buckets: 56,
  },
};

const pct = (n: number) => `${String(Math.round(n * 1000) / 10)}%`;

/**
 * Events per bucket (Events.dc.html chart, spec §2): delivered at the
 * bottom, then the bucket's other events, then failed on top.
 */
export function Chart({
  range,
  stats,
  error,
  onRetry,
}: {
  range: EventRange;
  stats: EventStats | undefined;
  error: boolean;
  onRetry: () => void;
}) {
  const words = RANGE[range];
  // grow runs once, when the first stats arrive.
  const [grown, setGrown] = useState(false);
  const [firstAt, setFirstAt] = useState<string | undefined>(undefined);
  if (stats && firstAt === undefined) setFirstAt(stats.at);
  if (stats && firstAt !== undefined && stats.at !== firstAt && !grown)
    setGrown(true);

  const buckets =
    stats?.buckets ??
    Array.from({ length: words.buckets }, () => ({
      events: 0,
      delivered: 0,
      failed: 0,
    }));
  const max = Math.max(1, ...buckets.map((b) => b.events));
  const others = buckets.some((b) => b.events - b.delivered - b.failed > 0);
  const label =
    stats === undefined
      ? `Events per ${words.bucket} over ${words.name}`
      : `Events per ${words.bucket} over ${words.name}: ${plural(stats.events, "event")}, ${count(stats.failed)} failed`;
  const at = stats ? Date.parse(stats.at) : 0;
  const seconds = stats?.bucketSeconds ?? 60;

  return (
    <section
      aria-label="Events chart"
      className="rounded-16 border border-border-default bg-bg-surface px-18 pt-16 pb-12"
    >
      <div className="flex flex-wrap justify-between gap-12 text-12 text-text-muted">
        <span>Events per {words.bucket}</span>
        <span className="flex gap-14">
          <Legend className="bg-accent-fg">delivered</Legend>
          {others && <Legend className="bg-border-hover">other</Legend>}
          <Legend className="bg-status-danger">failed</Legend>
        </span>
      </div>
      {error ? (
        <div className="mt-12 flex h-chart flex-col items-start justify-center gap-8">
          <p className="m-0 text-13 text-text-muted">
            Couldn't load the chart.
          </p>
          <button
            type="button"
            onClick={onRetry}
            className="focus-ring flex h-control items-center gap-6 rounded-8 border border-border-control px-12 text-12 text-text-secondary hover:border-border-hover hover:text-text-primary"
          >
            <Icon name="retry" size={13} stroke={2} />
            Retry
          </button>
        </div>
      ) : (
        <div
          role="img"
          aria-label={label}
          className="mt-12 flex h-chart items-end gap-3"
        >
          {buckets.map((b, i) => {
            const other = Math.max(0, b.events - b.delivered - b.failed);
            const start = at - (buckets.length - i) * seconds * 1000;
            const newest = i === buckets.length - 1;
            return (
              <div
                key={i}
                title={`${bucketTime(start, seconds)} · ${plural(b.events, "event")}, ${count(b.failed)} failed`}
                className={`flex h-full flex-1 origin-bottom flex-col justify-end ${stats && !grown ? "animate-grow motion-reduce:animate-none" : ""}`}
              >
                {b.events === 0 ? (
                  <div className="h-chart-baseline rounded-1 bg-border-divider" />
                ) : (
                  <>
                    <Segment
                      share={b.failed / max}
                      className="rounded-t-2 bg-status-danger"
                    />
                    <Segment
                      share={other / max}
                      className={`bg-border-hover ${b.failed === 0 ? "rounded-t-2" : ""}`}
                    />
                    <Segment
                      share={b.delivered / max}
                      className={`${newest ? "bg-accent-fg" : "bg-accent-fg/B3"} ${b.failed + other === 0 ? "rounded-t-2" : ""}`}
                    />
                  </>
                )}
              </div>
            );
          })}
        </div>
      )}
      <div
        aria-hidden="true"
        className="mt-8 flex justify-between font-mono text-11 text-text-subtle"
      >
        <span>{words.start}</span>
        <span>{words.mid}</span>
        <span>now</span>
      </div>
    </section>
  );
}

function Segment({ share, className }: { share: number; className: string }) {
  if (share <= 0) return null;
  return (
    <div className={`bar-ease ${className}`} style={{ height: pct(share) }} />
  );
}

function Legend({
  className,
  children,
}: {
  className: string;
  children: string;
}) {
  return (
    <span className="flex items-center gap-6">
      <span
        aria-hidden="true"
        className={`size-legend rounded-2 ${className}`}
      />
      {children}
    </span>
  );
}

/** A bucket's start, as its bar's title says it. */
function bucketTime(ms: number, seconds: number): string {
  if (seconds < 60) return hoursMinutesSeconds(ms);
  if (seconds >= 3600) {
    const day = new Intl.DateTimeFormat("en-US", {
      month: "short",
      day: "numeric",
    }).format(ms);
    return `${day}, ${hoursMinutes(ms)}`;
  }
  return hoursMinutes(ms);
}

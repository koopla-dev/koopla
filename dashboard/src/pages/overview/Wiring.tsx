import type { CSSProperties } from "react";
import { isFailing, MARK, shortText } from "../../features/apps/health.js";
import type { AppView } from "../../features/apps/view.js";
import { Logo } from "../../ui/Logo.js";
import { StatusMark } from "../../ui/StatusMark.js";

interface WiringProps {
  /** 1 to 8 apps, problems first. */
  views: readonly AppView[];
  selected: string | undefined;
  onSelect: (id: string) => void;
  hub: string;
  now: number;
}

/** The canvas's two columns and row step (Dashboard.dc.html, spec §2a). */
const VIEW = { width: 720, height: 360 } as const;
const COLUMN_X = { left: 100, right: 620 } as const;
const ROW_STEP = 87;
const MIDDLE_Y = 180;

interface Placed {
  view: AppView;
  side: "left" | "right";
  /** Its index on its side, top to bottom. */
  k: number;
  y: number;
}

/**
 * Deals apps, problems first, alternately left and right, and centres each
 * side: y = 180 + (k − (n−1)/2) × 87 (spec §2a).
 */
export function placeChips(views: readonly AppView[]): Placed[] {
  const left = views.filter((_, i) => i % 2 === 0);
  const right = views.filter((_, i) => i % 2 === 1);
  const place = (side: Placed["side"], list: readonly AppView[]) =>
    list.map((view, k) => ({
      view,
      side,
      k,
      y: MIDDLE_Y + (k - (list.length - 1) / 2) * ROW_STEP,
    }));
  return [...place("left", left), ...place("right", right)];
}

function wirePath({ side, y }: Placed): string {
  return side === "left"
    ? `M172 ${String(y)} C 250 ${String(y)}, 240 180, 313 180`
    : `M407 180 C 480 180, 470 ${String(y)}, 548 ${String(y)}`;
}

/**
 * A wire flows while the app's contract or calls are failing, or it had a
 * call in the last minute.
 */
function flows(view: AppView, now: number): boolean {
  if (isFailing(view.health)) return true;
  if (view.health.state !== "healthy") return false;
  const last = view.traffic?.lastCallAt;
  return last != null && now - Date.parse(last) < 60_000;
}

const pct = (v: number, of: number) => `${String((v / of) * 100)}%`;

/**
 * Live wiring for 2–8 apps (Dashboard.dc.html, spec §2a): chips around the
 * hub, each a toggle that picks the app panel's app. Under 560px the chips
 * stack as a plain list without wires.
 */
export function Wiring({ views, selected, onSelect, hub, now }: WiringProps) {
  const placed = placeChips(views);
  const chipName = (v: AppView) =>
    `${v.id}, ${shortText(v.health, v.app.transport.kind, "label")}`;
  return (
    <div className="wire-host">
      <div className="relative hidden aspect-wiring rounded-12 bg-bg-inset wire-dots wire-wide:block">
        <svg
          viewBox={`0 0 ${String(VIEW.width)} ${String(VIEW.height)}`}
          aria-hidden="true"
          className="absolute inset-0 size-full"
        >
          {placed.map((p) => (
            <path
              key={`base-${p.view.id}`}
              d={wirePath(p)}
              fill="none"
              strokeWidth={1.5}
              strokeDasharray={
                p.view.health.state === "offline" ? "4 5" : undefined
              }
              className="stroke-border-control"
            />
          ))}
          {placed.map((p) =>
            flows(p.view, now) ? (
              <path
                key={`flow-${p.view.id}`}
                d={wirePath(p)}
                className={`wire-flow ${isFailing(p.view.health) ? "stroke-status-danger" : "stroke-accent-fg"}`}
                style={flowTiming(p, p.view.id === selected)}
              />
            ) : null,
          )}
        </svg>
        <HubTile hub={hub} />
        {/* Tab order: the left column top to bottom, then the right. */}
        <div role="group" aria-label="Apps">
          {placed.map((p) => {
            const v = p.view;
            const isSelected = v.id === selected;
            const failing = isFailing(v.health);
            const border = isSelected
              ? failing
                ? "border-status-danger"
                : "border-accent-fg"
              : v.health.state === "offline"
                ? "border-dashed border-border-hover"
                : "border-border-control";
            return (
              <button
                key={v.id}
                type="button"
                aria-pressed={isSelected}
                aria-label={chipName(v)}
                title={v.id}
                onClick={() => {
                  onSelect(v.id);
                }}
                style={{
                  left: pct(COLUMN_X[p.side], VIEW.width),
                  top: pct(p.y, VIEW.height),
                }}
                className={`focus-ring flex wire-node items-center wire-chip border text-left text-text-primary transition-colors duration-250 hover:border-border-hover ${isSelected ? "bg-bg-hover" : "bg-bg-raised"} ${border}`}
              >
                <StatusMark tone={MARK[v.health.state]} size="wire-chip-dot" />
                <span className="flex min-w-0 flex-col gap-2">
                  <span className="truncate wire-chip-name font-semibold">
                    {v.id}
                  </span>{" "}
                  <span
                    className={`font-mono wire-chip-sub whitespace-nowrap ${failing ? "text-status-danger" : "text-text-muted"}`}
                  >
                    {shortText(v.health, v.app.transport.kind, "chip")}
                  </span>
                </span>
              </button>
            );
          })}
        </div>
      </div>
      <ul
        aria-label="Apps"
        className="m-0 flex list-none flex-col gap-6 p-0 wire-wide:hidden"
      >
        {views.map((v) => (
          <li key={v.id}>
            <button
              type="button"
              aria-pressed={v.id === selected}
              aria-label={chipName(v)}
              onClick={() => {
                onSelect(v.id);
              }}
              className={`focus-ring flex w-full items-center gap-10 rounded-10 border px-12 py-10 text-left ${v.id === selected ? "border-accent-fg bg-bg-hover" : "border-border-control bg-bg-raised"}`}
            >
              <StatusMark tone={MARK[v.health.state]} />
              <span className="min-w-0 flex-1 truncate text-13 font-semibold">
                {v.id}
              </span>{" "}
              <span
                className={`shrink-0 font-mono text-12 whitespace-nowrap ${isFailing(v.health) ? "text-status-danger" : "text-text-muted"}`}
              >
                {shortText(v.health, v.app.transport.kind, "chip")}
              </span>
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** The canvas's timings: the selected wire runs at 1.1 s. */
function flowTiming(p: Placed, selected: boolean): CSSProperties {
  return {
    animationDuration: selected ? "1.1s" : `${(2.2 + p.k * 0.4).toFixed(2)}s`,
    animationDelay: `${(p.k * 0.45 + (p.side === "left" ? 0 : 0.2)).toFixed(2)}s`,
  };
}

/** The hub in the middle, with the canvas's ring (Dashboard.dc.html). */
export function HubTile({ hub, sub }: { hub: string; sub?: string }) {
  return (
    <div className="aspect-square wire-centre wire-hub">
      <div
        aria-hidden="true"
        className="absolute inset-0 animate-ring rounded-hub-node border border-accent-fg motion-reduce:hidden"
      />
      <div className="absolute inset-0 flex flex-col items-center justify-center wire-hub-inner rounded-hub-node border border-border-hover bg-bg-raised px-6">
        {sub === undefined && <Logo className="wire-hub-logo" />}
        <span
          className="max-w-full truncate wire-hub-name font-semibold"
          title={hub}
        >
          {hub}
        </span>
        {sub !== undefined && (
          <span className="font-mono wire-hub-sub text-text-muted">{sub}</span>
        )}
      </div>
    </div>
  );
}

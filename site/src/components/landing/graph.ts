/**
 * The hero's hub graph (Main.dc.html .wire; spec §5): the eight example
 * apps, their wires and the trace hint. The component renders it at build
 * time and trace.ts reads the hint from here, so the two never disagree
 * (ADR-0027 §5).
 */

/** The drawing's own coordinates: a 1200 × 420 viewBox. */
export const VIEW = { width: 1200, height: 420 } as const;

export interface GraphApp {
  readonly id: string;
  readonly name: string;
  readonly kind: string;
  readonly side: "left" | "right";
  /** The chip's centre, in the viewBox's y. */
  readonly y: number;
}

/** The board's order: the left column top to bottom, then the right. */
export const APPS: readonly GraphApp[] = [
  { id: "shop", name: "Shop", kind: "web app", side: "left", y: 70 },
  { id: "invoicer", name: "Invoicer", kind: "web app", side: "left", y: 163 },
  {
    id: "notes",
    name: "Field Notes",
    kind: "desktop app",
    side: "left",
    y: 257,
  },
  { id: "crm", name: "Old CRM", kind: "adapter", side: "left", y: 350 },
  { id: "mailer", name: "Mailer", kind: "mcp server", side: "right", y: 70 },
  { id: "budget", name: "Budget", kind: "desktop app", side: "right", y: 163 },
  { id: "stock", name: "Stock", kind: "web app", side: "right", y: 257 },
  { id: "cal", name: "Calendar", kind: "os bridge", side: "right", y: 350 },
];

export interface Wire {
  readonly app: string;
  readonly d: string;
  /** The dot's loop, as a CSS time. */
  readonly duration: string;
  readonly delay: string;
}

/** Each app's wire to the hub, with the board's timings. */
export function wires(): Wire[] {
  return APPS.map((app) => {
    const i = indexInColumn(app);
    const y = app.y;
    const left = app.side === "left";
    return {
      app: app.id,
      d: left
        ? `M240 ${String(y)} C 400 ${String(y)}, 380 210, 510 210`
        : `M690 210 C 820 210, 800 ${String(y)}, 960 ${String(y)}`,
      duration: `${(2.3 + i * 0.37).toFixed(2)}s`,
      delay: `${(i * 0.5 + (left ? 0 : 0.25)).toFixed(2)}s`,
    };
  });
}

/** A chip's centre as percentages of the drawing. */
export function position(app: GraphApp): { x: string; y: string } {
  return {
    x: app.side === "left" ? "12.5%" : "87.5%",
    y: `${((app.y / VIEW.height) * 100).toFixed(3)}%`,
  };
}

/** The hint line under the graph (spec §5.2). */
export function hint(traced: GraphApp | undefined): string {
  return traced
    ? `Tracing ${traced.name} · click again to show all wires`
    : "Click an app to trace its wires";
}

/** The hub's three pills, lit in turn (Main.dc.html). */
export const PILLS = [
  { label: "registry", delay: "0s" },
  { label: "router", delay: "0.9s" },
  { label: "events", delay: "1.8s" },
] as const;

function indexInColumn(app: GraphApp): number {
  return APPS.filter((a) => a.side === app.side).indexOf(app);
}

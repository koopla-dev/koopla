import type { App } from "@koopla/spec/types";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/**
 * A span of time as the Designer's spec §1 writes it: "just now" under a
 * minute, then "12 min", "3 h" and "2 d". A negative span, from a skewed
 * clock, is "just now" (ADR-0012 §8).
 */
export function duration(ms: number): string {
  if (ms < MINUTE) return "just now";
  if (ms < HOUR) return `${String(Math.floor(ms / MINUTE))} min`;
  if (ms < DAY) return `${String(Math.floor(ms / HOUR))} h`;
  return `${String(Math.floor(ms / DAY))} d`;
}

/** "3 min ago", or "just now" without "ago". */
export function ago(ms: number): string {
  const d = duration(ms);
  return d === "just now" ? d : `${d} ago`;
}

const integer = new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 });

/** A whole number with en-US separators: 1,234. */
export function count(n: number): string {
  return integer.format(n);
}

/** Calls per minute: an integer, "<1" between 0 and 1, separators from 1,000. */
export function perMinute(n: number): string {
  if (n > 0 && n < 1) return "<1";
  return integer.format(Math.round(n));
}

/** "1 app", "3 apps". */
export function plural(n: number, one: string, many = `${one}s`): string {
  return `${count(n)} ${n === 1 ? one : many}`;
}

export type Kind = App["transport"]["kind"];

/** Kind as the canvas writes it, from the transport (spec §0). */
export const KIND_LABEL: Record<Kind, string> = {
  http: "web app",
  websocket: "desktop app",
  mcp: "mcp server",
};

/** A kind as a group's name, when clusters fall back to kind (spec §2b). */
export const KIND_GROUP: Record<Kind, string> = {
  http: "Web apps",
  websocket: "Desktop apps",
  mcp: "MCP servers",
};

/** The app panel's "Connected via" (spec §2a). */
export function connectedVia(app: App): string {
  switch (app.transport.kind) {
    case "http":
      return `HTTP · ${host(app.transport.url)}`;
    case "websocket":
      return "WebSocket, dials out";
    case "mcp":
      // A paired server is called at its URL; a stdio one runs on the hub's
      // host, from its MCP config (ADR-0025 §2).
      return app.transport.url === undefined
        ? "MCP · stdio, run by the hub"
        : `MCP · ${host(app.transport.url)}`;
  }
}

function host(url: string | undefined): string {
  if (url === undefined) return "no URL";
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

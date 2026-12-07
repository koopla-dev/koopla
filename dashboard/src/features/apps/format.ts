import type { App } from "@koopla/spec/types";

export { ago, count, duration, perMinute, plural } from "../../ui/format.js";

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

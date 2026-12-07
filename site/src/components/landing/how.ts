/**
 * How it works (Main.dc.html; spec §8): the three cards' copy and the
 * "Works with" cards. Say only what works: each kind of app carries when
 * it ships (spec rule 1).
 */
export interface Card {
  readonly title: string;
  readonly number: string;
  /** The icon's path, in a 24 × 24 box (Main.dc.html). */
  readonly icon: string;
  readonly text: string;
  /** The snippet: an accent lead, then the rest. */
  readonly snippet: { readonly lead: string; readonly rest: string };
}

export const CARDS: readonly Card[] = [
  {
    title: "Describe",
    number: "01",
    icon: "M7 4H5a1 1 0 0 0-1 1v14a1 1 0 0 0 1 1h2M17 4h2a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1h-2M9 9h6M9 13h6M9 17h3",
    // MCP servers join as apps since BORG-414 (ADR-0025): the board's
    // sentence stays (spec §8.1).
    text: "Every app publishes a manifest of its actions and events, with a JSON Schema for each. Already have an MCP server? That counts.",
    snippet: { lead: "actions", rest: "create_invoice" },
  },
  {
    title: "Wire",
    number: "02",
    icon: "M5 6a2 2 0 1 0 0 .01M19 18a2 2 0 1 0 0 .01M7 6h4a3 3 0 0 1 3 3v6a3 3 0 0 0 3 3h0",
    text: "Connect an event to an action with a rule kept in git. Map fields with JSONata. No glue code, and no model in the loop.",
    snippet: { lead: "on", rest: "shop.order.paid → invoicer.create_invoice" },
  },
  {
    title: "Trust",
    number: "03",
    icon: "M12 3l7 3v5c0 4.5-3 8-7 10-4-2-7-5.5-7-10V6zM9 12l2 2 4-4",
    text: "Contract tests catch an app that changed shape before it ships. Retries, an audit log and one-click replay in the dashboard cover the rest.",
    snippet: { lead: "✓", rest: "No changes · 2 passed · 0.6s" },
  },
];

export interface WorksWith {
  readonly name: string;
  readonly sub: string;
  readonly tag: "today" | "v0.2" | "later";
}

export const WORKS_WITH_NOTE =
  "Web apps today, desktop apps in v0.2. Mobile is on the roadmap.";

export const WORKS_WITH: readonly WorksWith[] = [
  { name: "Web apps", sub: "HTTP + webhooks", tag: "today" },
  { name: "Desktop apps", sub: "SDK, dials out", tag: "v0.2" },
  // Since BORG-414 (#51): an MCP server's tools become actions.
  { name: "MCP servers", sub: "tools → capabilities", tag: "today" },
  { name: "Adapters", sub: "CLI, files, polling", tag: "later" },
  { name: "OS bridges", sub: "AppleScript, D-Bus, COM", tag: "later" },
];

/** A chip of the list (spec §3.1). All is none. */
export type RuleFilter = "active" | "paused" | "failing" | "drafts";

/** A tab of the detail (spec §12). Mapping is none. */
export type RuleTab = "yaml" | "test" | "history";

/**
 * The Rules page's URL (ADR-0026 §10, spec §2):
 * /rules?rule=&filter=&tab=&q=&version=draft&new=1. Defaults are left out.
 */
export interface RulesSearch {
  rule?: string;
  filter?: RuleFilter;
  tab?: RuleTab;
  q?: string;
  /** Shows the selected rule's draft (spec §4.2). */
  version?: "draft";
  /** Selects an unsaved new rule (spec §6.5). */
  new?: 1;
}

const text = (v: unknown, max: number): string | undefined =>
  typeof v === "string" && v !== "" ? v.slice(0, max) : undefined;

const FILTERS: readonly string[] = ["active", "paused", "failing", "drafts"];
const TABS: readonly string[] = ["yaml", "test", "history"];

export function rulesSearch(search: Record<string, unknown>): RulesSearch {
  const rule = text(search["rule"], 63);
  const filter = text(search["filter"], 10);
  const tab = text(search["tab"], 10);
  const q = text(search["q"], 100);
  const isNew = search["new"] === 1 || search["new"] === "1";
  return {
    ...(rule !== undefined && !isNew && { rule }),
    ...(filter !== undefined &&
      FILTERS.includes(filter) && { filter: filter as RuleFilter }),
    ...(tab !== undefined && TABS.includes(tab) && { tab: tab as RuleTab }),
    ...(q !== undefined && { q }),
    ...(search["version"] === "draft" && { version: "draft" as const }),
    ...(isNew && { new: 1 as const }),
  };
}

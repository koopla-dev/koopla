import type { EventStatus } from "@koopla/spec/types";
import type { EventRange, EventsQuery } from "../../api/queries.js";

/** A status chip that can be pressed (spec §4). All is none pressed. */
export type ChipStatus = "delivered" | "retrying" | "paused" | "failed";

/** The chips in the URL's order. */
export const CHIP_ORDER: readonly ChipStatus[] = [
  "delivered",
  "retrying",
  "paused",
  "failed",
];

/**
 * The Events page's URL (ADR-0015 §11): /events?app=&rule=&status=&q=&range=&event=.
 * status is "problems" or a comma list in CHIP_ORDER; range leaves out 1h.
 */
export interface EventsSearch {
  app?: string;
  rule?: string;
  status?: string;
  q?: string;
  range?: Exclude<EventRange, "1h">;
  event?: string;
}

const text = (v: unknown, max = 200): string | undefined =>
  typeof v === "string" && v !== "" ? v.slice(0, max) : undefined;

const RANGES: readonly string[] = ["15m", "24h", "7d"];

export function eventsSearch(search: Record<string, unknown>): EventsSearch {
  const app = text(search["app"]);
  const rule = text(search["rule"]);
  const q = text(search["q"], 100);
  const event = text(search["event"]);
  const range = text(search["range"]);
  const status = statusParam(chipsOf(text(search["status"])));
  return {
    ...(app !== undefined && { app }),
    ...(rule !== undefined && { rule }),
    ...(status !== undefined && { status }),
    ...(q !== undefined && { q }),
    ...(range !== undefined &&
      RANGES.includes(range) && {
        range: range as Exclude<EventRange, "1h">,
      }),
    ...(event !== undefined && { event }),
  };
}

/** The pressed chips of a status parameter. Unknown words are dropped. */
export function chipsOf(status: string | undefined): ReadonlySet<ChipStatus> {
  if (status === undefined) return new Set();
  if (status === "problems") return new Set(["retrying", "failed"]);
  return new Set(CHIP_ORDER.filter((c) => status.split(",").includes(c)));
}

/**
 * The status parameter of pressed chips: none, or all four, is All and
 * leaves it out; Retrying and Failed together are problems (spec §4).
 */
export function statusParam(
  chips: ReadonlySet<ChipStatus>,
): string | undefined {
  if (chips.size === 0 || chips.size === CHIP_ORDER.length) return undefined;
  if (chips.size === 2 && chips.has("retrying") && chips.has("failed"))
    return "problems";
  return CHIP_ORDER.filter((c) => chips.has(c)).join(",");
}

/** Presses or releases one chip. */
export function toggleChip(
  status: string | undefined,
  chip: ChipStatus,
): string | undefined {
  const chips = new Set(chipsOf(status));
  if (chips.has(chip)) chips.delete(chip);
  else chips.add(chip);
  return statusParam(chips);
}

/** The API's filters for the URL's. */
export function queryOf(search: EventsSearch): EventsQuery {
  const chips = chipsOf(search.status);
  const status: EventStatus[] = CHIP_ORDER.filter((c) => chips.has(c));
  return {
    ...(search.app !== undefined && { app: search.app }),
    ...(search.rule !== undefined && { rule: search.rule }),
    ...(status.length > 0 && { status }),
    ...(search.q !== undefined && { q: search.q }),
  };
}

/** Whether any list filter is set: search, status, app or rule. */
export function filtered(search: EventsSearch): boolean {
  return (
    search.app !== undefined ||
    search.rule !== undefined ||
    search.status !== undefined ||
    search.q !== undefined
  );
}

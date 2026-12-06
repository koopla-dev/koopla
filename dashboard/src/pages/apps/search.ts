/** The app filter's status buttons, and Needs attention's link (spec §3). */
export type AppsStatus = "online" | "offline" | "failing" | "problems";

/**
 * Apps' URL state (spec §3): the view (Focus when left out), the filter and
 * the pairing panel. The palette's "See all" link sets q.
 */
export interface AppsSearch {
  view?: "table" | "lanes";
  q?: string;
  group?: string;
  status?: AppsStatus;
  pair?: true;
}

const STATUSES: readonly AppsStatus[] = [
  "online",
  "offline",
  "failing",
  "problems",
];

const text = (v: unknown): string | undefined =>
  typeof v === "string" && v !== "" ? v : undefined;

export function appsSearch(search: Record<string, unknown>): AppsSearch {
  // A number-like q or group arrives parsed as a number.
  const q = text(
    typeof search["q"] === "number" ? String(search["q"]) : search["q"],
  );
  const group = text(
    typeof search["group"] === "number"
      ? String(search["group"])
      : search["group"],
  );
  const status = STATUSES.find((s) => s === search["status"]);
  return {
    ...((search["view"] === "table" || search["view"] === "lanes") && {
      view: search["view"],
    }),
    ...(q !== undefined && { q }),
    ...(group !== undefined && { group }),
    ...(status !== undefined && { status }),
    ...("pair" in search && search["pair"] !== false && { pair: true }),
  };
}

/** A change to the search: undefined removes a member. */
export type SearchPatch = {
  [K in keyof AppsSearch]?: AppsSearch[K] | undefined;
};

/** Only the filter: what a link to one app's Focus keeps (spec §3). */
export function filtersOf(s: AppsSearch): AppsSearch {
  return {
    ...(s.q !== undefined && { q: s.q }),
    ...(s.group !== undefined && { group: s.group }),
    ...(s.status !== undefined && { status: s.status }),
  };
}

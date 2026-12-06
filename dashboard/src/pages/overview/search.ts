/** Overview's selection: an app (2–8 apps) or a group (9+), spec §2. */
export interface OverviewSearch {
  app?: string;
  group?: string;
}

const text = (v: unknown): string | undefined =>
  typeof v === "string" && v !== "" ? v : undefined;

export function overviewSearch(
  search: Record<string, unknown>,
): OverviewSearch {
  const app = text(search["app"]);
  const group = text(search["group"]);
  return {
    ...(app !== undefined && { app }),
    ...(group !== undefined && { group }),
  };
}

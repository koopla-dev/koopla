const withoutYear = new Intl.DateTimeFormat("en-US", {
  month: "short",
  day: "numeric",
});
const withYear = new Intl.DateTimeFormat("en-US", {
  month: "short",
  day: "numeric",
  year: "numeric",
});

/**
 * An invite's dates (design/specs/dashboard-settings.md §3.3): "Dec 20",
 * with the year when it isn't the current one.
 */
export function inviteDate(iso: string, now: number): string {
  const at = Date.parse(iso);
  const sameYear = new Date(at).getFullYear() === new Date(now).getFullYear();
  return (sameYear ? withoutYear : withYear).format(at);
}

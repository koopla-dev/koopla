/**
 * A person's avatar letters (design/specs/dashboard-settings.md §3.4): the
 * name split on spaces and dots, the first letter of the first two parts,
 * upper-cased ("Mira K." gives "MK", "mira" gives "M"). A first character
 * that isn't a letter gives "#". The Members rows, the sidebar footer and
 * the Audit log's member avatar share it.
 */
export function initials(name: string): string {
  const parts = name.split(/[\s.]+/u).filter((part) => part !== "");
  const first = parts[0]?.charAt(0) ?? "";
  if (!/\p{L}/u.test(first)) return "#";
  const second = parts[1]?.charAt(0) ?? "";
  return `${first}${/\p{L}/u.test(second) ? second : ""}`.toUpperCase();
}

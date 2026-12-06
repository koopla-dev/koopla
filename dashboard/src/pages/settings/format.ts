// Text for the Pairing and tokens section (BORG-438 spec §2, §3, §5). Every
// time is the browser's local time.

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

const monthDay = new Intl.DateTimeFormat("en", {
  month: "short",
  day: "numeric",
});
const monthDayYear = new Intl.DateTimeFormat("en", {
  month: "short",
  day: "numeric",
  year: "numeric",
});
const full = new Intl.DateTimeFormat("en", {
  dateStyle: "long",
  timeStyle: "short",
});
const clock = new Intl.DateTimeFormat("en-GB", {
  hour: "2-digit",
  minute: "2-digit",
});

/** "Nov 12", or "Nov 12, 2025" when it isn't this year. */
export function shortDate(iso: string, now: number): string {
  const date = new Date(iso);
  return date.getFullYear() === new Date(now).getFullYear()
    ? monthDay.format(date)
    : monthDayYear.format(date);
}

/** "December 6, 2026 at 3:21 PM": a time element's title. */
export function fullDateTime(iso: string): string {
  return full.format(new Date(iso));
}

/** "14:27". */
export function hoursMinutes(iso: string): string {
  return clock.format(new Date(iso));
}

/**
 * "just now" under a minute, "N min ago" under an hour, "N h ago" under a
 * day, then the date as shortDate writes it. "Never" for null.
 */
export function lastUsed(iso: string | null, now: number): string {
  if (iso === null) return "Never";
  const ago = Math.max(0, now - new Date(iso).getTime());
  if (ago < MINUTE) return "just now";
  if (ago < HOUR) return `${String(Math.floor(ago / MINUTE))} min ago`;
  if (ago < DAY) return `${String(Math.floor(ago / HOUR))} h ago`;
  return shortDate(iso, now);
}

/** "9:59": whole seconds left, rounded up, so it reads 0:00 only at the end. */
export function countdown(msLeft: number): string {
  const seconds = Math.max(0, Math.ceil(msLeft / 1000));
  const s = seconds % 60;
  return `${String(Math.floor(seconds / 60))}:${s < 10 ? "0" : ""}${String(s)}`;
}

/**
 * When a code expires on this browser's clock: the time it arrived plus its
 * lifetime on the hub's clock. A skewed local clock can't stretch or shrink
 * the 10 minutes (spec §2).
 */
export function localExpiry(
  receivedAt: number,
  code: { createdAt: string; expiresAt: string },
): number {
  return (
    receivedAt +
    (new Date(code.expiresAt).getTime() - new Date(code.createdAt).getTime())
  );
}

/** "K P L - 7 Q 4 - M 2 X", so a screen reader spells the code out. */
export function spelled(code: string): string {
  return Array.from(code).join(" ");
}

/** The copy shortcut: ⌘C on Apple systems, Ctrl+C elsewhere. */
export function copyShortcut(platform: string): string {
  return /Mac|iPhone|iPad/.test(platform) ? "⌘C" : "Ctrl+C";
}

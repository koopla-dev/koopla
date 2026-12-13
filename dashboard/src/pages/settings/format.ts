// Text for the token table (BORG-438 spec §3). Every time is the browser's
// local time.
import { hoursMinutes } from "../../ui/time.js";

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

/** "Nov 12", or "Nov 12, 2025" when it isn't this year. */
export function shortDate(iso: string, now: number): string {
  const date = new Date(iso);
  return date.getFullYear() === new Date(now).getFullYear()
    ? monthDay.format(date)
    : monthDayYear.format(date);
}

/**
 * "14:02" when it is today, 24-hour as Events shows times, else the date as
 * shortDate writes it (credential spec §8.1).
 */
export function timeOrDate(iso: string, now: number): string {
  const date = new Date(iso);
  return date.toDateString() === new Date(now).toDateString()
    ? hoursMinutes(date.getTime())
    : shortDate(iso, now);
}

/** "December 6, 2026 at 3:21 PM": a time element's title. */
export function fullDateTime(iso: string): string {
  return full.format(new Date(iso));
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

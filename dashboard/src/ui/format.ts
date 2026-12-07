// Numbers and spans of time as the Designer's specs write them. Every page
// and feature shares them.

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/**
 * A span of time as the Designer's spec §1 writes it: "just now" under a
 * minute, then "12 min", "3 h" and "2 d". A negative span, from a skewed
 * clock, is "just now" (ADR-0012 §8).
 */
export function duration(ms: number): string {
  if (ms < MINUTE) return "just now";
  if (ms < HOUR) return `${String(Math.floor(ms / MINUTE))} min`;
  if (ms < DAY) return `${String(Math.floor(ms / HOUR))} h`;
  return `${String(Math.floor(ms / DAY))} d`;
}

/** "3 min ago", or "just now" without "ago". */
export function ago(ms: number): string {
  const d = duration(ms);
  return d === "just now" ? d : `${d} ago`;
}

const integer = new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 });

/** A whole number with en-US separators: 1,234. */
export function count(n: number): string {
  return integer.format(n);
}

/** Calls per minute: an integer, "<1" between 0 and 1, separators from 1,000. */
export function perMinute(n: number): string {
  if (n > 0 && n < 1) return "<1";
  return integer.format(Math.round(n));
}

/** "1 app", "3 apps". */
export function plural(n: number, one: string, many = `${one}s`): string {
  return `${count(n)} ${n === 1 ? one : many}`;
}

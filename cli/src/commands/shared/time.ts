// Times relative to now, in the words of spec cli-rules §2.3, shared by the
// commands that show when something happened or how long it has lasted. It
// defines no command.
import { count } from "../../kit/index.js";

/** Relative to now, in days at most: "just now", "4 minutes ago" (§2.3). */
export function ago(then: number, now: number): string {
  const span = lasted(then, now);
  return span === undefined ? "just now" : `${span} ago`;
}

/**
 * How long since then, counted as ago counts: "4 minutes", "3 hours",
 * "41 days", or undefined under a minute.
 */
export function lasted(then: number, now: number): string | undefined {
  const seconds = Math.max(0, Math.floor((now - then) / 1000));
  if (seconds < 60) return undefined;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return count(minutes, "minute");
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return count(hours, "hour");
  return count(Math.floor(hours / 24), "day");
}

/**
 * A wait until then, rounded up to whole seconds: "8s", then "1m 12s", or
 * undefined once it has come.
 */
export function until(then: number, now: number): string | undefined {
  const seconds = Math.ceil((then - now) / 1000);
  if (seconds <= 0) return undefined;
  if (seconds < 60) return `${String(seconds)}s`;
  return `${String(Math.floor(seconds / 60))}m ${String(seconds % 60)}s`;
}

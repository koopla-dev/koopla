/** Dates and times on the Audit page, all local (spec §2, §5, §6). */

/** The local calendar date of a time, as a key: 2026-12-07. */
export function dayKey(ms: number): string {
  const d = new Date(ms);
  return `${String(d.getFullYear())}-${String(d.getMonth() + 1)}-${String(d.getDate())}`;
}

const weekdayDate = new Intl.DateTimeFormat("en-US", {
  weekday: "long",
  month: "short",
  day: "numeric",
});
const weekdayDateYear = new Intl.DateTimeFormat("en-US", {
  weekday: "long",
  month: "short",
  day: "numeric",
  year: "numeric",
});

/**
 * A day heading (spec §2): "Today", "Yesterday", "Thursday, Dec 4", and
 * "Thursday, Dec 4, 2025" outside the current year. Sentence case: CSS sets
 * it in capitals.
 */
export function dayHeading(ms: number, now: number): string {
  const key = dayKey(ms);
  if (key === dayKey(now)) return "Today";
  const yesterday = new Date(now);
  yesterday.setDate(yesterday.getDate() - 1);
  if (key === dayKey(yesterday.getTime())) return "Yesterday";
  const sameYear = new Date(ms).getFullYear() === new Date(now).getFullYear();
  return (sameYear ? weekdayDate : weekdayDateYear).format(ms);
}

const full = new Intl.DateTimeFormat("en-US", {
  month: "short",
  day: "numeric",
  year: "numeric",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hourCycle: "h23",
});

/** An entry's time's title: "Dec 7, 2026, 11:21:40". */
export function fullTime(ms: number): string {
  return full.format(ms);
}

const monthDayFormat = new Intl.DateTimeFormat("en-US", {
  month: "short",
  day: "numeric",
});

/** "Dec 6". */
export function monthDay(ms: number): string {
  return monthDayFormat.format(ms);
}

/** "11:04" today, "Dec 6, 11:04" on an earlier day (spec §6). */
export function shortTime(ms: number, now: number, hm: string): string {
  return dayKey(ms) === dayKey(now) ? hm : `${monthDay(ms)}, ${hm}`;
}

interface WeekInfo {
  firstDay: number;
}

/**
 * The first day of the person's week, 1 for Monday to 7 for Sunday, from
 * their locale (spec §5). Monday where the browser doesn't say.
 */
export function firstDayOfWeek(language: string): number {
  try {
    const locale = new Intl.Locale(language) as Intl.Locale & {
      getWeekInfo?: () => WeekInfo;
      weekInfo?: WeekInfo;
    };
    const info = locale.getWeekInfo?.() ?? locale.weekInfo;
    return info?.firstDay ?? 1;
  } catch {
    return 1;
  }
}

/** Local midnight on the first day of the week that holds now. */
export function startOfWeek(now: number, firstDay: number): Date {
  const d = new Date(now);
  d.setHours(0, 0, 0, 0);
  // getDay: 0 Sunday … 6 Saturday; firstDay: 1 Monday … 7 Sunday.
  const back = (d.getDay() - (firstDay % 7) + 7) % 7;
  d.setDate(d.getDate() - back);
  return d;
}

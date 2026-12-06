const pad = (n: number) => String(n).padStart(2, "0");

/** A local time as 14:27. */
export function hoursMinutes(ms: number): string {
  const d = new Date(ms);
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** A local time as 14:27:46. */
export function hoursMinutesSeconds(ms: number): string {
  return `${hoursMinutes(ms)}:${pad(new Date(ms).getSeconds())}`;
}

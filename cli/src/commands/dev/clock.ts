// The time of day koopla dev shows: this machine's, or TZ's when the
// environment sets one, as koopla audit verify reads it, so a run's times
// are the same wherever it runs.
import { clockTime, type ClockTime } from "../../kit/index.js";

export type Clock = (ms: number) => ClockTime;

/** The local clock, in the zone TZ names when it names one. */
export function clockIn(zone: string | undefined): Clock {
  if (zone === undefined || zone === "") return clockTime;
  let format: Intl.DateTimeFormat;
  try {
    format = new Intl.DateTimeFormat("en-GB", {
      timeZone: zone,
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hourCycle: "h23",
    });
  } catch {
    // Not a zone Intl knows, such as a POSIX rule: the machine's clock.
    return clockTime;
  }
  return (ms) => {
    const parts = format.formatToParts(ms);
    const part = (type: Intl.DateTimeFormatPartTypes): number =>
      Number(parts.find((p) => p.type === type)?.value);
    return {
      hours: part("hour"),
      minutes: part("minute"),
      seconds: part("second"),
      milliseconds: ((ms % 1000) + 1000) % 1000,
    };
  };
}

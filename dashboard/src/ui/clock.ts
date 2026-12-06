import { useCallback, useSyncExternalStore } from "react";

/**
 * The time, rounded down to a whole period, re-rendering the caller once per
 * period while enabled. Rounding keeps the snapshot stable within a period,
 * as useSyncExternalStore needs.
 */
export function useClock(period: number, enabled = true): number {
  const subscribe = useCallback(
    (tick: () => void) => {
      if (!enabled) return () => undefined;
      const id = setInterval(tick, period);
      return () => {
        clearInterval(id);
      };
    },
    [period, enabled],
  );
  return useSyncExternalStore(subscribe, () => roundDown(Date.now(), period));
}

/** A time rounded down to a whole period. */
export function roundDown(ms: number, period: number): number {
  return Math.floor(ms / period) * period;
}

import { useEffect, useState } from "react";

/** Loading states appear only after this, so a local hub doesn't flash. */
export const LOADING_DELAY = 200;

/** true once value has been true for delay ms; false at once when it isn't. */
export function useDelayed(value: boolean, delay = LOADING_DELAY): boolean {
  const [late, setLate] = useState(false);
  useEffect(() => {
    if (!value) return;
    const id = setTimeout(() => {
      setLate(true);
    }, delay);
    return () => {
      clearTimeout(id);
      setLate(false);
    };
  }, [value, delay]);
  return value && late;
}

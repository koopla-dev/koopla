import { useForbidden } from "./forbidden.js";

/**
 * A change the hub refused because the person's role no longer allows it.
 * Its message is the words of spec §6.4, ready to show where the control
 * shows its errors, in place of the control's own.
 */
export class Forbidden extends Error {
  override readonly name = "Forbidden";
}

/**
 * Runs a change, and turns a `403` into a `Forbidden` that says what the
 * role needs and what it is now. Any other error passes through for the
 * control to word. Each mutation of a role-aware page goes through it:
 * `mutationFn: () => guard(() => pauseRule(id))`.
 */
export function useGuard(): <T>(change: () => Promise<T>) => Promise<T> {
  const forbidden = useForbidden();
  return async (change) => {
    try {
      return await change();
    } catch (error) {
      const words = await forbidden(error);
      throw words === undefined ? error : new Forbidden(words);
    }
  };
}

/**
 * Repeats a `Forbidden` in the page's live region, because the control that
 * showed it may be gone by the time the role has been read again (§6.4).
 */
export function announceForbidden(
  error: unknown,
  announce: (text: string) => void,
): void {
  if (error instanceof Forbidden) announce(error.message);
}

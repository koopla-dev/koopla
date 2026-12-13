// Toasts (spec cli-dev §9): one at a time, a newer one replaces it. ✕ and !
// stay until the next key; the rest go after 4 s, and "Press q again"
// with its 2 s.
import type { Said } from "../copy.js";
import type { Effect } from "./messages.js";
import type { State } from "./state.js";

export const TOAST_MS = 4000;
/** A second q within this quits (spec §4). */
export const QUIT_WINDOW_MS = 2000;

/** Whether a toast stays until the next key. */
export const sticky = (said: Said): boolean =>
  said.symbol === "failed" || said.symbol === "attention";

/** Shows said, and asks to be woken when it should go. */
export function toast(
  state: State,
  said: Said,
  lasts: number = TOAST_MS,
): { readonly state: State; readonly effects: Effect[] } {
  const until = sticky(said) ? null : state.now + lasts;
  return {
    state: {
      ...state,
      toast: { id: (state.toast?.id ?? 0) + 1, said, until },
    },
    effects: until === null ? [] : [{ type: "wake", at: until }],
  };
}

/** The toast, gone once its time is up. */
export function expire(state: State): State {
  const { toast: shown } = state;
  return shown !== null && shown.until !== null && state.now >= shown.until
    ? { ...state, toast: null }
    : state;
}

/** A key was pressed: a toast that stays until then goes. */
export function dismiss(state: State): State {
  return state.toast !== null && state.toast.until === null
    ? { ...state, toast: null }
    : state;
}

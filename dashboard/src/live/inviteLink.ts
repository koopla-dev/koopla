/** An invite's secret as the link carries it: `kpl_inv_` and 64 hex digits. */
const INVITE_SECRET = /^#(kpl_inv_[0-9a-f]{64})$/;

/** The page an invite link opens (ADR-0038 §3). */
const INVITE_PATH = "/invite";

/**
 * The invite secret this page load was opened with. It lives in this
 * variable only: never in the query cache, storage, a URL or a log, and the
 * page forgets it when the invite is used (settings spec §5.1).
 */
let held: string | undefined;

/** Who wants to know a link was taken: the page that shows it. */
const listeners = new Set<() => void>();

/** Calls listener each time a link is taken from the address bar. */
export function onInviteLink(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/**
 * Takes an invite's secret out of the URL's fragment (design/specs/
 * dashboard-settings.md §5.1). On /invite the whole fragment goes, whether
 * it holds a well-formed secret or not, with `history.replaceState`, which
 * keeps the path and query. Call it before anything requests or renders.
 * Any other page keeps its fragment.
 */
export function takeInviteLink(location: Location, history: History): void {
  if (location.pathname !== INVITE_PATH || location.hash === "") return;
  held = INVITE_SECRET.exec(location.hash)?.[1];
  history.replaceState(
    history.state,
    "",
    `${location.pathname}${location.search}`,
  );
  for (const listener of listeners) listener();
}

/**
 * Takes a link pasted into a tab that is already on /invite: the page
 * doesn't reload, only the fragment changes, so the same removal runs again
 * and the page learns of it (settings spec §5.1).
 */
export function watchInviteLink(
  target: Pick<Window, "addEventListener" | "removeEventListener"> & {
    location: Location;
    history: History;
  },
): () => void {
  const take = (): void => {
    takeInviteLink(target.location, target.history);
  };
  target.addEventListener("hashchange", take);
  return () => {
    target.removeEventListener("hashchange", take);
  };
}

/** The secret of the link this page load was opened with, if it was whole. */
export function heldInvite(): string | undefined {
  return held;
}

/** Drops the secret: the invite is used, or the page is gone. */
export function forgetInvite(): void {
  held = undefined;
}

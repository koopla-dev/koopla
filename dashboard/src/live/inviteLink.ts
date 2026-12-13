/** An invite's secret as the link carries it: `kpl_inv_` and 64 hex digits. */
const INVITE_SECRET = /^#(kpl_inv_[0-9a-f]{64})$/;

/** The page an invite link opens (ADR-0037 §3). */
const INVITE_PATH = "/invite";

/**
 * The invite secret this page load was opened with. It lives in this
 * variable only: never in the query cache, storage, a URL or a log, and the
 * page forgets it when the invite is used (settings spec §5.1).
 */
let held: string | undefined;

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
}

/** The secret of the link this page load was opened with, if it was whole. */
export function heldInvite(): string | undefined {
  return held;
}

/** Drops the secret: the invite is used, or the page is gone. */
export function forgetInvite(): void {
  held = undefined;
}

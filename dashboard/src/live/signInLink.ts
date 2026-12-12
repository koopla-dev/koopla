import { createSession } from "../api/client.js";
import { ApiError, NetworkError } from "../api/errors.js";
import type { Connection } from "./connection.js";

/** The fragment `koopla dev`'s `o` opens the dashboard with (ADR-0033 §9). */
const SIGN_IN_FRAGMENT = /^#sign-in=(kpl_link_[0-9a-f]+)$/;

/**
 * Takes a one-time sign-in link's secret out of the URL (ADR-0033 §9). The
 * fragment goes with `history.replaceState`, keeping the path and query, so
 * the page the URL names still renders. Call it before anything requests or
 * renders. Any other fragment stays as it is.
 */
export function takeSignInLink(
  location: Location,
  history: History,
): string | undefined {
  const secret = SIGN_IN_FRAGMENT.exec(location.hash)?.[1];
  if (secret === undefined) return undefined;
  history.replaceState(
    history.state,
    "",
    `${location.pathname}${location.search}`,
  );
  return secret;
}

/**
 * Starts the connection. With a sign-in link, it first trades the link for
 * the session cookie, as the sign-in panel does the operator token, so the
 * stream's first attempt carries the cookie. A refused link is kept on the
 * status for the sign-in panel's error line; a browser that already has a
 * session still signs in with it.
 */
export async function startConnection(
  connection: Connection,
  link: string | undefined,
): Promise<void> {
  try {
    if (link !== undefined) await createSession(link);
  } catch (error) {
    if (!(error instanceof ApiError || error instanceof NetworkError))
      throw error;
    connection.refuseLink(error);
  } finally {
    connection.start();
  }
}

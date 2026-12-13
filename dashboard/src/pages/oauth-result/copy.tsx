// What /oauth/result says for each query (dashboard-oauth-result.md §3).
// The page shows nothing from its query but a valid app id.
import type { ReactNode } from "react";
import type { OAuthResultSearch } from "./search.js";

/** The heading's mark: ✓ for connected, the info icon for a failure. */
export type Mark = "connected" | "failed" | undefined;

export interface ResultCopy {
  /** The document title. */
  title: string;
  mark: Mark;
  heading: ReactNode;
  body: ReactNode;
  next: string;
}

const DONE =
  "You can close this tab. The terminal or the dashboard where you started shows the result too.";
const AGAIN =
  "Close this tab, and start again from the terminal or the dashboard. The terminal shows what went wrong too.";
const UNKNOWN =
  "Check the terminal or the dashboard where you started the sign-in.";

/** "{app}", "{app}'s" and their no-app words, at a sentence's start or not. */
interface AppWords {
  /** mailer, or "the server". */
  name: ReactNode;
  /** mailer, or "The server". */
  Name: ReactNode;
  /** mailer's, or "the server's". */
  own: ReactNode;
  /** mailer's, or "The server's". */
  Own: ReactNode;
}

function appWords(app: string | undefined, idClass: string): AppWords {
  if (app === undefined)
    return {
      name: "the server",
      Name: "The server",
      own: "the server's",
      Own: "The server's",
    };
  const id = <bdi className={idClass}>{app}</bdi>;
  const own = <>{id}'s</>;
  return { name: id, Name: id, own, Own: own };
}

/** The app id in the body: font-mono 13px text.primary (spec §2). */
const BODY_ID = "font-mono text-13 text-text-primary";
/** In the heading it keeps the heading's size. */
const HEADING_ID = "font-mono";

/** The copy for a query, already checked by oauthResultSearch. */
export function resultCopy({
  outcome,
  reason,
  app,
}: OAuthResultSearch): ResultCopy {
  const h = appWords(app, HEADING_ID);
  const b = appWords(app, BODY_ID);
  if (outcome === "connected")
    return {
      title: "Signed in · Koopla",
      mark: "connected",
      heading: <>Signed in. {h.Name} is connected.</>,
      body: (
        <>The hub can now call {b.own} tools with the access you allowed.</>
      ),
      next: DONE,
    };
  if (outcome === "failed")
    switch (reason) {
      case "denied":
        return failed(
          "Access denied · Koopla",
          "Access wasn't allowed",
          <>
            You denied access, so the hub didn't connect to {b.name}. Nothing
            changed.
          </>,
        );
      case "refused":
        return failed(
          "Sign-in refused · Koopla",
          "The sign-in was refused",
          <>
            {b.Own} authorization server refused the sign-in. Nothing changed.
          </>,
        );
      case "token_request_failed":
        return failed(
          "Sign-in failed · Koopla",
          "The sign-in didn't finish",
          <>
            {b.Own} authorization server didn't give the hub a token after you
            signed in. Nothing changed.
          </>,
        );
      case "tools_unlisted":
        return failed(
          "Sign-in failed · Koopla",
          <>{h.Name} didn't accept the sign-in</>,
          <>
            The hub signed in, but {b.name} didn't list its tools with that
            access. Check that the account you signed in with can use them.
            Nothing changed.
          </>,
        );
      case "expired":
        return failed(
          "Sign-in expired · Koopla",
          "This sign-in has expired",
          "A sign-in lasts 10 minutes, and ends if the hub restarts. Nothing changed.",
        );
      case undefined:
        break;
    }
  return {
    title: "Sign-in · Koopla",
    mark: undefined,
    heading: "Nothing to show",
    body: "This page shows how a sign-in to an MCP server ended, and this link doesn't say.",
    next: UNKNOWN,
  };
}

const failed = (
  title: string,
  heading: ReactNode,
  body: ReactNode,
): ResultCopy => ({ title, mark: "failed", heading, body, next: AGAIN });

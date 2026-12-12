import type { ServerCredential } from "@koopla/spec/types";
import type { ReactNode } from "react";
import { Icon } from "../../ui/Icon.js";
import { hostOf } from "./credential.js";
import { fullDateTime, shortDate, timeOrDate } from "./format.js";
import { issuerHost } from "./oauth.js";

const HOST = "font-mono text-11-5 break-all";
const WARNING = "text-status-warning";

interface CredentialStateProps {
  app: string;
  credential: ServerCredential | null;
  /** The app's current host, as hostOf writes it; undefined when unknown. */
  host: string | undefined;
  now: number;
}

/**
 * A credential's state, in words (credential spec §2, §8.1); colour only
 * adds to them. The hub has already ranked the states (ADR-0034 §11).
 */
export function CredentialState({
  app,
  credential,
  host,
  now,
}: CredentialStateProps) {
  if (credential === null)
    return (
      <p className="m-0 text-12 text-text-subtle">No sign-in or bearer token</p>
    );
  const name = credential.kind === "oauth" ? "OAuth sign-in" : "Bearer token";
  switch (credential.state) {
    case "unreadable":
      return (
        <Warning>
          <span className={WARNING}>{name} unreadable</span> · sealed with
          another key file
        </Warning>
      );
    case "other_origin":
      return (
        <Warning>
          <span className={WARNING}>
            {name} for <bdi className={HOST}>{hostOf(credential.origin)}</bdi>
          </span>{" "}
          ·{" "}
          {host === undefined ? (
            "the server moved"
          ) : (
            <>
              {app} moved to <bdi className={HOST}>{host}</bdi>
            </>
          )}
          , so it isn't sent
        </Warning>
      );
    case "needs_consent":
    case "ok":
      return credential.kind === "oauth" ? (
        <OAuthState credential={credential} now={now} />
      ) : (
        <p className="m-0 text-12 text-text-muted">
          Bearer token · set{" "}
          <When iso={credential.setAt}>{shortDate(credential.setAt, now)}</When>
        </p>
      );
  }
}

/** An OAuth grant that opens and is for this address (spec §8.1). */
function OAuthState({
  credential,
  now,
}: {
  credential: ServerCredential;
  now: number;
}) {
  const at = (
    <bdi className={HOST}>
      {issuerHost(credential.issuer ?? credential.origin)}
    </bdi>
  );
  const failure = credential.refreshFailure ?? null;
  if (credential.state === "needs_consent")
    return (
      <Warning>
        <span className={WARNING}>Sign in again</span> ·{" "}
        {failure?.failure === "refused" ? (
          <>
            {at} refused to refresh the hub's access
            {failure.error !== null && (
              <>
                {" "}
                (<bdi className={HOST}>{failure.error}</bdi>)
              </>
            )}
          </>
        ) : (
          <>the hub's access at {at} ended, and it can't renew it on its own</>
        )}
      </Warning>
    );
  if (failure?.failure === "unreachable")
    return (
      <Warning>
        OAuth at {at} ·{" "}
        <span className={WARNING}>
          couldn't refresh since{" "}
          <When iso={failure.at}>{timeOrDate(failure.at, now)}</When>
        </span>
        , retrying
      </Warning>
    );
  return (
    <p className="m-0 text-12 text-text-muted">
      OAuth at {at} · signed in{" "}
      <When iso={credential.setAt}>{shortDate(credential.setAt, now)}</When>
    </p>
  );
}

/** A warning state: the info icon, then words. */
function Warning({ children }: { children: ReactNode }) {
  return (
    <p className="m-0 flex min-w-0 items-start gap-6 text-12 text-text-muted">
      <span className={`mt-1 ${WARNING}`}>
        <Icon name="info" size={13} />
      </span>
      <span className="min-w-0">{children}</span>
    </p>
  );
}

/** A time, with the full date and time in its title, as Created has. */
export function When({ iso, children }: { iso: string; children: string }) {
  return (
    <time dateTime={iso} title={fullDateTime(iso)}>
      {children}
    </time>
  );
}

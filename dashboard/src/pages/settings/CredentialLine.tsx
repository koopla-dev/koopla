import type { ServerCredential, Token } from "@koopla/spec/types";
import type { Ref } from "react";
import { Icon } from "../../ui/Icon.js";
import { SECONDARY } from "./buttons.js";
import { hostOf } from "./credential.js";
import { fullDateTime, shortDate } from "./format.js";

/** The panel's id, for the line's aria-controls. */
export const credentialPanelId = (token: string) => `credential-panel-${token}`;

/** What a token's credential line shows (credential spec §1's table). */
export type CredentialLineKind =
  /** The serving token of an MCP server with a url: the state and its button. */
  | { kind: "serving" }
  /** Another token with a credential, or the apps aren't loaded: the state. */
  | { kind: "state" }
  /** Revoked on this visit, with a credential. */
  | { kind: "deleted" };

interface CredentialLineProps {
  token: Token;
  line: CredentialLineKind;
  /** The app's current host, as hostOf writes it; undefined when unknown. */
  host: string | undefined;
  now: number;
  /** The panel is open: its button is gone until it closes (spec §3). */
  open: boolean;
  onOpen: () => void;
  buttonRef: Ref<HTMLButtonElement>;
}

/**
 * The line under an MCP server's token row: its bearer token's state and
 * Set or Replace (credential spec §1, §2). Its own row, as the
 * confirmation row is, so the action column stays as wide as on the board.
 */
export function CredentialLine({
  token,
  line,
  host,
  now,
  open,
  onOpen,
  buttonRef,
}: CredentialLineProps) {
  const credential = token.serverCredential;
  const verb = credential === null ? "Set" : "Replace";
  return (
    <tr className="grid">
      <td colSpan={5} className="col-span-full tokens-span px-20 pt-0 pb-11">
        <div className="flex flex-wrap items-center justify-between gap-12">
          {line.kind === "deleted" ? (
            <p className="m-0 text-12 text-text-subtle">Bearer token deleted</p>
          ) : (
            <CredentialState
              app={token.app}
              credential={credential}
              host={host}
              now={now}
            />
          )}
          {line.kind === "serving" && !open && (
            <button
              ref={buttonRef}
              type="button"
              onClick={onOpen}
              aria-label={`${verb} bearer token for ${token.app}`}
              aria-expanded={false}
              aria-controls={credentialPanelId(token.id)}
              className={`${SECONDARY} ml-auto`}
            >
              {verb} bearer token
            </button>
          )}
        </div>
      </td>
    </tr>
  );
}

const HOST = "font-mono text-11-5 break-all";

interface CredentialStateProps {
  app: string;
  credential: ServerCredential | null;
  host: string | undefined;
  now: number;
}

/** One of the four states, in words (spec §2); colour only adds to them. */
function CredentialState({ app, credential, host, now }: CredentialStateProps) {
  if (credential === null)
    return <p className="m-0 text-12 text-text-subtle">No bearer token</p>;
  if (credential.state === "ok")
    return (
      <p className="m-0 text-12 text-text-muted">
        Bearer token · set{" "}
        <time
          dateTime={credential.setAt}
          title={fullDateTime(credential.setAt)}
        >
          {shortDate(credential.setAt, now)}
        </time>
      </p>
    );
  return (
    <p className="m-0 flex min-w-0 items-start gap-6 text-12 text-text-muted">
      <span className="mt-1 text-status-warning">
        <Icon name="info" size={13} />
      </span>
      {credential.state === "unreadable" ? (
        <span className="min-w-0">
          <span className="text-status-warning">Bearer token unreadable</span> ·
          sealed with another key file
        </span>
      ) : (
        <span className="min-w-0">
          <span className="text-status-warning">
            Bearer token for{" "}
            <bdi className={HOST}>{hostOf(credential.origin)}</bdi>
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
        </span>
      )}
    </p>
  );
}

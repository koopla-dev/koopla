import type { ServerCredential, Token } from "@koopla/spec/types";
import type { Ref } from "react";
import { SECONDARY } from "./buttons.js";
import { CredentialState } from "./CredentialState.js";

/** The panel's id, for the line's aria-controls: one per row. */
export const credentialPanelId = (token: string) => `credential-panel-${token}`;

/** What a token's credential line shows (credential spec §1's table). */
export type CredentialLineKind =
  /** The serving token of an MCP server with a url: the state and its buttons. */
  | { kind: "serving" }
  /** Another token with a credential, or the apps aren't loaded: the state. */
  | { kind: "state" }
  /** Revoked on this visit, with a credential. */
  | { kind: "deleted" };

/** The two panels a line opens: the bearer token's, or the sign-in's. */
export type PanelKind = "bearer" | "oauth";

export interface LineAction {
  panel: PanelKind;
  label: string;
}

/** The line's buttons, in order, for the serving token's credential (spec §8.2). */
export function lineActions(credential: ServerCredential | null): LineAction[] {
  const signIn = (label: string): LineAction => ({ panel: "oauth", label });
  const bearer = (label: string): LineAction => ({ panel: "bearer", label });
  if (credential === null)
    return [signIn("Sign in with OAuth"), bearer("Set bearer token")];
  if (credential.kind === "bearer")
    return [signIn("Sign in with OAuth"), bearer("Replace bearer token")];
  if (credential.state === "needs_consent") return [signIn("Sign in again")];
  return [signIn("Sign in again"), bearer("Use a bearer token")];
}

interface CredentialLineProps {
  token: Token;
  line: CredentialLineKind;
  /** The app's current host, as hostOf writes it; undefined when unknown. */
  host: string | undefined;
  now: number;
  /** A panel is open: the buttons are gone until it closes (spec §3, §8.2). */
  open: boolean;
  /** An editor or owner: a viewer sees the state and no buttons. */
  mayEdit: boolean;
  onOpen: (panel: PanelKind) => void;
  /**
   * Each panel's button, where focus returns when that panel closes: the
   * bearer token's to its own (spec §4), the sign-in's to the first (§8.5).
   */
  buttonRef: (panel: PanelKind) => Ref<HTMLButtonElement>;
}

/**
 * The line under an MCP server's token row: its credential's state and the
 * buttons that open the bearer token's panel or the sign-in's (credential
 * spec §1, §2, §8). Its own row, as the confirmation row is, so the action
 * column stays as wide as on the board.
 */
export function CredentialLine({
  token,
  line,
  host,
  now,
  open,
  mayEdit,
  onOpen,
  buttonRef,
}: CredentialLineProps) {
  const credential = token.serverCredential;
  return (
    <tr className="grid">
      <td colSpan={5} className="col-span-full tokens-span px-20 pt-0 pb-11">
        <div className="flex flex-wrap items-center justify-between gap-12">
          {line.kind === "deleted" ? (
            <p className="m-0 text-12 text-text-subtle">
              {credential?.kind === "oauth"
                ? "OAuth sign-in deleted"
                : "Bearer token deleted"}
            </p>
          ) : (
            <CredentialState
              app={token.app}
              credential={credential}
              host={host}
              now={now}
            />
          )}
          {mayEdit && line.kind === "serving" && !open && (
            <div className="ml-auto flex flex-wrap justify-end gap-8">
              {lineActions(credential).map((action) => (
                <button
                  key={action.panel}
                  ref={buttonRef(action.panel)}
                  type="button"
                  onClick={() => {
                    onOpen(action.panel);
                  }}
                  aria-label={`${action.label} for ${token.app}`}
                  aria-expanded={false}
                  aria-controls={credentialPanelId(token.id)}
                  className={SECONDARY}
                >
                  {action.label}
                </button>
              ))}
            </div>
          )}
        </div>
      </td>
    </tr>
  );
}

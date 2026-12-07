import type { Token } from "@koopla/spec/types";
import type { ReactNode } from "react";

/** What the token table says about one token, by its kind. */
export interface TokenWording {
  /** The Revoke button's accessible name. */
  revokeLabel: string;
  /** "notes's token": the confirmation row's question, before the prefix. */
  subject: string;
  /** The confirmation row's second line: what stops working. */
  consequence: ReactNode;
  /** What the live region says once it is revoked. */
  revoked: string;
}

/**
 * The words for an app token (BORG-438 spec §3) or a CI token (BORG-482
 * spec §3). One function, so the row, the confirmation row and the
 * announcement can't disagree.
 */
export function tokenWording(token: Token): TokenWording {
  const prefix = `${token.prefix}…`;
  switch (token.kind) {
    case "app":
      return {
        revokeLabel: `Revoke token for ${token.app} (${prefix})`,
        subject: `${token.app}'s token`,
        consequence:
          "The app can't reach the hub with it from its next request. To reconnect, pair the app again.",
        revoked: `Token for ${token.app} revoked.`,
      };
    case "ci":
      return {
        revokeLabel: `Revoke CI token for ${token.app} (${prefix})`,
        subject: `${token.app}'s CI token`,
        consequence: (
          <>
            <code className="font-mono">koopla test</code> can't check with it
            from its next run. The app itself keeps working.
          </>
        ),
        revoked: `CI token for ${token.app} revoked.`,
      };
  }
}

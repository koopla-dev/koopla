import type { Token } from "@koopla/spec/types";
import type { ReactNode } from "react";
import { issuerHost } from "./oauth.js";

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
 * The words for an app token (BORG-438 spec §3), a CI token (BORG-482
 * spec §3) or an MCP server's token, with or without the bearer token or
 * OAuth sign-in the hub keeps for it (credential spec §5, §8.6). mcp says
 * the token's app is an MCP server. One function, so the row, the
 * confirmation row and the announcement can't disagree.
 */
export function tokenWording(token: Token, mcp = false): TokenWording {
  const prefix = `${token.prefix}…`;
  switch (token.kind) {
    case "app": {
      const revokeLabel = `Revoke token for ${token.app} (${prefix})`;
      const subject = `${token.app}'s token`;
      if (!mcp && token.serverCredential === null)
        return {
          revokeLabel,
          subject,
          consequence:
            "The app can't reach the hub with it from its next request. To reconnect, pair the app again.",
          revoked: `Token for ${token.app} revoked.`,
        };
      const pair = <code className="font-mono">koopla pair --mcp</code>;
      const credential = token.serverCredential;
      if (credential?.kind === "oauth")
        return {
          revokeLabel,
          subject,
          consequence: (
            <>
              The hub stops calling {token.app}'s tools from the next call, and
              deletes its OAuth sign-in for {token.app}. It also asks{" "}
              <bdi className="font-mono text-11-5">
                {issuerHost(credential.issuer ?? credential.origin)}
              </bdi>{" "}
              to revoke that access. To connect it again, pair the server with{" "}
              {pair} and sign in again.
            </>
          ),
          revoked: `Token for ${token.app} revoked, and its OAuth sign-in deleted.`,
        };
      return credential === null
        ? {
            revokeLabel,
            subject,
            consequence: (
              <>
                The hub stops calling {token.app}'s tools from the next call,
                and rules that call them are refused. To connect it again, pair
                the server with {pair}.
              </>
            ),
            revoked: `Token for ${token.app} revoked.`,
          }
        : {
            revokeLabel,
            subject,
            consequence: (
              <>
                The hub stops calling {token.app}'s tools from the next call,
                and deletes the bearer token it keeps for {token.app}. To
                connect it again, pair the server with {pair} and give the token
                again.
              </>
            ),
            revoked: `Token for ${token.app} revoked, and its bearer token deleted.`,
          };
    }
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

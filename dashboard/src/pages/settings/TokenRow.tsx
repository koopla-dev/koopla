import type { Token } from "@koopla/spec/types";
import type { Ref } from "react";
import { fullDateTime, lastUsed, shortDate } from "./format.js";
import { shownScopes } from "./tokens.js";
import { tokenWording } from "./wording.js";

interface TokenRowProps {
  token: Token;
  /** The token's app is an MCP server: labelled "(MCP)", as on the board. */
  mcp: boolean;
  /** Revoked on this visit: struck through, subtle, with no button. */
  revoked: boolean;
  /** A credential line follows: less padding below, so they read as one. */
  joined: boolean;
  now: number;
  expanded: boolean;
  onToggleScopes: () => void;
  /** Undefined for a viewer: there is no Revoke (settings spec §6.2). */
  onRevoke: (() => void) | undefined;
  buttonRef: Ref<HTMLButtonElement>;
}

/**
 * One app or CI token (Settings.dc.html; BORG-438 spec §3's columns). A CI
 * token is an ordinary row: only its words differ (BORG-482 spec §3).
 */
export function TokenRowView({
  token,
  mcp,
  revoked,
  joined,
  now,
  expanded,
  onToggleScopes,
  onRevoke,
  buttonRef,
}: TokenRowProps) {
  const { shown, hidden } = shownScopes(token.scopes, expanded);
  const tone = revoked ? "text-text-subtle" : "";
  const prefix = `${token.prefix}…`;

  return (
    <tr
      className={`grid grid-cols-tokens items-center gap-12 border-t border-border-divider px-20 pt-11 ${joined ? "pb-6" : "pb-11"}`}
    >
      <td className="flex min-w-0 flex-col gap-2">
        <span
          title={mcp ? `${token.app} (MCP)` : token.app}
          className={`truncate text-13-5 ${revoked ? "text-text-subtle line-through" : "text-text-primary"}`}
        >
          {token.app}
          {mcp && <span className="text-text-muted"> (MCP)</span>}
        </span>
        <span className="truncate font-mono text-11-5 text-text-subtle">
          {prefix}
        </span>
      </td>
      <td className="flex min-w-0 flex-wrap items-center gap-6">
        {shown.map((scope) => (
          <span
            key={scope}
            title={scope}
            className={`max-w-full truncate rounded-5 border border-border-tag px-7 py-2 font-mono text-11 ${tone || "text-text-secondary"}`}
          >
            {scope}
          </span>
        ))}
        {hidden > 0 && (
          <button
            type="button"
            onClick={onToggleScopes}
            aria-expanded={expanded}
            aria-label={
              expanded ? undefined : `Show ${String(hidden)} more scopes`
            }
            className="focus-ring rounded-5 border border-dashed border-border-hover px-8 py-2 font-mono text-11 text-text-muted transition-colors duration-200 hover:text-text-primary"
          >
            {expanded ? "Show less" : `+${String(hidden)} more`}
          </button>
        )}
      </td>
      <td className={`text-12-5 ${tone || "text-text-muted"}`}>
        <time dateTime={token.createdAt} title={fullDateTime(token.createdAt)}>
          {shortDate(token.createdAt, now)}
        </time>
      </td>
      <td className="text-12-5 text-text-muted">
        {revoked ? (
          <span className="text-status-danger">Revoked just now</span>
        ) : token.lastUsedAt === null ? (
          "Never"
        ) : (
          <time
            dateTime={token.lastUsedAt}
            title={fullDateTime(token.lastUsedAt)}
          >
            {lastUsed(token.lastUsedAt, now)}
          </time>
        )}
      </td>
      <td className="justify-self-end">
        {!revoked && onRevoke !== undefined && (
          <button
            ref={buttonRef}
            type="button"
            onClick={onRevoke}
            aria-label={tokenWording(token).revokeLabel}
            className="focus-ring h-compact rounded-7 border border-status-danger/55 px-10 text-12 text-status-danger transition duration-200 hover:brightness-110"
          >
            Revoke
          </button>
        )}
      </td>
    </tr>
  );
}

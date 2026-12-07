import type { Token } from "@koopla/spec/types";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  useCallback,
  useLayoutEffect,
  useRef,
  useState,
  type RefObject,
} from "react";
import { ApiError, NetworkError } from "../../api/errors.js";
import {
  appsQuery,
  queryKeys,
  revokeToken,
  tokensQuery,
} from "../../api/queries.js";
import { useClock } from "../../ui/clock.js";
import { useDelayed } from "../../ui/delayed.js";
import { CI_PANEL_ID, CITokenPanel } from "./CITokenPanel.js";
import { ConfirmRow } from "./ConfirmRow.js";
import type { Announce } from "../../features/pairing/announce.js";
import { TokenRowView } from "./TokenRow.js";
import { tokenRows } from "./tokens.js";
import { tokenWording } from "./wording.js";

const LAST_USED_PERIOD = 30_000;

const ROW = "grid grid-cols-tokens items-center gap-12 px-20";
const FULL_WIDTH = "col-span-full p-20";

interface TokensCardProps {
  announce: Announce;
  /** Focus goes here when a revoked row was the last with a button. */
  fallbackFocus: RefObject<HTMLButtonElement | null>;
}

/** A row's Revoke button, Create pairing code, or Create CI token. */
type FocusTarget = { row: string } | typeof CREATE | typeof CI | undefined;
const CREATE = "create";
const CI = "ci";

/** What the open confirmation row is doing. */
type Confirm =
  | { id: string; phase: "asking" }
  | { id: string; phase: "revoking" }
  | { id: string; phase: "failed"; error: string };

/**
 * "App tokens" (Settings.dc.html; BORG-438 spec §3), with Create CI token
 * and its panel (BORG-482 spec §1, §2).
 */
export function TokensCard({ announce, fallbackFocus }: TokensCardProps) {
  const queryClient = useQueryClient();
  const tokens = useQuery(tokensQuery);
  // The shell already loads the apps; an MCP server's token says so.
  const apps = useQuery(appsQuery);
  const mcpApps = new Set(
    (apps.data ?? [])
      .filter((app) => app.transport.kind === "mcp")
      .map((app) => app.app),
  );
  const now = useClock(LAST_USED_PERIOD);
  const showLoading = useDelayed(tokens.isPending);

  // Revoked on this visit: kept until the page unmounts (spec §3, step 3).
  const [revoked, setRevoked] = useState<ReadonlyMap<string, Token>>(
    () => new Map(),
  );
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const [confirm, setConfirm] = useState<Confirm>();
  const [panelOpen, setPanelOpen] = useState(false);
  const ciButton = useRef<HTMLButtonElement>(null);

  const rows = tokenRows(tokens.data ?? [], revoked);
  const active = (tokens.data ?? []).filter((t) => !revoked.has(t.id)).length;

  // Revoke buttons by token id, for focus after the confirmation row.
  const buttons = useRef(new Map<string, HTMLButtonElement>());
  // Where focus goes once the next render is in the DOM: a row's Revoke
  // button, or Create pairing code.
  const focusTarget = useRef<FocusTarget>(undefined);
  const setFocusTarget = (target: FocusTarget) => {
    focusTarget.current = target;
  };
  useLayoutEffect(() => {
    const target = focusTarget.current;
    if (target === undefined) return;
    focusTarget.current = undefined;
    (target === CREATE
      ? fallbackFocus.current
      : target === CI
        ? ciButton.current
        : buttons.current.get(target.row)
    )?.focus();
  });

  const closePanel = useCallback(() => {
    setPanelOpen(false);
    focusTarget.current = CI;
  }, []);

  /** The Revoke button after the given row's, else before it, else Create. */
  const focusAfterRemoving = (id: string) => {
    const live = rows.filter((r) => !r.revoked && r.token.id !== id);
    const at = rows.findIndex((r) => r.token.id === id);
    const next =
      live.find((r) => rows.indexOf(r) > at) ??
      live.filter((r) => rows.indexOf(r) < at).at(-1);
    setFocusTarget(next ? { row: next.token.id } : CREATE);
  };

  const revoke = useMutation({
    mutationFn: (token: Token) => revokeToken(token.id),
    onSuccess: (_, token) => {
      setRevoked((m) => new Map(m).set(token.id, token));
      setConfirm(undefined);
      focusAfterRemoving(token.id);
      announce(tokenWording(token).revoked);
    },
    onError: (err, token) => {
      if (err instanceof ApiError && err.code === "token_not_found") {
        // Another tab or the CLI revoked it first.
        void queryClient.invalidateQueries({ queryKey: queryKeys.tokens });
        setConfirm(undefined);
        focusAfterRemoving(token.id);
        announce("That token is no longer active.");
        return;
      }
      setConfirm({
        id: token.id,
        phase: "failed",
        error:
          err instanceof NetworkError
            ? "Couldn't reach the hub. The token still works."
            : `Couldn't revoke: ${err.message.replace(/\.$/, "")}. The token still works.`,
      });
    },
  });

  const cancel = (id: string) => {
    setConfirm(undefined);
    setFocusTarget({ row: id });
  };

  const toggleScopes = (id: string) => {
    setExpanded((s) => {
      const next = new Set(s);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  };

  return (
    // Not a landmark: the scroll region below is the one named App tokens.
    <section className="tokens-host overflow-hidden rounded-16 border border-border-default bg-bg-surface">
      <div className="flex flex-wrap items-center justify-between gap-x-12 gap-y-8 border-b border-border-row px-20 py-16">
        <h2 className="m-0 text-15 font-semibold tokens-narrow:w-full">
          App tokens
        </h2>
        <div className="flex items-center gap-12 tokens-narrow:w-full tokens-narrow:justify-between">
          {tokens.isSuccess && (
            <span className="text-12-5 text-text-subtle">
              {String(active)} active
            </span>
          )}
          {/* Gone while the panel is open: it has its own Cancel or Done,
              and this can't throw away a secret still on screen. */}
          {!panelOpen && (
            <button
              ref={ciButton}
              type="button"
              onClick={() => {
                setPanelOpen(true);
              }}
              aria-expanded={false}
              aria-controls={CI_PANEL_ID}
              className="focus-ring -my-4 ml-auto h-compact rounded-7 border border-border-control bg-bg-surface px-12 text-12 text-text-secondary transition-colors duration-200 hover:bg-bg-hover"
            >
              Create CI token
            </button>
          )}
        </div>
      </div>
      {panelOpen && (
        <CITokenPanel
          announce={announce}
          revoked={revoked}
          onClose={closePanel}
        />
      )}
      {/* Focusable, so a keyboard can scroll it below 640px (axe
          scrollable-region-focusable). Relative, so the sr-only text inside
          scrolls with it instead of widening the page. */}
      <div
        role="region"
        aria-label="App tokens"
        // eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- a scroll container must take focus to scroll by keyboard (WCAG 2.1.1)
        tabIndex={0}
        className="focus-ring relative overflow-x-auto"
      >
        <table
          aria-busy={tokens.isPending || undefined}
          className="block w-full min-w-token-table border-collapse"
        >
          <caption className="sr-only">App tokens</caption>
          <thead className="block">
            <tr
              className={`${ROW} py-10 font-mono text-11 tracking-40 text-text-subtle uppercase`}
            >
              <th scope="col" className="text-left font-regular">
                App
              </th>
              <th scope="col" className="text-left font-regular">
                Scopes
              </th>
              <th scope="col" className="text-left font-regular">
                Created
              </th>
              <th scope="col" className="text-left font-regular">
                Last used
              </th>
              <th scope="col">
                <span className="sr-only">Actions</span>
              </th>
            </tr>
          </thead>
          <tbody className="block">
            {tokens.isPending &&
              showLoading &&
              [0, 1, 2].map((i) => <SkeletonRow key={i} />)}
            {tokens.isError && (
              <tr className="grid border-t border-border-divider">
                <td className={FULL_WIDTH}>
                  <p className="m-0 text-14 text-text-primary">
                    Couldn't load app tokens.
                  </p>
                  <p className="m-0 mt-4 text-13 text-text-muted">
                    {tokens.error.message}
                  </p>
                  <button
                    type="button"
                    onClick={() => void tokens.refetch()}
                    className="focus-ring mt-12 h-control rounded-8 border border-border-control px-12 text-12 text-text-secondary transition-colors duration-200 hover:bg-bg-hover"
                  >
                    Retry
                  </button>
                </td>
              </tr>
            )}
            {tokens.isSuccess && rows.length === 0 && (
              <tr className="grid border-t border-border-divider">
                <td className={FULL_WIDTH}>
                  <p className="m-0 text-14 text-text-primary">
                    No apps paired yet
                  </p>
                  <p className="m-0 mt-4 text-13 text-text-muted">
                    Create a pairing code above, then run{" "}
                    <code className="font-mono">koopla pair</code> in the app's
                    folder. Its token shows up here.
                  </p>
                </td>
              </tr>
            )}
            {rows.flatMap(({ token, revoked: isRevoked }) => {
              const open = confirm?.id === token.id ? confirm : undefined;
              const row = (
                <TokenRowView
                  key={token.id}
                  token={token}
                  mcp={token.kind === "app" && mcpApps.has(token.app)}
                  revoked={isRevoked}
                  now={now}
                  expanded={expanded.has(token.id)}
                  onToggleScopes={() => {
                    toggleScopes(token.id);
                  }}
                  onRevoke={() => {
                    setConfirm({ id: token.id, phase: "asking" });
                  }}
                  buttonRef={(el) => {
                    if (el) buttons.current.set(token.id, el);
                    else buttons.current.delete(token.id);
                  }}
                />
              );
              if (open === undefined || isRevoked) return [row];
              return [
                row,
                <ConfirmRow
                  key={`${token.id}-confirm`}
                  token={token}
                  pending={open.phase === "revoking" || revoke.isPending}
                  error={open.phase === "failed" ? open.error : undefined}
                  onCancel={() => {
                    cancel(token.id);
                  }}
                  onConfirm={() => {
                    if (revoke.isPending) return;
                    setConfirm({ id: token.id, phase: "revoking" });
                    revoke.mutate(token);
                  }}
                />,
              ];
            })}
          </tbody>
        </table>
      </div>
    </section>
  );
}

function SkeletonRow() {
  const bar = "h-12 rounded-4 bg-bg-control";
  return (
    <tr
      aria-hidden="true"
      className={`${ROW} border-t border-border-divider py-11`}
    >
      <td>
        <div className={`${bar} w-full`} />
      </td>
      <td>
        <div className={`${bar} w-full`} />
      </td>
      <td>
        <div className={`${bar} w-full`} />
      </td>
      <td>
        <div className={`${bar} w-full`} />
      </td>
      <td />
    </tr>
  );
}

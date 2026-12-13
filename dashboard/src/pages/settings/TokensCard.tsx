import type { Token } from "@koopla/spec/types";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  useCallback,
  useEffect,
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
import { hostOf, originOf, savedAnnouncement } from "./credential.js";
import {
  CredentialLine,
  type CredentialLineKind,
  type PanelKind,
} from "./CredentialLine.js";
import { CredentialPanel } from "./CredentialPanel.js";
import { signedInAnnouncement } from "./oauth.js";
import { SignInPanel, type PendingSignIn } from "./SignInPanel.js";
import type { Announce } from "../../features/pairing/announce.js";
import {
  announceForbidden,
  Forbidden,
  useGuard,
} from "../../features/roles/guard.js";
import { useCan } from "../../features/roles/useYou.js";
import { TokenRowView } from "./TokenRow.js";
import { servingTokens, tokenRows } from "./tokens.js";
import { tokenWording } from "./wording.js";

const LAST_USED_PERIOD = 30_000;

const ROW = "grid grid-cols-tokens items-center gap-12 px-20";
const FULL_WIDTH = "col-span-full p-20";

interface TokensCardProps {
  announce: Announce;
  /** Focus goes here when a revoked row was the last with a button. */
  fallbackFocus: RefObject<HTMLButtonElement | null>;
}

/**
 * A row's Revoke button, the credential line's button for a panel, Create
 * pairing code, or Create CI token.
 */
type FocusTarget =
  | { row: string }
  | { credential: string; panel: PanelKind }
  | typeof CREATE
  | typeof CI
  | undefined;
const CREATE = "create";
const CI = "ci";

/** What the open confirmation row is doing. */
type Confirm =
  | { id: string; phase: "asking" }
  | { id: string; phase: "revoking" }
  | { id: string; phase: "failed"; error: string };

/** The credential panel open under a row: one at a time (spec §3, §8.3). */
interface OpenPanel {
  token: string;
  panel: PanelKind;
}

const buttonKey = (token: string, panel: PanelKind) => `${token} ${panel}`;

/**
 * "App tokens" (Settings.dc.html; BORG-438 spec §3), with Create CI token
 * and its panel (BORG-482 spec §1, §2), and an MCP server's bearer token or
 * OAuth sign-in under its token's row (credential spec §1, §8).
 */
export function TokensCard({ announce, fallbackFocus }: TokensCardProps) {
  const queryClient = useQueryClient();
  const guard = useGuard();
  // Creating and revoking tokens, and an MCP server's credential, are for
  // editors and owners (settings spec §6.2): a viewer keeps the table.
  const mayEdit = useCan()("editor");
  const tokens = useQuery(tokensQuery);
  // The shell already loads the apps; an MCP server's token says so.
  const apps = useQuery(appsQuery);
  const mcpApps = new Set(
    (apps.data ?? [])
      .filter((app) => app.transport.kind === "mcp")
      .map((app) => app.app),
  );
  // The current host of each MCP server the hub reaches at a url: only
  // their serving tokens can take a bearer token (credential spec §1).
  const hosts = new Map<string, string>();
  for (const app of apps.data ?? []) {
    const origin =
      app.transport.kind === "mcp" && app.transport.url !== undefined
        ? originOf(app.transport.url)
        : undefined;
    if (origin !== undefined) hosts.set(app.app, hostOf(origin));
  }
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
  // The row whose credential panel is open, and which: one at a time (spec §3).
  const [credentialFor, setCredentialFor] = useState<OpenPanel>();
  // Sign-ins whose panel closed while they were pending, by token: the hub
  // still finishes them, and the line and the live region say so (§8.3).
  const pendingSignIns = useRef(new Map<string, PendingSignIn>());
  useEffect(() => {
    const signIns = pendingSignIns.current;
    for (const [id, pending] of signIns) {
      if (Date.now() > pending.until) {
        signIns.delete(id);
        continue;
      }
      const token = tokens.data?.find((t) => t.id === id);
      const credential = token?.serverCredential;
      if (
        token === undefined ||
        credential?.kind !== "oauth" ||
        credential.setAt === pending.before
      )
        continue;
      signIns.delete(id);
      announce(signedInAnnouncement(token.app));
    }
  }, [tokens.data, announce]);

  const rows = tokenRows(tokens.data ?? [], revoked);
  const active = (tokens.data ?? []).filter((t) => !revoked.has(t.id));
  // Until the apps load, no row is known to serve an MCP server (spec §1).
  const serving =
    apps.data === undefined
      ? new Set<string>()
      : servingTokens(active, (app) => hosts.has(app));

  /** The token's app is an MCP server, for its words (spec §5). */
  const isMcp = (token: Token) =>
    token.kind === "app" &&
    (mcpApps.has(token.app) || token.serverCredential !== null);

  /** What the token's credential line shows, if it has one (spec §1). */
  const lineOf = (
    token: Token,
    isRevoked: boolean,
  ): CredentialLineKind | undefined => {
    if (isRevoked)
      return token.serverCredential === null ? undefined : { kind: "deleted" };
    if (serving.has(token.id)) return { kind: "serving" };
    if (token.serverCredential !== null) return { kind: "state" };
    return undefined;
  };

  // Revoke buttons by token id, for focus after the confirmation row.
  const buttons = useRef(new Map<string, HTMLButtonElement>());
  // The credential lines' buttons by token id and panel, for focus after it.
  const credentialButtons = useRef(new Map<string, HTMLButtonElement>());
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
        : "credential" in target
          ? credentialButtons.current.get(
              buttonKey(target.credential, target.panel),
            )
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
    mutationFn: (token: Token) => guard(() => revokeToken(token.id)),
    onSuccess: (_, token) => {
      setRevoked((m) => new Map(m).set(token.id, token));
      setConfirm(undefined);
      setCredentialFor((open) => (open?.token === token.id ? undefined : open));
      focusAfterRemoving(token.id);
      announce(tokenWording(token, isMcp(token)).revoked);
    },
    onError: (err, token) => {
      announceForbidden(err, announce);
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
          err instanceof Forbidden
            ? err.message
            : err instanceof NetworkError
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
              {String(active.length)} active
            </span>
          )}
          {/* Gone while the panel is open: it has its own Cancel or Done,
              and this can't throw away a secret still on screen. */}
          {mayEdit && !panelOpen && (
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
      {mayEdit && panelOpen && (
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
              const line = lineOf(token, isRevoked);
              const panel =
                mayEdit &&
                line?.kind === "serving" &&
                credentialFor?.token === token.id
                  ? credentialFor.panel
                  : undefined;
              const credentialOpen = panel !== undefined;
              const closeCredential = (closed: PanelKind) => {
                setCredentialFor(undefined);
                // The sign-in's Close goes to the line's first button,
                // which is always the sign-in's (spec §8.5).
                setFocusTarget({ credential: token.id, panel: closed });
              };
              const onGone = () => {
                void queryClient.invalidateQueries({
                  queryKey: queryKeys.tokens,
                });
                setCredentialFor(undefined);
                focusAfterRemoving(token.id);
                announce(
                  "That token is no longer active, so nothing was stored.",
                );
              };
              return [
                <TokenRowView
                  key={token.id}
                  token={token}
                  mcp={token.kind === "app" && mcpApps.has(token.app)}
                  revoked={isRevoked}
                  joined={line !== undefined}
                  now={now}
                  expanded={expanded.has(token.id)}
                  onToggleScopes={() => {
                    toggleScopes(token.id);
                  }}
                  onRevoke={
                    mayEdit
                      ? () => {
                          // Revoke closes the row's panel and drops its value.
                          if (credentialOpen) setCredentialFor(undefined);
                          setConfirm({ id: token.id, phase: "asking" });
                        }
                      : undefined
                  }
                  buttonRef={(el) => {
                    if (el) buttons.current.set(token.id, el);
                    else buttons.current.delete(token.id);
                  }}
                />,
                line && (
                  <CredentialLine
                    key={`${token.id}-credential`}
                    token={token}
                    line={line}
                    host={hosts.get(token.app)}
                    now={now}
                    open={credentialOpen}
                    mayEdit={mayEdit}
                    onOpen={(opened) => {
                      // A new sign-in panel speaks for its own sign-in.
                      if (opened === "oauth")
                        pendingSignIns.current.delete(token.id);
                      setCredentialFor({ token: token.id, panel: opened });
                      if (open !== undefined && open.phase !== "revoking")
                        setConfirm(undefined);
                    }}
                    buttonRef={(kind) => (el) => {
                      const key = buttonKey(token.id, kind);
                      if (el) credentialButtons.current.set(key, el);
                      else credentialButtons.current.delete(key);
                    }}
                  />
                ),
                panel === "bearer" && (
                  <CredentialPanel
                    key={`${token.id}-panel`}
                    token={token}
                    host={hosts.get(token.app)}
                    announce={announce}
                    onClose={() => {
                      closeCredential("bearer");
                    }}
                    onSaved={(sync) => {
                      closeCredential("bearer");
                      announce(savedAnnouncement(token.app, sync));
                    }}
                    onGone={onGone}
                  />
                ),
                panel === "oauth" && (
                  <SignInPanel
                    key={`${token.id}-sign-in`}
                    token={token}
                    host={hosts.get(token.app)}
                    now={now}
                    announce={announce}
                    onClose={(pending) => {
                      if (pending)
                        pendingSignIns.current.set(token.id, pending);
                      closeCredential("oauth");
                    }}
                    onGone={onGone}
                  />
                ),
                mayEdit && open !== undefined && !isRevoked && (
                  <ConfirmRow
                    key={`${token.id}-confirm`}
                    token={token}
                    mcp={isMcp(token)}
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
                  />
                ),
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

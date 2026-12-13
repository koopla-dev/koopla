import type { ServerCredential, Token } from "@koopla/spec/types";
import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
  type Ref,
} from "react";
import type { Announce } from "../../features/pairing/announce.js";
import { useDelayed } from "../../ui/delayed.js";
import { Icon } from "../../ui/Icon.js";
import { PRIMARY, SECONDARY } from "./buttons.js";
import { credentialPanelId } from "./CredentialLine.js";
import { When } from "./CredentialState.js";
import { timeOrDate } from "./format.js";
import {
  callbackElsewhere,
  currentStays,
  issuerHost,
  type CallbackElsewhere,
} from "./oauth.js";
import { useSignIn } from "./useSignIn.js";

/**
 * A sign-in the panel left pending when it closed: the card announces it
 * if the token's line shows a new sign-in before until (spec §8.3, Close).
 */
export interface PendingSignIn {
  /** The stored grant's setAt when the panel opened, if it was one. */
  before: string | undefined;
  /** The sign-in's expiresAt, in ms. */
  until: number;
}

interface SignInPanelProps {
  token: Token;
  /** The app's current host, as hostOf writes it; undefined when unknown. */
  host: string | undefined;
  now: number;
  announce: Announce;
  /** Cancel, Close, Done or Esc; pending when the sign-in may still finish. */
  onClose: (pending: PendingSignIn | undefined) => void;
  /** 404 token_not_found: the token is no longer active. */
  onGone: () => void;
}

const HEADING = "m-0 text-14 font-semibold text-text-primary outline-none";
const STRONG = "font-semibold text-text-primary";

/**
 * Signs the hub in to an MCP server's authorization server with OAuth
 * (credential spec §8.3), under its token's credential line. Its four
 * phases: starting, ready (then waiting), done and failed. The sign-in
 * opens in a new tab through a link, not window.open, which browsers block
 * after an await (ADR-0034 §13). Closing it doesn't stop the sign-in.
 */
export function SignInPanel({
  token,
  host,
  now,
  announce,
  onClose,
  onGone,
}: SignInPanelProps) {
  // The credential when it opened: its words, and what a failure keeps.
  const [stored] = useState<ServerCredential | null>(token.serverCredential);
  const ctx = { app: token.app, host, stored };
  const { state, retry, followed } = useSignIn({
    tokenId: token.id,
    ctx,
    announce,
    onGone,
  });

  const panel = useRef<HTMLElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const link = useRef<HTMLAnchorElement>(null);
  const tryAgain = useRef<HTMLButtonElement>(null);
  const headingId = useId();

  const server =
    host === undefined ? "the server" : <bdi className={STRONG}>{host}</bdi>;

  // After the 200 ms loading delay: where the hub is looking (phase 1).
  const late = useDelayed(state.phase === "starting");
  useEffect(() => {
    if (late) announce(`Finding where ${host ?? "the server"} signs in…`);
  }, [late, announce, host]);

  // Focus by phase (spec §8.5): the heading while starting and once done,
  // the link once it is ready, Try again after a failure.
  const phase = state.phase;
  useLayoutEffect(() => {
    if (phase === "starting" || phase === "done") heading.current?.focus();
    else if (phase === "ready") link.current?.focus();
    else tryAgain.current?.focus();
  }, [phase]);

  const close = () => {
    onClose(
      state.phase === "ready"
        ? {
            before: stored?.kind === "oauth" ? stored.setAt : undefined,
            until: new Date(state.consent.expiresAt).getTime(),
          }
        : undefined,
    );
  };
  const closeRef = useRef(close);
  useEffect(() => {
    closeRef.current = close;
  });

  // Esc works as Cancel, Close or Done, in every phase.
  useEffect(() => {
    const el = panel.current;
    if (el === null) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      closeRef.current();
    };
    el.addEventListener("keydown", onKey);
    return () => {
      el.removeEventListener("keydown", onKey);
    };
  }, []);

  const app = <bdi className="font-mono">{token.app}</bdi>;
  const title =
    state.phase === "done" ? (
      <>
        <span aria-hidden="true" className="text-accent-fg">
          ✓{" "}
        </span>
        Signed in to {app} with OAuth
      </>
    ) : (
      <>Sign in to {app} with OAuth</>
    );

  return (
    <tr className="grid">
      <td colSpan={5} className="col-span-full tokens-span p-0">
        <section
          ref={panel}
          id={credentialPanelId(token.id)}
          aria-labelledby={headingId}
          aria-busy={state.phase === "starting" || undefined}
          className="animate-token-panel border-y border-border-row bg-bg-canvas px-20 py-16 motion-reduce:animate-none"
        >
          <h3 id={headingId} ref={heading} tabIndex={-1} className={HEADING}>
            {title}
          </h3>
          {state.phase === "starting" && (
            <>
              {late && (
                <p className="m-0 mt-4 text-13 text-text-muted">
                  Finding where {server} signs in…
                </p>
              )}
              <Buttons>
                <button type="button" onClick={close} className={SECONDARY}>
                  Cancel
                </button>
              </Buttons>
            </>
          )}
          {state.phase === "ready" && (
            <Ready
              app={token.app}
              issuer={issuerHost(state.consent.issuer)}
              authorizationUrl={state.consent.authorizationUrl}
              expiresAt={state.consent.expiresAt}
              now={now}
              stays={currentStays(stored)}
              elsewhere={callbackElsewhere(
                state.consent.redirectUri,
                window.location.origin,
              )}
              waiting={state.waiting}
              linkRef={link}
              onFollow={followed}
              onClose={close}
            />
          )}
          {state.phase === "done" && (
            <>
              <p className="m-0 mt-4 text-13 text-text-secondary">
                The hub now calls {token.app}'s tools with access from{" "}
                <bdi className={STRONG}>{issuerHost(state.consent.issuer)}</bdi>
                .
              </p>
              <Buttons>
                <button type="button" onClick={close} className={SECONDARY}>
                  Done
                </button>
              </Buttons>
            </>
          )}
          {/* Always in the DOM, so a failure is announced as it appears. */}
          <div
            role="alert"
            className="mt-8 text-12 text-status-danger empty:sr-only"
          >
            {state.phase === "failed" && state.message}
          </div>
          {state.phase === "failed" && (
            <Buttons>
              <button
                ref={tryAgain}
                type="button"
                onClick={retry}
                className={PRIMARY}
              >
                Try again
              </button>
              <button type="button" onClick={close} className={SECONDARY}>
                Close
              </button>
            </Buttons>
          )}
        </section>
      </td>
    </tr>
  );
}

/** A phase's buttons, aligned right. */
function Buttons({ children }: { children: ReactNode }) {
  return <div className="mt-14 flex justify-end gap-8">{children}</div>;
}

interface ReadyProps {
  app: string;
  /** The authorization server's host. */
  issuer: string;
  authorizationUrl: string;
  expiresAt: string;
  now: number;
  /** The ready line's last sentence, by the current credential. */
  stays: string;
  elsewhere: CallbackElsewhere | undefined;
  waiting: boolean;
  linkRef: Ref<HTMLAnchorElement>;
  onFollow: () => void;
  onClose: () => void;
}

/** Phase 2: the link to the authorization server, then waiting (spec §8.3). */
function Ready({
  app,
  issuer,
  authorizationUrl,
  expiresAt,
  now,
  stays,
  elsewhere,
  waiting,
  linkRef,
  onFollow,
  onClose,
}: ReadyProps) {
  const at = <bdi className={STRONG}>{issuer}</bdi>;
  return (
    <>
      <p className="m-0 mt-4 text-13 text-text-muted">
        The hub signs in at {at} as you, and calls {app}'s tools with the access
        you allow.{stays}
      </p>
      {elsewhere !== undefined && <AddressNote elsewhere={elsewhere} />}
      <div className="mt-14 flex flex-wrap items-center gap-8">
        {/* noopener keeps the authorization server's page from reaching the
            dashboard, noreferrer keeps the dashboard's address out of its
            logs (ADR-0034 §13). */}
        <a
          ref={linkRef}
          href={authorizationUrl}
          target="_blank"
          rel="noopener noreferrer"
          onClick={onFollow}
          onAuxClick={onFollow}
          className={`${PRIMARY} inline-flex items-center no-underline`}
        >
          {/* One flex item, so the spaces between the words stay. */}
          <span>
            Open <bdi>{issuer}</bdi>
            <span aria-hidden="true"> ↗</span>{" "}
            <span className="sr-only">to sign in (opens in a new tab)</span>
          </span>
        </a>
        <button
          type="button"
          onClick={onClose}
          className={`${SECONDARY} ml-auto`}
        >
          Close
        </button>
      </div>
      <p className="m-0 mt-6 text-12 text-text-subtle">
        Opens in a new tab, and works once, until{" "}
        <When iso={expiresAt}>{timeOrDate(expiresAt, now)}</When>.
      </p>
      {waiting && (
        <p className="m-0 mt-10 text-12 text-text-muted">
          Waiting for you to sign in at {at}…
        </p>
      )}
    </>
  );
}

/**
 * The browser may be sent where the hub isn't (spec §8.3's address note).
 * The flag's address is this dashboard's origin: it is served at the root.
 */
function AddressNote({ elsewhere }: { elsewhere: CallbackElsewhere }) {
  const goes = <bdi className="font-semibold">{elsewhere.goes}</bdi>;
  const here = <bdi className="font-semibold">{elsewhere.here}</bdi>;
  const flag = (
    <code className="font-mono text-12 break-all text-text-secondary">
      --public-url {window.location.origin}
    </code>
  );
  return (
    <p className="m-0 mt-10 flex items-start gap-6 text-13 text-text-primary">
      <span className="mt-2 text-status-warning">
        <Icon name="info" size={13} />
      </span>
      <span className="min-w-0 break-words">
        {elsewhere.loopback ? (
          <>
            After the sign-in, your browser goes to {goes}, the hub's own
            machine, but this dashboard is open at {here}. If this browser isn't
            on that machine, restart the hub with {flag}.
          </>
        ) : (
          <>
            After the sign-in, your browser goes to {goes}, but this dashboard
            is open at {here}. If this browser can't reach the hub there,
            restart the hub with {flag}.
          </>
        )}
      </span>
    </p>
  );
}

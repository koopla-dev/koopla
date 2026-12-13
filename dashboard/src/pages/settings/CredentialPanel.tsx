import type { McpSync, ServerCredential, Token } from "@koopla/spec/types";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type SyntheticEvent,
  type ReactNode,
} from "react";
import { queryKeys, setServerCredential } from "../../api/queries.js";
import type { Announce } from "../../features/pairing/announce.js";
import {
  announceForbidden,
  Forbidden,
  useGuard,
} from "../../features/roles/guard.js";
import { useDelayed } from "../../ui/delayed.js";
import { Icon } from "../../ui/Icon.js";
import { PRIMARY, SECONDARY } from "./buttons.js";
import {
  bearerProblem,
  hostOf,
  listedSentence,
  pausedSentence,
  saveFailure,
  savedAnnouncement,
} from "./credential.js";
import { credentialPanelId } from "./CredentialLine.js";

interface CredentialPanelProps {
  token: Token;
  /** The app's current host, as hostOf writes it; undefined when unknown. */
  host: string | undefined;
  announce: Announce;
  /** Cancel, Esc or Done: the card closes the panel and focuses its button. */
  onClose: () => void;
  /** Saved, nothing paused: the card closes the panel and announces it. */
  onSaved: (sync: McpSync) => void;
  /** 404: the token is no longer active. */
  onGone: () => void;
}

const HEADING = "m-0 text-14 font-semibold text-text-primary outline-none";
const STRONG = "font-semibold text-text-primary";

/**
 * Set or Replace an MCP server's bearer token (credential spec §3), under
 * its token's credential line. The value lives only in the input's state:
 * the mutation's variables are the token id, and mutationFn reads the value
 * from a ref as it sends the PUT, so neither cache ever holds it. Closing the
 * panel for any reason unmounts it and drops the value (§3.6).
 */
export function CredentialPanel({
  token,
  host,
  announce,
  onClose,
  onSaved,
  onGone,
}: CredentialPanelProps) {
  const queryClient = useQueryClient();
  const guard = useGuard();
  // The state when it opened: a save refetches the row under the panel.
  const [stored] = useState(token.serverCredential);
  const [value, setValue] = useState("");
  const [shown, setShown] = useState(false);
  const [error, setError] = useState<ReactNode>();
  const [invalid, setInvalid] = useState(false);
  const [saved, setSaved] = useState<McpSync>();
  const [failures, setFailures] = useState(0);

  const panel = useRef<HTMLElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const headingId = useId();
  const inputId = useId();
  const errorId = useId();
  const helpId = useId();

  // The value on its way into the PUT, and only until it is sent.
  const secret = useRef<string>(undefined);
  const save = useMutation({
    mutationFn: (id: string): Promise<McpSync> => {
      const bearer = secret.current ?? "";
      secret.current = undefined;
      return guard(() => setServerCredential(id, bearer));
    },
    // The PUT answers with the sync, not the token: Saving… stays until
    // the tokens are refetched, so the line never shows the old state.
    onSuccess: async (sync) => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.apps });
      await queryClient.invalidateQueries({ queryKey: queryKeys.tokens });
      setValue("");
      setError(undefined);
      if (sync.rules.paused.length === 0) {
        onSaved(sync);
        return;
      }
      setSaved(sync);
      announce(savedAnnouncement(token.app, sync));
    },
    onError: (err) => {
      secret.current = undefined;
      if (err instanceof Forbidden) {
        announceForbidden(err, announce);
        setError(err.message);
        setFailures((n) => n + 1);
        return;
      }
      const failure = saveFailure(err, {
        app: token.app,
        host,
        stored: stored?.kind,
      });
      if (failure.kind === "signedOut") return;
      if (failure.kind === "gone") {
        onGone();
        return;
      }
      for (const key of failure.refetch)
        void queryClient.invalidateQueries({ queryKey: queryKeys[key] });
      setError(failure.message);
      setFailures((n) => n + 1);
    },
  });
  const pending = save.isPending;

  // After the 200 ms loading delay: the check is under way (spec §3.3).
  const checking = useDelayed(pending);
  useEffect(() => {
    if (checking) announce(`Checking it with ${host ?? "the server"}…`);
  }, [checking, announce, host]);

  useEffect(() => {
    input.current?.focus();
  }, []);

  // A failed save: the input, its value selected, so a paste replaces it.
  useLayoutEffect(() => {
    if (failures === 0) return;
    input.current?.focus();
    input.current?.select();
  }, [failures]);

  // Saved with rules paused: the "… saved" heading (spec §4).
  useLayoutEffect(() => {
    if (saved !== undefined) heading.current?.focus();
  }, [saved]);

  // Esc works like Cancel, unless a save is in flight; like Done once saved.
  useEffect(() => {
    const el = panel.current;
    if (el === null) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      if (!pending) onClose();
    };
    el.addEventListener("keydown", onKey);
    return () => {
      el.removeEventListener("keydown", onKey);
    };
  }, [onClose, pending]);

  const onSubmit = (e: SyntheticEvent) => {
    e.preventDefault();
    if (pending) return;
    const bearer = value.trim();
    const problem = bearerProblem(bearer);
    if (problem !== undefined) {
      setError(problem);
      setInvalid(true);
      input.current?.focus();
      return;
    }
    setError(undefined);
    setInvalid(false);
    secret.current = bearer;
    save.mutate(token.id);
  };

  const app = <bdi className="font-mono">{token.app}</bdi>;
  const at =
    host === undefined ? "the server" : <bdi className={STRONG}>{host}</bdi>;

  return (
    <tr className="grid">
      <td colSpan={5} className="col-span-full tokens-span p-0">
        <section
          ref={panel}
          id={credentialPanelId(token.id)}
          aria-labelledby={headingId}
          aria-busy={pending || undefined}
          className="animate-token-panel border-y border-border-row bg-bg-canvas px-20 py-16 motion-reduce:animate-none"
        >
          {saved ? (
            <>
              <h3
                id={headingId}
                ref={heading}
                tabIndex={-1}
                className={HEADING}
              >
                <span aria-hidden="true" className="text-accent-fg">
                  ✓{" "}
                </span>
                Bearer token for {app} saved
              </h3>
              <p className="m-0 mt-4 text-13 text-text-secondary">
                {listedSentence(saved)}{" "}
                {pausedSentence(token.app, saved.rules.paused.length)}
              </p>
              <ul className="m-0 mt-10 flex list-disc flex-col gap-4 pl-16 text-12-5 text-text-muted">
                {saved.rules.paused.map((paused) => (
                  <li key={paused.rule}>
                    <Link
                      to="/rules/$id"
                      params={{ id: paused.rule }}
                      className="focus-ring rounded-2 font-mono break-all text-accent-fg underline"
                    >
                      {paused.rule}
                    </Link>
                  </li>
                ))}
              </ul>
              <div className="mt-14 flex justify-end">
                <button type="button" onClick={onClose} className={SECONDARY}>
                  Done
                </button>
              </div>
            </>
          ) : (
            <>
              <h3
                id={headingId}
                ref={heading}
                tabIndex={-1}
                className={HEADING}
              >
                Bearer token for {app}
              </h3>
              <p className="m-0 mt-4 text-13 text-text-muted">
                The hub sends it to {at} with every request, and keeps it
                sealed: nobody can read it back, here or through the API.
                {stored !== null &&
                  (stored.kind === "oauth"
                    ? " The current sign-in stays until this one works."
                    : " The current token stays until this one works.")}
              </p>
              {(stored?.state === "unreadable" ||
                stored?.state === "other_origin") && (
                <StateNote stored={stored} app={token.app} host={host} />
              )}
              <form noValidate onSubmit={onSubmit}>
                <label
                  htmlFor={inputId}
                  className="mt-14 mb-6 block text-12 text-text-muted"
                >
                  Bearer token
                </label>
                <div className="flex flex-wrap items-center gap-8">
                  <div className="flex w-full min-w-0 gap-8 wide:w-auto">
                    <input
                      ref={input}
                      id={inputId}
                      name="bearer"
                      type={shown ? "text" : "password"}
                      autoComplete="off"
                      spellCheck={false}
                      autoCapitalize="off"
                      autoCorrect="off"
                      placeholder="Paste the token"
                      value={value}
                      readOnly={pending}
                      aria-invalid={invalid || undefined}
                      aria-describedby={
                        error === undefined ? helpId : `${errorId} ${helpId}`
                      }
                      onChange={(e) => {
                        setValue(e.target.value);
                        setError(undefined);
                        setInvalid(false);
                      }}
                      className="focus-ring h-32 min-w-0 flex-1 rounded-8 border border-border-field bg-bg-canvas px-10 font-mono text-12-5 text-text-primary placeholder:text-text-subtle wide:w-bearer-field wide:flex-initial"
                    />
                    <button
                      type="button"
                      aria-label={
                        shown ? "Hide bearer token" : "Show bearer token"
                      }
                      onClick={() => {
                        setShown((s) => !s);
                      }}
                      className="focus-ring h-32 shrink-0 rounded-8 border border-border-control px-12 text-12 text-text-secondary transition-colors duration-200 hover:bg-bg-hover"
                    >
                      {shown ? "Hide" : "Show"}
                    </button>
                  </div>
                  <div className="ml-auto flex gap-8">
                    <button
                      type="button"
                      onClick={() => {
                        if (!pending) onClose();
                      }}
                      aria-disabled={pending || undefined}
                      className={SECONDARY}
                    >
                      Cancel
                    </button>
                    <button
                      type="submit"
                      aria-disabled={pending || undefined}
                      className={PRIMARY}
                    >
                      {pending ? "Saving…" : "Save token"}
                    </button>
                  </div>
                </div>
                {checking && (
                  <p className="m-0 mt-8 text-12 text-text-muted">
                    Checking it with {at}…
                  </p>
                )}
                <div
                  id={errorId}
                  role="alert"
                  className="mt-8 text-12 text-status-danger empty:sr-only"
                >
                  {error}
                </div>
                <p id={helpId} className="m-0 mt-6 text-12 text-text-subtle">
                  Paste the token alone, without "Bearer ". Give the hub one
                  that can do only what your rules need.
                </p>
              </form>
            </>
          )}
        </section>
      </td>
    </tr>
  );
}

interface StateNoteProps {
  stored: ServerCredential;
  app: string;
  host: string | undefined;
}

/**
 * Why the stored credential isn't sent, for unreadable and other_origin:
 * §3.1's words for a bearer token, §8.2's for a sign-in.
 */
function StateNote({ stored, app, host }: StateNoteProps) {
  const signIn = stored.kind === "oauth";
  const what = signIn ? "sign-in" : "token";
  return (
    <p className="m-0 mt-10 flex items-start gap-6 text-13 text-text-primary">
      <span className="mt-2 text-status-warning">
        <Icon name="info" size={13} />
      </span>
      {stored.state === "unreadable" ? (
        <span className="min-w-0">
          The hub can't open the stored {what}: it was sealed with another key
          file. If the hub started with the wrong{" "}
          <code className="font-mono text-12 text-text-secondary">
            --sealing-key-file
          </code>
          , restart it with the right one and the {what} comes back.{" "}
          {signIn
            ? "Otherwise, paste a bearer token here, or close this and sign in again."
            : "If the key file is lost, paste the token again here."}
        </span>
      ) : (
        <span className="min-w-0 break-words">
          The stored {what} was given for{" "}
          <bdi className={STRONG}>{hostOf(stored.origin)}</bdi>, and {app}{" "}
          {host === undefined ? (
            "has moved"
          ) : (
            <>
              is now at <bdi className={STRONG}>{host}</bdi>
            </>
          )}
          , so the hub doesn't send it there. Paste a token for the new address
          {signIn ? ", or close this and sign in again." : "."}
        </span>
      )}
    </p>
  );
}

import {
  useEffect,
  useId,
  useRef,
  useState,
  type SubmitEvent,
  type ReactNode,
} from "react";
import { createSession } from "../api/client.js";
import { ApiError, NetworkError } from "../api/errors.js";
import { useHubStatus, useRecheck, useSignedIn } from "../live/live.js";
import { Icon } from "../ui/Icon.js";
import { PageHeader } from "../ui/PageHeader.js";
import { readSignInToken, type TokenProblem } from "./signInToken.js";

const Code = ({ children }: { children: string }) => (
  <code className="font-mono text-12 text-text-secondary">{children}</code>
);

const PROBLEM_TEXT: Record<TokenProblem, ReactNode> = {
  empty: "Paste your token first.",
  appToken: (
    <>
      That&apos;s an app token. Sign in with your own token, which starts with{" "}
      <code className="font-mono">kpl_mem_</code>.
    </>
  ),
  invite: (
    <>
      That&apos;s an invite, not a token. Open the invite link to join the hub.
    </>
  ),
  malformed: (
    <>
      That isn&apos;t a sign-in token. Yours starts with{" "}
      <code className="font-mono">kpl_mem_</code>, the operator&apos;s with{" "}
      <code className="font-mono">kpl_op_</code>, then 64 letters and digits.
    </>
  ),
};

/** What the error line says when the hub didn't create a session (spec §3). */
function failureText(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.status === 401)
      return "The hub didn't accept this token. If an owner reset your sign-in, open the new link they sent you.";
    if (error.status === 403 && error.code === "cross_origin")
      return "The hub only accepts sign-in from its own address. Open the dashboard at the address koopla-hub serves, then try again.";
    return `The hub couldn't sign you in (error ${String(error.status)}). Try again in a moment.`;
  }
  if (error instanceof NetworkError)
    return "Couldn't reach the hub. Check that koopla-hub is still running, then try again.";
  throw error;
}

/**
 * The error line when the hub refused the sign-in link the page was opened
 * with (ADR-0036 §9). Provisional words: the Designer adds this case to the
 * copy table of dashboard-sign-in.md §3.
 */
export const signInLinkRefused =
  "That sign-in link has expired or was already used. Sign in with your token instead.";

/** What the error line says when the hub refused a sign-in link. */
function linkFailureText(error: unknown): string {
  return error instanceof ApiError && error.status === 401
    ? signInLinkRefused
    : failureText(error);
}

interface Failure {
  text: ReactNode;
  /** Counts failures, so a repeated message is announced again. */
  n: number;
}

/**
 * The sign-in panel (BORG-445 sign-in spec §3): what main shows on every
 * page while the dashboard is signed out. It trades the operator token for a
 * session cookie and keeps the token no longer than that request. focusField
 * puts focus in the field on mount: on a first load, not after a session
 * ended (spec §4, §5). A refused sign-in link shows as its first error.
 */
export function SignIn({ focusField }: { focusField: boolean }) {
  const signedIn = useSignedIn();
  const recheck = useRecheck();
  const { refusedLink } = useHubStatus();
  const [value, setValue] = useState("");
  const [shown, setShown] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [failure, setFailure] = useState<Failure | undefined>(() =>
    refusedLink ? { text: linkFailureText(refusedLink), n: 1 } : undefined,
  );
  const input = useRef<HTMLInputElement>(null);
  const id = useId();
  const ids = {
    title: `${id}-title`,
    input: `${id}-token`,
    error: `${id}-error`,
    help: `${id}-help`,
  };

  // Back on this tab: another tab may have signed in (spec §5).
  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState === "visible") recheck();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [recheck]);

  const fail = (text: ReactNode) => {
    setFailure((f) => ({ text, n: (f?.n ?? 0) + 1 }));
    input.current?.focus();
  };

  const submit = async (e: SubmitEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (submitting) return;
    const read = readSignInToken(value);
    if ("problem" in read) {
      fail(PROBLEM_TEXT[read.problem]);
      return;
    }
    setSubmitting(true);
    try {
      await createSession(read.token);
    } catch (error) {
      setSubmitting(false);
      fail(failureText(error));
      return;
    }
    // The panel unmounts with the token in its state, and the shell moves
    // focus to the page's h1.
    signedIn();
  };

  return (
    <>
      <PageHeader
        title="Sign in"
        subtitle="Paste your token to open this hub's dashboard."
        titleId={ids.title}
      />
      <form
        noValidate
        aria-labelledby={ids.title}
        aria-busy={submitting}
        onSubmit={(e) => void submit(e)}
        className="flex w-sign-in max-w-full flex-col gap-18 rounded-16 border border-border-default bg-bg-surface p-22"
      >
        <div className="flex flex-col">
          <label htmlFor={ids.input} className="text-13 text-text-muted">
            Token
          </label>
          <div className="mt-6 flex gap-8">
            <input
              ref={input}
              id={ids.input}
              // Pasting the token is the only thing to do here (spec §5).
              // eslint-disable-next-line jsx-a11y/no-autofocus -- see above
              autoFocus={focusField}
              type={shown ? "text" : "password"}
              name="token"
              autoComplete="current-password"
              spellCheck={false}
              autoCapitalize="off"
              autoCorrect="off"
              placeholder="kpl_mem_…"
              value={value}
              readOnly={submitting}
              aria-invalid={failure ? true : undefined}
              aria-describedby={failure ? `${ids.error} ${ids.help}` : ids.help}
              onChange={(e) => {
                setValue(e.target.value);
                setFailure(undefined);
              }}
              className={`focus-ring h-field min-w-0 flex-1 rounded-9 border bg-bg-canvas px-12 font-mono text-13 text-text-primary placeholder:text-text-subtle ${failure ? "border-status-danger" : "border-border-field"}`}
            />
            <button
              type="button"
              aria-label={shown ? "Hide token" : "Show token"}
              onClick={() => {
                setShown((s) => !s);
              }}
              className="focus-ring h-field shrink-0 rounded-9 border border-border-control px-12 text-13 text-text-secondary transition-colors duration-200 hover:bg-bg-hover"
            >
              {shown ? "Hide" : "Show"}
            </button>
          </div>
          {failure && (
            <p
              key={failure.n}
              id={ids.error}
              role="alert"
              className="m-0 mt-6 flex items-start gap-6 text-12-5 text-status-danger"
            >
              <Icon name="close" size={14} stroke={2} />
              <span>{failure.text}</span>
            </p>
          )}
          <p id={ids.help} className="m-0 mt-6 text-12-5 text-text-subtle">
            Your invite showed your token once. On a hub without members, use
            the operator token koopla-hub printed when it first started.
          </p>
        </div>
        <div className="flex justify-end">
          <button
            type="submit"
            disabled={submitting}
            className="focus-ring btn-lift h-field rounded-9 bg-accent-default px-18 text-14 font-semibold text-text-on-accent"
          >
            {submitting ? "Signing in…" : "Sign in"}
          </button>
        </div>
        <hr className="m-0 border-0 border-t border-border-row" />
        <p className="m-0 text-13 text-text-muted">
          Lost your token? Ask an owner of this hub for a new sign-in link. Lost
          the operator token? Run <Code>koopla-hub --reset-operator-token</Code>{" "}
          on the hub&apos;s machine, with the same <Code>--db</Code> the hub
          uses.
        </p>
      </form>
    </>
  );
}

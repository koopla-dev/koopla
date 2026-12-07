import type { Token } from "@koopla/spec/types";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { ApiError, NetworkError } from "../../api/errors.js";
import { appsQuery, createCIToken, queryKeys } from "../../api/queries.js";
import type { Announce } from "../../features/pairing/announce.js";
import { CopyButton } from "../../features/pairing/CopyButton.js";
import { copyShortcut } from "../../features/pairing/format.js";
import { useDelayed } from "../../ui/delayed.js";

/** The panel's id, for the header button's aria-controls. */
export const CI_PANEL_ID = "ci-token-panel";

/** Where the next step's link goes until the docs site exists (spec §2.3). */
const SETUP_URL =
  "https://github.com/koopla-dev/koopla/tree/main/cli#contract-tests-in-ci";

const SECONDARY =
  "focus-ring h-compact rounded-7 border border-border-control bg-bg-surface px-12 text-12 text-text-secondary transition-colors duration-200 hover:bg-bg-hover";
const PRIMARY =
  "focus-ring h-compact rounded-7 bg-accent-default px-12 text-12 font-semibold text-text-on-accent transition duration-200 hover:brightness-110 aria-disabled:cursor-progress";

/** The token just created, with the only copy of its secret. */
interface Created {
  token: Token;
  secret: string;
}

interface CITokenPanelProps {
  announce: Announce;
  /** Tokens revoked on this visit, so a revoke before Done shows here. */
  revoked: ReadonlyMap<string, Token>;
  /** Cancel, Esc or Done: the card closes the panel and focuses its button. */
  onClose: () => void;
}

/**
 * "Create CI token" (BORG-482 spec §2): choose an app, create the token, and
 * show its secret once. The secret lives only in this component's state, so
 * Done, leaving the page or unmounting drops it. It never reaches the query
 * or mutation cache, a URL or storage.
 */
export function CITokenPanel({
  announce,
  revoked,
  onClose,
}: CITokenPanelProps) {
  const queryClient = useQueryClient();
  const apps = useQuery(appsQuery);
  const appsLate = useDelayed(apps.isPending);
  const ids = (apps.data ?? []).map((a) => a.app).sort();

  const [app, setApp] = useState("");
  const [error, setError] = useState<string>();
  const [invalid, setInvalid] = useState(false);
  const [created, setCreated] = useState<Created>();

  const heading = useRef<HTMLHeadingElement>(null);
  const select = useRef<HTMLSelectElement>(null);
  const panel = useRef<HTMLElement>(null);
  const headingId = useId();
  const selectId = useId();
  const errorId = useId();

  // The mutation answers with the token only; the secret passes through here
  // on its way to state, so the mutation cache never holds it.
  const secret = useRef<string>(undefined);
  const create = useMutation({
    mutationFn: async (id: string): Promise<Token> => {
      const body = await createCIToken(id);
      if (typeof body.secret !== "string" || typeof body.token !== "object")
        throw new Error("The hub's answer has no token in it.");
      secret.current = body.secret;
      return body.token;
    },
    onSuccess: (token) => {
      const shown = secret.current ?? "";
      secret.current = undefined;
      queryClient.setQueryData<Token[]>(
        queryKeys.tokens,
        (list) => list && [...list.filter((t) => t.id !== token.id), token],
      );
      void queryClient.invalidateQueries({ queryKey: queryKeys.tokens });
      setError(undefined);
      setCreated({ token, secret: shown });
    },
    onError: (err, id) => {
      secret.current = undefined;
      if (err instanceof ApiError && err.status === 401) return;
      if (err instanceof ApiError && err.code === "app_not_found") {
        void queryClient.invalidateQueries({ queryKey: queryKeys.apps });
        setApp("");
        setError(`${id} isn't on the hub any more. Choose another app.`);
        return;
      }
      if (err instanceof NetworkError) {
        // A token whose answer was lost shows up in the list, to revoke.
        void queryClient.invalidateQueries({ queryKey: queryKeys.tokens });
        setError("Couldn't reach the hub. Try again.");
        return;
      }
      setError(`Couldn't create the token: ${err.message.replace(/\.$/, "")}.`);
    },
  });
  const pending = create.isPending;

  // Focus on opening: the select when there are apps to choose, else the
  // heading (spec §4). Only on mount: later loads leave focus alone.
  const openFocus = useRef(
    apps.isSuccess && apps.data.length > 0 ? select : heading,
  );
  useEffect(() => {
    openFocus.current.current?.focus();
  }, []);

  // Once created, the "CI token for … created" heading (spec §4).
  const createdId = created?.token.id;
  useLayoutEffect(() => {
    if (createdId !== undefined) heading.current?.focus();
  }, [createdId]);

  // Esc cancels while choosing; it does nothing in flight or while the
  // secret shows, where Done is the only way out (spec §2.1, §2.3).
  useEffect(() => {
    const el = panel.current;
    if (el === null) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      if (!pending && createdId === undefined) onClose();
    };
    el.addEventListener("keydown", onKey);
    return () => {
      el.removeEventListener("keydown", onKey);
    };
  }, [onClose, pending, createdId]);

  const onCreate = () => {
    if (pending || !apps.isSuccess) return;
    if (app === "") {
      setError("Choose an app first.");
      setInvalid(true);
      select.current?.focus();
      return;
    }
    setError(undefined);
    create.mutate(app);
  };

  return (
    <section
      ref={panel}
      id={CI_PANEL_ID}
      aria-labelledby={headingId}
      className="animate-ci-panel border-b border-border-row bg-bg-canvas px-20 py-16 motion-reduce:animate-none"
    >
      {created ? (
        <Secret
          created={created}
          revoked={revoked.has(created.token.id)}
          announce={announce}
          heading={
            <h3
              id={headingId}
              ref={heading}
              tabIndex={-1}
              className="m-0 text-14 font-semibold text-text-primary outline-none"
            >
              <span aria-hidden="true" className="text-accent-fg">
                ✓{" "}
              </span>
              CI token for <bdi className="font-mono">{created.token.app}</bdi>{" "}
              created
            </h3>
          }
          onDone={onClose}
        />
      ) : (
        <>
          <h3
            id={headingId}
            ref={heading}
            tabIndex={-1}
            className="m-0 text-14 font-semibold text-text-primary outline-none"
          >
            New CI token
          </h3>
          <p className="m-0 mt-4 text-13 text-text-muted">
            It can check one app's contract before a deploy, and nothing else.
          </p>
          {apps.isError ? (
            <div className="mt-14">
              <p className="m-0 text-13 text-text-primary">
                Couldn't load the apps.
              </p>
              <p className="m-0 mt-4 text-12-5 text-text-muted">
                {apps.error.message}
              </p>
              <div className="mt-12 flex gap-8">
                <button
                  type="button"
                  onClick={() => void apps.refetch()}
                  className="focus-ring h-control rounded-8 border border-border-control px-12 text-12 text-text-secondary transition-colors duration-200 hover:bg-bg-hover"
                >
                  Retry
                </button>
                <button type="button" onClick={onClose} className={SECONDARY}>
                  Cancel
                </button>
              </div>
            </div>
          ) : apps.isSuccess && ids.length === 0 ? (
            <div className="mt-14 flex flex-wrap items-center justify-between gap-8">
              <p className="m-0 text-13 text-text-muted">
                No apps yet. Pair an app first: a CI token checks one paired
                app's contract.
              </p>
              <button type="button" onClick={onClose} className={SECONDARY}>
                Cancel
              </button>
            </div>
          ) : (
            <>
              <label
                htmlFor={selectId}
                className="mt-14 mb-6 block text-12 text-text-muted"
              >
                App
              </label>
              <div className="flex flex-wrap items-center gap-8">
                <select
                  ref={select}
                  id={selectId}
                  value={app}
                  onChange={(e) => {
                    if (pending) return;
                    setApp(e.target.value);
                    setInvalid(false);
                    setError(undefined);
                  }}
                  aria-invalid={invalid || undefined}
                  aria-describedby={error ? errorId : undefined}
                  aria-disabled={pending || undefined}
                  aria-busy={apps.isPending || undefined}
                  className="focus-ring h-32 w-full min-w-0 rounded-8 border border-border-control bg-bg-canvas px-8 font-mono text-13 text-text-primary wide:w-ci-app"
                >
                  {apps.isPending && appsLate ? (
                    <option value="">Loading apps…</option>
                  ) : (
                    <>
                      <option value="">Choose an app</option>
                      {ids.map((id) => (
                        <option key={id} value={id}>
                          {id}
                        </option>
                      ))}
                    </>
                  )}
                </select>
                <div className="flex w-full justify-end gap-8 wide:w-auto">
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
                    type="button"
                    onClick={onCreate}
                    aria-disabled={pending || !apps.isSuccess || undefined}
                    className={PRIMARY}
                  >
                    {pending ? "Creating…" : "Create token"}
                  </button>
                </div>
              </div>
            </>
          )}
          <div
            id={errorId}
            role="alert"
            className="mt-8 text-12 text-status-danger empty:sr-only"
          >
            {error}
          </div>
        </>
      )}
    </section>
  );
}

interface SecretProps {
  created: Created;
  /** Its row was revoked on this visit: the secret no longer works. */
  revoked: boolean;
  announce: Announce;
  heading: ReactNode;
  onDone: () => void;
}

/** The created state: the secret, once, with Copy secret (spec §2.3). */
function Secret({ created, revoked, announce, heading, onDone }: SecretProps) {
  const noteId = useId();
  const text = useRef<HTMLElement>(null);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState<string>();
  const app = <bdi className="font-mono">{created.token.app}</bdi>;

  useEffect(() => {
    if (!copied) return;
    const id = setTimeout(() => {
      setCopied(false);
    }, 1500);
    return () => {
      clearTimeout(id);
    };
  }, [copied]);

  const copy = async () => {
    setError(undefined);
    try {
      await navigator.clipboard.writeText(created.secret);
      setCopied(true);
      announce("Secret copied");
    } catch {
      // Plain HTTP on a LAN address has no clipboard: select the text instead.
      if (text.current) window.getSelection()?.selectAllChildren(text.current);
      setError(
        `Copy didn't work. The secret is selected: press ${copyShortcut(navigator.platform)}.`,
      );
    }
  };

  return (
    <>
      {heading}
      <p id={noteId} className="m-0 mt-4 text-13 text-text-secondary">
        Copy the secret now. It's shown only this once: when you close this, the
        hub can't show it again.
      </p>
      {revoked ? (
        <p className="m-0 mt-12 text-13 text-text-muted">
          This token was revoked. Its secret no longer works.
        </p>
      ) : (
        <>
          <div className="mt-12 flex items-center gap-8 rounded-8 border border-border-row bg-bg-surface py-8 pr-8 pl-12">
            <code
              ref={text}
              className="min-w-0 flex-1 font-mono text-12-5 break-all text-text-primary select-all"
            >
              {created.secret}
            </code>
            <CopyButton
              label="Copy secret"
              describedBy={noteId}
              copied={copied}
              onCopy={() => void copy()}
            />
          </div>
          <div
            role="alert"
            className="mt-8 text-12 text-status-danger empty:sr-only"
          >
            {error}
          </div>
          <p className="m-0 mt-10 text-12-5 text-text-muted">
            Store it as a secret in {app}'s CI and pass it to{" "}
            <code className="font-mono">koopla test</code> as{" "}
            <code className="font-mono">KOOPLA_TOKEN</code>.{" "}
            <a
              href={SETUP_URL}
              target="_blank"
              rel="noopener noreferrer"
              className="focus-ring rounded-4 text-accent-fg underline"
            >
              Set up koopla test in CI
              <span aria-hidden="true"> ↗</span>{" "}
              <span className="sr-only">(opens in a new tab)</span>
            </a>
          </p>
        </>
      )}
      <div className="mt-14 flex justify-end">
        <button type="button" onClick={onDone} className={SECONDARY}>
          Done
        </button>
      </div>
    </>
  );
}

import type { Consent } from "@koopla/spec/types";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { consentQuery, queryKeys, startConsent } from "../../api/queries.js";
import type { Announce } from "../../features/pairing/announce.js";
import {
  announceForbidden,
  Forbidden,
  useGuard,
} from "../../features/roles/guard.js";
import {
  consentFailure,
  expiredMessage,
  readFailure,
  signedInAnnouncement,
  startFailure,
  type SignInContext,
  type SignInFailure,
} from "./oauth.js";

/** Where the sign-in panel stands (credential spec §8.3's four phases). */
export type SignInPhase =
  | { phase: "starting" }
  /** The link is ready; waiting once it was followed or the window blurred. */
  | { phase: "ready"; consent: Consent; waiting: boolean }
  | { phase: "done"; consent: Consent }
  | { phase: "failed"; message: ReactNode };

interface Options {
  tokenId: string;
  ctx: SignInContext;
  announce: Announce;
  /** 404 token_not_found while starting: the panel closes. */
  onGone: () => void;
}

interface SignIn {
  state: SignInPhase;
  /** Try again: a new sign-in, back to starting. */
  retry: () => void;
  /** The link was followed: show the waiting line. */
  followed: () => void;
}

/**
 * One OAuth sign-in from Settings (credential spec §8.3, ADR-0034 §7, §13).
 * It sends POST /api/v1/tokens/{id}/consents when the panel opens, then
 * refetches GET /api/v1/consents/{id} on the stream's consents topic (its
 * key starts with the topic), when the window gets focus back, and once
 * more at expiresAt. A done sign-in shows only once the tokens have been
 * refetched, so the line under the row has already changed.
 *
 * The authorization URL is in the start mutation and the consent query
 * only: both have gcTime 0, so it leaves the caches as soon as the panel
 * closes (spec §8.4).
 */
export function useSignIn({ tokenId, ctx, announce, onGone }: Options): SignIn {
  const queryClient = useQueryClient();
  const guard = useGuard();
  const [failure, setFailure] = useState<ReactNode>();
  const [done, setDone] = useState(false);
  const [waiting, setWaiting] = useState(false);
  // A done sign-in is being shown: the tokens are refetching for it.
  const finishing = useRef(false);

  // The latest words and callbacks, for handlers that outlive a render.
  const latest = useRef({ ctx, announce, onGone });
  useEffect(() => {
    latest.current = { ctx, announce, onGone };
  });
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const apply = useCallback(
    (f: SignInFailure) => {
      if (f.kind === "signedOut") return;
      if (f.kind === "gone") {
        latest.current.onGone();
        return;
      }
      for (const key of f.refetch)
        void queryClient.invalidateQueries({ queryKey: queryKeys[key] });
      setFailure(f.message);
    },
    [queryClient],
  );

  const start = useMutation({
    mutationFn: (id: string) => guard(() => startConsent(id)),
    gcTime: 0,
    onError: (err) => {
      if (err instanceof Forbidden) {
        announceForbidden(err, latest.current.announce);
        setFailure(err.message);
        return;
      }
      apply(startFailure(err, latest.current.ctx));
    },
  });
  const { mutate } = start;
  const begin = useCallback(() => {
    setFailure(undefined);
    setDone(false);
    setWaiting(false);
    finishing.current = false;
    mutate(tokenId);
  }, [mutate, tokenId]);

  // Opening the panel starts the sign-in, once: a second POST would only
  // get the same pending one back (ADR-0034 §5).
  const started = useRef(false);
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    begin();
  }, [begin]);

  // The POST's answer seeds the query as its initial data, so the query is
  // created with gcTime 0 (setQueryData would give it the default).
  const id = start.data?.id;
  const consent = useQuery({
    ...consentQuery(id ?? ""),
    initialData: () => start.data,
    enabled: id !== undefined && failure === undefined && !done,
  });
  const { refetch } = consent;
  const current = id === undefined ? undefined : consent.data;

  // Done: refetch the tokens and apps (the callback published a sync), and
  // show it once the tokens have the new credential (spec §8.3, phase 3).
  useEffect(() => {
    if (current === undefined) return;
    if (current.state === "failed")
      setFailure(consentFailure(current, latest.current.ctx));
    if (current.state !== "done" || finishing.current) return;
    finishing.current = true;
    void queryClient.invalidateQueries({ queryKey: queryKeys.apps });
    void queryClient
      .invalidateQueries({ queryKey: queryKeys.tokens })
      .then(() => {
        // Closed meanwhile: the card announces it from the tokens.
        if (!mounted.current) return;
        setDone(true);
        latest.current.announce(signedInAnnouncement(latest.current.ctx.app));
      });
  }, [current, queryClient]);

  useEffect(() => {
    if (consent.error !== null)
      apply(readFailure(consent.error, latest.current.ctx));
  }, [consent.error, apply]);

  const pending = failure === undefined && current?.state === "pending";
  const expiresAt = current?.expiresAt;

  // Back from the other tab: ask again. Leaving the window: show waiting.
  useEffect(() => {
    if (!pending) return;
    const onFocus = () => void refetch();
    const onBlur = () => {
      setWaiting(true);
    };
    window.addEventListener("focus", onFocus);
    window.addEventListener("blur", onBlur);
    return () => {
      window.removeEventListener("focus", onFocus);
      window.removeEventListener("blur", onBlur);
    };
  }, [pending, refetch]);

  // At expiresAt, once more: still pending then is expired.
  useEffect(() => {
    if (!pending || expiresAt === undefined) return;
    const timer = setTimeout(
      () => {
        void refetch().then((result) => {
          if (result.data?.state === "pending")
            setFailure(expiredMessage(latest.current.ctx));
        });
      },
      Math.max(0, new Date(expiresAt).getTime() - Date.now()),
    );
    return () => {
      clearTimeout(timer);
    };
  }, [pending, expiresAt, refetch]);

  const followed = useCallback(() => {
    setWaiting(true);
  }, []);

  const state: SignInPhase =
    failure !== undefined
      ? { phase: "failed", message: failure }
      : current === undefined
        ? { phase: "starting" }
        : done
          ? { phase: "done", consent: current }
          : { phase: "ready", consent: current, waiting };
  return { state, retry: begin, followed };
}

import { getRouteApi } from "@tanstack/react-router";
import { useEffect } from "react";
import { Icon } from "../../ui/Icon.js";
import { Logo } from "../../ui/Logo.js";
import { resultCopy, type Mark } from "./copy.js";

const route = getRouteApi("/oauth/result");

/**
 * Where the hub's OAuth callback sends the browser
 * (dashboard-oauth-result.md, ADR-0034 §13). Outside the shell and the
 * sign-in gate: it reads only its query, calls no API and opens no stream,
 * and says nothing a forged link could change. Nothing on it takes focus.
 */
export function OAuthResultPage() {
  const copy = resultCopy(route.useSearch());

  useEffect(() => {
    document.title = copy.title;
  }, [copy.title]);

  return (
    <div className="min-h-screen bg-bg-canvas px-24 pt-120 pb-48 font-sans text-text-primary antialiased">
      <div className="mx-auto w-sign-in max-w-full">
        <header className="mb-32 flex items-center gap-10 text-18 font-semibold tracking--20">
          <Logo />
          koopla
        </header>
        <main>
          <h1 className="m-0 flex items-baseline gap-10 text-24 font-semibold tracking--25 break-words text-text-primary">
            <HeadingMark mark={copy.mark} />
            <span className="min-w-0">{copy.heading}</span>
          </h1>
          <p className="m-0 mt-12 text-14 text-text-secondary">{copy.body}</p>
          <p className="m-0 mt-16 text-13 text-text-muted">{copy.next}</p>
        </main>
      </div>
    </div>
  );
}

/** Decoration only: the heading's words carry the outcome (1.4.1). */
function HeadingMark({ mark }: { mark: Mark }) {
  if (mark === "connected")
    return (
      <span aria-hidden="true" className="text-accent-fg">
        ✓
      </span>
    );
  if (mark === "failed")
    return (
      <span className="self-center text-status-warning">
        <Icon name="info" size={20} />
      </span>
    );
  return null;
}

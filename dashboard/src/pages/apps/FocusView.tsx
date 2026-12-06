import { Link } from "@tanstack/react-router";
import {
  duration,
  KIND_LABEL,
  perMinute,
  plural,
} from "../../features/apps/format.js";
import type { AppView } from "../../features/apps/view.js";
import { appsSearch } from "./search.js";

/**
 * Focus on one app (DashboardScale.dc.html, spec §3). Until the rules API
 * exists (BORG-446) it has no connections: the graph shows only the app, and
 * the sentence says how to add one.
 */
export function FocusView({
  view,
  missing,
  id,
  labelledBy,
}: {
  view: AppView | undefined;
  /** The id in the URL when no app has it. */
  missing: string | undefined;
  id: string;
  labelledBy: string;
}) {
  return (
    <div id={id} role="tabpanel" aria-labelledby={labelledBy}>
      {view ? (
        <Focus view={view} />
      ) : (
        <div className="flex flex-col items-start gap-8 px-18 py-16">
          <h2 className="m-0 text-15 font-semibold">
            {missing === undefined
              ? "No app to show"
              : `No app called "${missing}" on this hub.`}
          </h2>
          <Link
            to="/apps"
            search={(s) => appsSearch(s)}
            className="focus-ring rounded-4 text-13 text-accent-fg no-underline hover:text-accent-hover"
          >
            Show all apps
          </Link>
        </div>
      )}
    </div>
  );
}

function Focus({ view }: { view: AppView }) {
  const kind = KIND_LABEL[view.app.transport.kind];
  const meta = [view.app.group, kind].filter(Boolean).join(" · ");
  const status = statusLine(view);
  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-12 px-18 py-16">
        <div className="min-w-0">
          <h2 title={view.id} className="m-0 truncate text-15 font-semibold">
            Focus: {view.id}
          </h2>
          <p className="m-0 mt-4 text-12-5 text-text-subtle">
            No rule connects {view.id} to another app yet. Rules live in git:
            add one, then run{" "}
            <code className="font-mono">koopla rules apply</code>.
          </p>
        </div>
        <div className="flex flex-col items-end gap-4">
          <span className="font-mono text-12 text-text-muted">{meta}</span>
          <Link
            to="/events"
            search={{ app: view.id }}
            className="focus-ring rounded-4 text-13 text-accent-fg no-underline hover:text-accent-hover"
          >
            See its events →
          </Link>
        </div>
      </div>
      <div className="px-18 pb-18">
        <div className="wire-host">
          <div className="relative aspect-clusters rounded-12 bg-bg-inset wire-dots">
            <div
              className={`wire-centre flex flex-col wire-focus border bg-bg-focus ${status.border}`}
            >
              <span className="font-mono wire-focus-kind text-text-muted">
                {kind}
              </span>
              <span
                title={view.id}
                className="truncate wire-focus-name font-semibold tracking--20"
              >
                {view.id}
              </span>
              <span className={`wire-focus-status ${status.color}`}>
                {status.text}
              </span>
            </div>
          </div>
        </div>
      </div>
    </>
  );
}

/** The centre node's status line, in §1's colours (spec §3). */
function statusLine(view: AppView): {
  text: string;
  color: string;
  border: string;
} {
  const h = view.health;
  switch (h.state) {
    case "offline":
      return {
        text: `offline · ${duration(h.offlineFor ?? 0)}`,
        color: "text-text-muted",
        border: "border-border-hover",
      };
    case "failing":
      return {
        text: `✕ ${plural(h.failingCalls, "call")} failing`,
        color: "text-status-danger",
        border: "border-status-danger",
      };
    case "new":
    case "quiet":
      return {
        text: "no calls yet",
        color: "text-text-subtle",
        border: "border-border-hover",
      };
    case "healthy":
      return {
        text:
          h.callsPerMinute === undefined
            ? "● online"
            : `● online · ${perMinute(h.callsPerMinute)} calls/min`,
        color: "text-accent-fg",
        border: "border-accent-fg",
      };
  }
}

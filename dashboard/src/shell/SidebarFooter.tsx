import type { Hub } from "@koopla/spec/types";
import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { deleteSession } from "../api/client.js";
import { ApiError } from "../api/errors.js";
import { useEndSession, useHubStatus } from "../live/live.js";
import { initials } from "../ui/initials.js";

const DOCS_URL = "https://koopla.dev/docs";

/**
 * The sidebar's foot (design/specs/dashboard-settings.md §1.2): who is signed
 * in, with Sign out, then the docs line. Signed out, or before the hub has
 * said who is asking, only the docs line shows.
 */
export function SidebarFooter() {
  const status = useHubStatus();
  const you = status.hub?.you;
  // After signing in again the hub's last message is still the previous
  // person's until the new stream says who this is.
  const shown =
    you !== undefined &&
    status.phase !== "signedOut" &&
    status.phase !== "connecting";
  return (
    <div className="mt-auto flex flex-col border-t border-border-pane px-10 pt-14">
      {shown && status.hub && (
        <Person hub={status.hub.name} you={status.hub.you} />
      )}
      <p className={`m-0 text-12 text-text-subtle ${shown ? "mt-10" : ""}`}>
        <a
          href={DOCS_URL}
          className="focus-ring rounded-4 text-text-muted no-underline hover:text-text-primary"
        >
          Docs and spec
        </a>
        {" · AGPL-3.0"}
      </p>
    </div>
  );
}

function Person({ hub, you }: { hub: string; you: Hub["you"] }) {
  const queryClient = useQueryClient();
  const endSession = useEndSession();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const name = you.member?.name ?? "Operator";
  const role = you.role;

  const signOut = async (): Promise<void> => {
    setBusy(true);
    setFailed(false);
    try {
      await deleteSession();
    } catch (error) {
      // A session that is already gone is as good as ended.
      if (!(error instanceof ApiError && error.status === 401)) {
        setBusy(false);
        setFailed(true);
        return;
      }
    }
    // Nothing of the person's stays in the cache for the next sign-in.
    endSession();
    queryClient.clear();
  };

  return (
    <>
      <div
        role="group"
        aria-label={`Signed in as ${name}, ${role}`}
        className="flex items-center gap-10"
      >
        <span
          aria-hidden="true"
          className="flex size-28 shrink-0 items-center justify-center rounded-circle bg-border-control text-11 font-semibold text-text-primary"
        >
          {you.member === null ? "OP" : initials(name)}
        </span>
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="truncate text-13 text-text-primary" title={name}>
            <bdi>{name}</bdi>
          </span>
          <span className="text-12 text-text-subtle">
            {role.charAt(0).toUpperCase() + role.slice(1)}
          </span>
        </span>
        <button
          type="button"
          aria-label={`Sign out of ${hub}`}
          aria-disabled={busy}
          onClick={() => {
            if (!busy) void signOut();
          }}
          className="focus-ring min-h-24 shrink-0 rounded-4 text-12 text-text-muted hover:text-text-primary"
        >
          Sign out
        </button>
      </div>
      {failed && (
        <p role="alert" className="m-0 mt-6 text-12 text-status-danger">
          Couldn&apos;t sign out. Try again.
        </p>
      )}
    </>
  );
}

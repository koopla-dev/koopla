import type { InviteCreated } from "@koopla/spec/types";
import { useEffect, useId, useRef } from "react";
import { inviteDate } from "../../features/members/dates.js";
import type { Announce } from "../../features/pairing/announce.js";
import { CopyButton } from "../../features/pairing/CopyButton.js";
import { useClock } from "../../ui/clock.js";
import { SECONDARY } from "./buttons.js";
import { aRole, emailLine, firstName } from "./memberWords.js";
import { useCopy } from "./useCopy.js";

/**
 * A link just issued: an invite, or a member's new sign-in link. It lives
 * only in the Members section's state, never in a cache, a URL or storage
 * (design/specs/dashboard-settings.md §3.3, §11).
 */
export interface Issued {
  kind: "invite" | "reset";
  created: InviteCreated;
  /** The member's name, for a reset. */
  name: string;
}

interface InviteResultProps {
  issued: Issued;
  announce: Announce;
  /** Done: the section closes the panel and focuses the email field. */
  onDone: () => void;
}

/**
 * The invite result (spec §3.3): the link, shown once, whether it was
 * emailed, and until when it works. Esc does nothing: Done is the only way
 * out, so the link can't be thrown away by accident.
 */
export function InviteResult({ issued, announce, onDone }: InviteResultProps) {
  const { created } = issued;
  const heading = useRef<HTMLHeadingElement>(null);
  const headingId = useId();
  const noteId = useId();
  const { text, copied, error, copy } = useCopy(
    created.link,
    "link",
    "Invite link copied",
    announce,
  );
  const now = useClock(30_000);
  const email = emailLine(created);
  const until = inviteDate(created.invite.expiresAt, now);

  useEffect(() => {
    heading.current?.focus();
  }, []);

  return (
    <section
      aria-labelledby={headingId}
      className="animate-token-panel border-b border-border-row bg-bg-canvas px-20 py-16 motion-reduce:animate-none"
    >
      <h3
        id={headingId}
        ref={heading}
        tabIndex={-1}
        className="m-0 text-14 font-semibold text-text-primary outline-none"
      >
        <span aria-hidden="true" className="text-accent-fg">
          ✓{" "}
        </span>
        {issued.kind === "invite" ? (
          <>
            Invite for <bdi>{created.invite.email}</bdi> created
          </>
        ) : (
          <>
            New sign-in link for <bdi>{issued.name}</bdi>
          </>
        )}
      </h3>
      <p
        className={`m-0 mt-4 text-13 ${email.warn ? "text-status-warning" : "text-text-secondary"}`}
      >
        {email.text}
      </p>
      <div className="mt-12 flex items-center gap-8 rounded-8 border border-border-row bg-bg-surface py-8 pr-8 pl-12">
        <code
          ref={text}
          className="min-w-0 flex-1 font-mono text-12-5 break-all text-text-primary select-all"
        >
          {created.link}
        </code>
        <CopyButton
          label="Copy invite link"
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
      <p id={noteId} className="m-0 mt-10 text-12-5 text-text-muted">
        It works once, until {until}.{" "}
        {issued.kind === "invite"
          ? `Anyone who has it can join as ${aRole(created.invite.role)}.`
          : `${firstName(issued.name)}'s old token and sessions have stopped working.`}
      </p>
      <div className="mt-14 flex justify-end">
        <button type="button" onClick={onDone} className={SECONDARY}>
          Done
        </button>
      </div>
    </section>
  );
}

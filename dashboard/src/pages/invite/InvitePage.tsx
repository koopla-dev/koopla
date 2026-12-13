import { useEffect, useRef, useState, type ReactNode } from "react";
import type { Member } from "@koopla/spec/types";
import { acceptInvite } from "../../api/queries.js";
import {
  forgetInvite,
  heldInvite,
  onInviteLink,
} from "../../live/inviteLink.js";
import { Logo } from "../../ui/Logo.js";
import { outcomeOf, REFUSALS, type Refusal, type Result } from "./copy.js";
import { JoinForm } from "./JoinForm.js";
import { Joined } from "./Joined.js";

/** What the page shows: the form, the token, or why the invite can't be used. */
type View =
  | { kind: "joining" }
  | { kind: "joined"; member: Member; token: string }
  | { kind: "refused"; refusal: Refusal };

/**
 * The public /invite page (design/specs/dashboard-settings.md §5). It sits
 * outside the shell and the sign-in gate, and calls nothing until the person
 * presses Join: it can't know the hub's name or the role, because those need
 * a session. The invite's secret is the bearer token of that one call. It was
 * taken out of the URL before anything rendered (`takeInviteLink`) and lives
 * in memory only, never in the query cache, storage or a URL.
 */
export function InvitePage() {
  const [view, setView] = useState<View>(() =>
    heldInvite() === undefined
      ? { kind: "refused", refusal: "incomplete" }
      : { kind: "joining" },
  );
  // A link pasted into this tab replaces what it shows: the fragment was
  // taken, and the form is for that invite (spec §5.1).
  useEffect(
    () =>
      onInviteLink(() => {
        setView(
          heldInvite() === undefined
            ? { kind: "refused", refusal: "incomplete" }
            : { kind: "joining" },
        );
      }),
    [],
  );
  const heading = useRef<HTMLHeadingElement>(null);
  const first = useRef(true);

  useEffect(() => {
    document.title = titleOf(view);
  }, [view]);

  // The form is replaced under the person's hands: the new heading takes
  // focus so a screen reader reads it (spec §5.3, §5.4). Not on the first
  // load, where nothing has moved.
  const kind = view.kind === "refused" ? view.refusal : view.kind;
  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    heading.current?.focus();
  }, [kind]);

  const join = async (name: string): Promise<Result> => {
    const secret = heldInvite();
    if (secret === undefined) return { kind: "refused", refusal: "incomplete" };
    try {
      const accepted = await acceptInvite(secret, name);
      forgetInvite();
      setView({
        kind: "joined",
        member: accepted.member,
        token: accepted.secret,
      });
      return { kind: "joined" };
    } catch (error) {
      const outcome = outcomeOf(error);
      if (outcome.kind === "refused")
        setView({ kind: "refused", refusal: outcome.refusal });
      return outcome;
    }
  };

  return (
    <div className="min-h-screen bg-bg-canvas px-24 pt-120 pb-48 font-sans text-text-primary antialiased">
      <div className="mx-auto w-sign-in max-w-full">
        <header className="mb-32 flex items-center gap-10 text-18 font-semibold tracking--20">
          <Logo />
          koopla
        </header>
        <main>
          <Body view={view} heading={heading} join={join} />
        </main>
      </div>
    </div>
  );
}

function titleOf(view: View): string {
  switch (view.kind) {
    case "joining":
      return "Join a hub · Koopla";
    case "joined":
      return "Joined · Koopla";
    case "refused":
      return REFUSALS[view.refusal].title;
  }
}

function Body({
  view,
  heading,
  join,
}: {
  view: View;
  heading: React.RefObject<HTMLHeadingElement | null>;
  join: (name: string) => Promise<Result>;
}): ReactNode {
  switch (view.kind) {
    case "joining":
      return <JoinForm heading={heading} join={join} />;
    case "joined":
      return (
        <Joined member={view.member} token={view.token} heading={heading} />
      );
    case "refused": {
      const copy = REFUSALS[view.refusal];
      return (
        <>
          <h1
            ref={heading}
            tabIndex={-1}
            className="m-0 text-24 font-semibold tracking--25 break-words outline-none"
          >
            {copy.heading}
          </h1>
          <p className="m-0 mt-12 text-14 text-text-secondary">{copy.body}</p>
        </>
      );
    }
  }
}

// What /invite says when the invite can't be used (settings spec §5.4).
// Nothing here names the hub, the inviter or the email: anyone can craft a
// link to this page, so it says only what the hub's answer says.
import type { ReactNode } from "react";
import { ApiError, NetworkError } from "../../api/errors.js";

/** Why an invite can't be used. The form is replaced by a heading and a line. */
export type Refusal = "incomplete" | "invalid" | "expired" | "used" | "revoked";

export interface RefusalCopy {
  /** The document title. */
  title: string;
  heading: string;
  body: ReactNode;
}

const ASK = "Ask an owner of the hub";

export const REFUSALS: Readonly<Record<Refusal, RefusalCopy>> = {
  incomplete: {
    title: "Invite · Koopla",
    heading: "This invite link is incomplete",
    body: "Open the link from your invite again, and check you copied all of it. It ends with a long run of letters and digits.",
  },
  invalid: {
    title: "Invite · Koopla",
    heading: "This invite link doesn't work",
    body: `Check you copied all of it, or ask an owner of the hub for a new one.`,
  },
  expired: {
    title: "Invite expired · Koopla",
    heading: "This invite has expired",
    body: `Invites last 7 days. ${ASK} to invite you again.`,
  },
  used: {
    title: "Invite used · Koopla",
    heading: "This invite has already been used",
    body: (
      <>
        If you joined with it,{" "}
        <a
          href="/"
          className="focus-ring rounded-4 text-accent-fg underline underline-offset-2"
        >
          sign in
        </a>{" "}
        with your token. If you didn&apos;t, tell an owner of the hub.
      </>
    ),
  },
  revoked: {
    title: "Invite withdrawn · Koopla",
    heading: "This invite was withdrawn",
    body: `${ASK} for a new one.`,
  },
};

/** The refusal a problem's code names, when it names one. */
const CODES: Readonly<Record<string, Refusal>> = {
  invite_invalid: "invalid",
  invite_expired: "expired",
  invite_used: "used",
  invite_revoked: "revoked",
};

/** What a failed Join comes to: a refusal, or a message for the form. */
export type Outcome =
  | { kind: "refused"; refusal: Refusal }
  | { kind: "name"; message: string }
  | { kind: "network" }
  | { kind: "other"; message: string };

/** What Join comes to, for the form to show. */
export type Result = Outcome | { kind: "joined" };

/** Sorts the error of `acceptInvite` into what the page shows (spec §5.4). */
export function outcomeOf(error: unknown): Outcome {
  if (error instanceof NetworkError) return { kind: "network" };
  if (!(error instanceof ApiError)) throw error;
  const refusal = Object.hasOwn(CODES, error.code)
    ? CODES[error.code]
    : undefined;
  if (refusal !== undefined) return { kind: "refused", refusal };
  if (error.code === "members_invalid")
    return {
      kind: "name",
      message:
        error.problem?.problems?.find((p) => p.at === "/name")?.message ??
        "The hub didn't accept this name.",
    };
  const message = (error.problem?.detail ?? error.problem?.title ?? "").trim();
  return {
    kind: "other",
    message:
      message === ""
        ? `The hub answered ${String(error.status)}`
        : message.replace(/\.$/, ""),
  };
}

/** The name field's own check, before anything is sent (spec §5.2). */
export const NAME_PROBLEM = "Use letters, digits and punctuation only.";

/** Whether a name holds a control character, a line break included. */
export const hasControlCharacter = (name: string): boolean =>
  /\p{Cc}/u.test(name);

import type { Invite, InviteCreated, Member, Role } from "@koopla/spec/types";
import { useQueryClient } from "@tanstack/react-query";
import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import { ApiError } from "../../api/errors.js";
import {
  inviteMember,
  queryKeys,
  removeMember,
  resetMemberSignIn,
  revokeInvite,
  setMemberRole,
} from "../../api/queries.js";
import type { Announce } from "../../features/pairing/announce.js";
import { useForbidden } from "../../features/roles/forbidden.js";
import { roleName } from "../../features/roles/useYou.js";
import { useHubName } from "../../live/live.js";
import { DANGER, DANGER_FILL, SECONDARY } from "./buttons.js";
import type { Issued } from "./InviteResult.js";
import { aRole, failedWords, ROLES } from "./memberWords.js";
import { MEMBER_FIELD } from "./InviteForm.js";

/** Where focus goes when the row closes. */
export type CloseFocus =
  /** The row's own Manage button. */
  | "manage"
  /** The next row's Manage button, else the email field: the row is gone. */
  | "next"
  /** Nowhere: the invite result's heading takes it. */
  | "none";

interface ManageProps {
  announce: Announce;
  onClose: (focus: CloseFocus) => void;
  onIssued: (issued: Issued) => void;
}

const ROW =
  "flex flex-col gap-10 border-t border-border-divider bg-bg-canvas pt-12 pr-20 pb-16 pl-20 wide:pl-64";
const ACTION_BUTTON = "min-w-120";

/** The question before a change that can't be taken back (spec §3.5). */
function Ask({
  question,
  confirmLabel,
  danger = false,
  busy,
  cancelRef,
  onCancel,
  onConfirm,
}: {
  question: string;
  confirmLabel: string;
  danger?: boolean;
  /** The label while in flight: "Removing…". */
  busy: string | undefined;
  cancelRef: RefObject<HTMLButtonElement | null>;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  // Focus starts on Cancel, so a double Enter can't confirm.
  useEffect(() => {
    cancelRef.current?.focus();
  }, [cancelRef]);
  const pending = busy !== undefined;
  return (
    <div className="flex flex-col gap-8">
      <p className="m-0 text-13 text-text-primary">{question}</p>
      <div className="flex gap-8">
        <button
          ref={cancelRef}
          type="button"
          aria-disabled={pending || undefined}
          onClick={() => {
            if (!pending) onCancel();
          }}
          className={SECONDARY}
        >
          Cancel
        </button>
        <button
          type="button"
          aria-disabled={pending || undefined}
          onClick={() => {
            if (!pending) onConfirm();
          }}
          className={danger ? DANGER_FILL : SECONDARY}
        >
          {busy ?? confirmLabel}
        </button>
      </div>
    </div>
  );
}

/** Esc closes the row, or the question in it, when nothing is in flight. */
function useEscape(
  panel: RefObject<HTMLElement | null>,
  busy: boolean,
  escape: () => void,
) {
  useEffect(() => {
    // The whole row listens, so Esc works from its Manage button too.
    const el = panel.current?.closest("li") ?? panel.current;
    if (el === null) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || busy) return;
      e.preventDefault();
      escape();
    };
    el.addEventListener("keydown", onKey);
    return () => {
      el.removeEventListener("keydown", onKey);
    };
  }, [panel, busy, escape]);
}

type MemberAsk = "demote" | "reset" | "remove";
type MemberAction = "change" | "reset" | "remove";

interface MemberManageProps extends ManageProps {
  id: string;
  member: Member;
  /** It is the signed-in person's own row. */
  self: boolean;
}

/**
 * The manage row of a member (spec §3.5): change role, reset their sign-in,
 * remove them. One question at a time; the buttons say what is happening.
 */
export function MemberManage({
  id,
  member,
  self,
  announce,
  onClose,
  onIssued,
}: MemberManageProps) {
  const queryClient = useQueryClient();
  const forbidden = useForbidden();
  const hubName = useHubName();
  const [role, setRole] = useState<Role>(member.role);
  const [ask, setAsk] = useState<MemberAsk>();
  const [busy, setBusy] = useState<MemberAction>();
  const [error, setError] = useState<string>();
  const [note, setNote] = useState<string>();
  const panel = useRef<HTMLDivElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  const changeButton = useRef<HTMLButtonElement>(null);
  const resetButton = useRef<HTMLButtonElement>(null);
  const removeButton = useRef<HTMLButtonElement>(null);
  const roleId = useId();
  const name = member.name;
  const pending = busy !== undefined;

  const askedFrom = {
    demote: changeButton,
    reset: resetButton,
    remove: removeButton,
  } as const;
  // The button that asked gets focus back once the question is gone.
  const returnTo = useRef<MemberAsk>(undefined);
  const stopAsking = () => {
    returnTo.current = ask;
    setAsk(undefined);
  };
  useLayoutEffect(() => {
    if (ask !== undefined || returnTo.current === undefined) return;
    askedFrom[returnTo.current].current?.focus();
    returnTo.current = undefined;
  });
  useEscape(panel, pending, () => {
    if (ask === undefined) onClose("manage");
    else stopAsking();
  });

  const refetch = () =>
    queryClient.invalidateQueries({ queryKey: queryKeys.members });

  const fail = async (cause: unknown, did: string) => {
    setBusy(undefined);
    const words = await forbidden(cause);
    if (words !== undefined) {
      setError(words);
      announce(words);
      return;
    }
    if (cause instanceof ApiError && cause.code === "last_owner") {
      setError(`${name} is the only owner. Make someone else an owner first.`);
      setRole(member.role);
      setAsk(undefined);
      return;
    }
    if (cause instanceof ApiError && cause.code === "member_not_found") {
      await refetch();
      announce(`${name} isn't a member any more.`);
      onClose("next");
      return;
    }
    setError(failedWords(cause, did));
  };

  const run = async (
    action: MemberAction,
    did: string,
    send: () => Promise<InviteCreated | undefined>,
    done: (answer: InviteCreated | undefined) => void,
  ) => {
    if (pending) return;
    setBusy(action);
    setError(undefined);
    setNote(undefined);
    try {
      const answer = await send();
      await refetch();
      done(answer);
    } catch (cause) {
      await fail(cause, did);
    }
  };

  const change = () => {
    if (role === member.role) {
      setNote(`${name} is already ${aRole(role)}.`);
      return;
    }
    if (self && role !== "owner" && ask !== "demote") {
      setNote(undefined);
      setAsk("demote");
      return;
    }
    void run(
      "change",
      "change the role",
      async () => {
        await setMemberRole(member.id, role);
        return undefined;
      },
      () => {
        announce(`${name} is now ${aRole(role)}`);
        onClose("manage");
      },
    );
  };

  const reset = () => {
    void run(
      "reset",
      "reset the sign-in",
      () => resetMemberSignIn(member.id),
      (created) => {
        announce(`${name}'s sign-in was reset`);
        if (created !== undefined) onIssued({ kind: "reset", created, name });
        onClose("none");
      },
    );
  };

  const remove = () => {
    void run(
      "remove",
      "remove them",
      async () => {
        await removeMember(member.id);
        return undefined;
      },
      () => {
        announce(`${name} was removed`);
        onClose("next");
      },
    );
  };

  const section = (
    key: MemberAsk,
    button: ReactNode,
    description: string,
    asking: ReactNode,
  ) =>
    ask === key ? (
      asking
    ) : (
      <div className="flex flex-wrap items-start gap-x-12 gap-y-6">
        {button}
        <p className="m-0 min-w-160 flex-1 pt-6 text-12-5 text-text-muted">
          {description}
        </p>
      </div>
    );

  return (
    <div
      ref={panel}
      id={id}
      role="group"
      aria-label={`Manage ${name}`}
      className={ROW}
    >
      {ask === "demote" ? (
        <Ask
          question={`Make yourself ${aRole(role)}? You won't be able to manage members or settings any more.`}
          confirmLabel="Change role"
          busy={busy === "change" ? "Changing…" : undefined}
          cancelRef={cancel}
          onCancel={stopAsking}
          onConfirm={change}
        />
      ) : (
        <div className="flex flex-wrap items-center gap-8">
          <label htmlFor={roleId} className="text-13 text-text-muted">
            Role
          </label>
          <select
            id={roleId}
            value={role}
            aria-disabled={pending || undefined}
            onChange={(e) => {
              if (pending) return;
              setRole(e.target.value as Role);
              setNote(undefined);
            }}
            className={`${MEMBER_FIELD} h-compact w-invite-role rounded-7 px-10 text-13`}
          >
            {ROLES.map((r) => (
              <option key={r} value={r}>
                {roleName(r)}
              </option>
            ))}
          </select>
          <button
            ref={changeButton}
            type="button"
            aria-disabled={pending || undefined}
            onClick={change}
            className={SECONDARY}
          >
            {busy === "change" ? "Changing…" : "Change role"}
          </button>
          {note !== undefined && (
            <span className="text-12-5 text-text-muted">{note}</span>
          )}
        </div>
      )}
      <div className="flex flex-col gap-10 border-t border-border-divider pt-12">
        {section(
          "reset",
          <button
            ref={resetButton}
            type="button"
            aria-disabled={pending || undefined}
            onClick={() => {
              if (!pending) setAsk("reset");
            }}
            className={`${SECONDARY} ${ACTION_BUTTON}`}
          >
            Reset sign-in
          </button>,
          "Ends their sessions and makes a new sign-in link. Use it when they've lost their token.",
          <Ask
            question={`Reset ${name}'s sign-in? Their token and sessions stop working now, and you'll get a new link to send them.`}
            confirmLabel="Reset sign-in"
            busy={busy === "reset" ? "Resetting…" : undefined}
            cancelRef={cancel}
            onCancel={stopAsking}
            onConfirm={reset}
          />,
        )}
        {section(
          "remove",
          <button
            ref={removeButton}
            type="button"
            aria-disabled={pending || undefined}
            onClick={() => {
              if (!pending) setAsk("remove");
            }}
            className={`${DANGER} ${ACTION_BUTTON}`}
          >
            Remove
          </button>,
          "They lose access at once. The audit log keeps their entries.",
          <Ask
            question={
              self
                ? `Remove yourself from ${hubName}? You'll be signed out.`
                : `Remove ${name} from ${hubName}? Their token and sessions stop working now. The audit log keeps what they did.`
            }
            confirmLabel="Remove"
            danger
            busy={busy === "remove" ? "Removing…" : undefined}
            cancelRef={cancel}
            onCancel={stopAsking}
            onConfirm={remove}
          />,
        )}
      </div>
      <div role="alert" className="text-12 text-status-danger empty:hidden">
        {error}
      </div>
    </div>
  );
}

interface InviteManageProps extends ManageProps {
  id: string;
  invite: Invite;
}

type InviteAction = "again" | "withdraw";

/** The manage row of a pending invite: send it again, or withdraw it (spec §3.5). */
export function InviteManage({
  id,
  invite,
  announce,
  onClose,
  onIssued,
}: InviteManageProps) {
  const queryClient = useQueryClient();
  const forbidden = useForbidden();
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState<InviteAction>();
  const [error, setError] = useState<string>();
  const panel = useRef<HTMLDivElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  const withdrawButton = useRef<HTMLButtonElement>(null);
  const pending = busy !== undefined;

  const refocus = useRef(false);
  const stopAsking = () => {
    refocus.current = true;
    setAsking(false);
  };
  useLayoutEffect(() => {
    if (asking || !refocus.current) return;
    refocus.current = false;
    withdrawButton.current?.focus();
  });
  useEscape(panel, pending, () => {
    if (asking) stopAsking();
    else onClose("manage");
  });

  const refetch = () =>
    queryClient.invalidateQueries({ queryKey: queryKeys.members });

  const run = async (
    action: InviteAction,
    did: string,
    send: () => Promise<InviteCreated | undefined>,
    done: (answer: InviteCreated | undefined) => void,
  ) => {
    if (pending) return;
    setBusy(action);
    setError(undefined);
    try {
      const answer = await send();
      await refetch();
      done(answer);
    } catch (cause) {
      setBusy(undefined);
      const words = await forbidden(cause);
      if (words !== undefined) {
        setError(words);
        announce(words);
      } else if (
        cause instanceof ApiError &&
        cause.code === "invite_not_found"
      ) {
        await refetch();
        onClose("next");
      } else setError(failedWords(cause, did));
    }
  };

  return (
    <div
      ref={panel}
      id={id}
      role="group"
      aria-label={`Manage the invite for ${invite.email}`}
      className={ROW}
    >
      <div className="flex flex-wrap items-start gap-x-12 gap-y-6">
        <button
          type="button"
          aria-disabled={pending || undefined}
          onClick={() => {
            void run(
              "again",
              "invite again",
              () => inviteMember(invite.email, invite.role),
              (created) => {
                if (created !== undefined)
                  onIssued({ kind: "invite", created, name: invite.email });
                onClose("none");
              },
            );
          }}
          className={`${SECONDARY} ${ACTION_BUTTON}`}
        >
          {busy === "again" ? "Inviting…" : "Invite again"}
        </button>
        <p className="m-0 min-w-160 flex-1 pt-6 text-12-5 text-text-muted">
          Makes a new link and replaces this one.
        </p>
      </div>
      {asking ? (
        <Ask
          question={`Withdraw the invite for ${invite.email}? The link stops working now.`}
          confirmLabel="Withdraw"
          danger
          busy={busy === "withdraw" ? "Withdrawing…" : undefined}
          cancelRef={cancel}
          onCancel={stopAsking}
          onConfirm={() => {
            void run(
              "withdraw",
              "withdraw the invite",
              async () => {
                await revokeInvite(invite.id);
                return undefined;
              },
              () => {
                announce(`The invite for ${invite.email} was withdrawn`);
                onClose("next");
              },
            );
          }}
        />
      ) : (
        <div className="flex flex-wrap items-start gap-x-12 gap-y-6">
          <button
            ref={withdrawButton}
            type="button"
            aria-disabled={pending || undefined}
            onClick={() => {
              if (!pending) setAsking(true);
            }}
            className={`${DANGER} ${ACTION_BUTTON}`}
          >
            Withdraw invite
          </button>
          <p className="m-0 min-w-160 flex-1 pt-6 text-12-5 text-text-muted">
            The link stops working at once.
          </p>
        </div>
      )}
      <div role="alert" className="text-12 text-status-danger empty:hidden">
        {error}
      </div>
    </div>
  );
}

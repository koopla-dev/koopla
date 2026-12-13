import type { Role } from "@koopla/spec/types";
import { useQueryClient } from "@tanstack/react-query";
import { useId, useState, type RefObject } from "react";
import type { Announce } from "../../features/pairing/announce.js";
import { ApiError } from "../../api/errors.js";
import { inviteMember, queryKeys } from "../../api/queries.js";
import { useForbidden } from "../../features/roles/forbidden.js";
import { roleName } from "../../features/roles/useYou.js";
import type { Issued } from "./InviteResult.js";
import { failedWords, problemAt, ROLES } from "./memberWords.js";

/** The role select's and the field's look, from the board's input. */
export const MEMBER_FIELD =
  "focus-ring h-field rounded-9 border border-border-field bg-bg-canvas text-14 text-text-primary outline-none placeholder:text-text-subtle focus-visible:border-accent-fg read-only:cursor-default";

interface InviteFormProps {
  inputRef: RefObject<HTMLInputElement | null>;
  announce: Announce;
  onIssued: (issued: Issued) => void;
}

/**
 * The invite row (SettingsMembers.dc.html; design/specs/dashboard-settings.md
 * §3.2): an email, the role it joins as, and the button. The address is
 * trimmed and lower-cased; the hub decides whether it is valid (ADR-0037 §2).
 */
export function InviteForm({ inputRef, announce, onIssued }: InviteFormProps) {
  const queryClient = useQueryClient();
  const forbidden = useForbidden();
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<Role>("viewer");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const errorId = useId();
  const fieldId = useId();

  const fail = async (cause: unknown, address: string) => {
    const words = await forbidden(cause);
    if (words !== undefined) {
      announce(words);
      return words;
    }
    if (cause instanceof ApiError) {
      if (cause.code === "member_exists")
        return `${address} is already a member.`;
      if (cause.code === "members_invalid")
        return (
          problemAt(cause, "/email") ?? "The hub didn't accept this address."
        );
      if (cause.code === "single_user_hub")
        return "This hub runs for one person, so it can't invite anyone.";
    }
    return failedWords(cause, "invite");
  };

  const submit = async () => {
    if (busy) return;
    const address = email.trim().toLowerCase();
    const ats = address.split("@").length - 1;
    if (address === "") setError("Enter an email address.");
    else if (ats !== 1)
      setError("Enter an email address like name@company.com.");
    else {
      setError(undefined);
      setBusy(true);
      try {
        const created = await inviteMember(address, role);
        setEmail("");
        onIssued({ kind: "invite", created, name: address });
        void queryClient.invalidateQueries({ queryKey: queryKeys.members });
        setBusy(false);
        return;
      } catch (cause) {
        setError(await fail(cause, address));
        setBusy(false);
      }
    }
    inputRef.current?.focus();
  };

  return (
    <form
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
      className="mt-12"
    >
      <div className="flex flex-wrap gap-8">
        <label htmlFor={fieldId} className="sr-only">
          Email address to invite
        </label>
        <input
          ref={inputRef}
          id={fieldId}
          type="email"
          value={email}
          maxLength={254}
          autoComplete="off"
          spellCheck={false}
          placeholder="name@company.com"
          readOnly={busy}
          aria-invalid={error !== undefined || undefined}
          aria-describedby={error === undefined ? undefined : errorId}
          onChange={(e) => {
            setEmail(e.target.value);
          }}
          className={`${MEMBER_FIELD} min-w-invite-email flex-1 px-12`}
        />
        <select
          aria-label="Role for the invite"
          value={role}
          aria-disabled={busy || undefined}
          onChange={(e) => {
            if (!busy) setRole(e.target.value as Role);
          }}
          className={`${MEMBER_FIELD} w-invite-role px-10`}
        >
          {ROLES.map((r) => (
            <option key={r} value={r}>
              {roleName(r)}
            </option>
          ))}
        </select>
        <button
          type="submit"
          aria-disabled={busy || undefined}
          className="focus-ring btn-lift h-field rounded-9 bg-accent-default px-16 text-14 font-semibold text-text-on-accent aria-disabled:cursor-progress"
        >
          {busy ? "Inviting…" : `Invite as ${role}`}
        </button>
      </div>
      <div
        id={errorId}
        role="alert"
        className="mt-8 text-12-5 text-status-danger empty:sr-only"
      >
        {error}
      </div>
    </form>
  );
}

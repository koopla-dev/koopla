import type { Invite, Member, Role } from "@koopla/spec/types";
import type { Ref } from "react";
import { inviteDate } from "../../features/members/dates.js";
import { roleName } from "../../features/roles/useYou.js";
import { initials } from "../../ui/initials.js";

const ROW =
  "flex flex-wrap items-center gap-x-12 gap-y-6 border-t border-border-divider px-20 py-12";
const AVATAR =
  "flex size-32 shrink-0 items-center justify-center rounded-circle bg-border-control text-12 font-semibold text-text-primary";
const BADGE = "shrink-0 rounded-pill border px-10 py-3 text-12-5";

/** The role badge's colours: Owner in the accent, the others plain (spec §3.4). */
function roleLook(role: Role): string {
  return role === "owner"
    ? "border-accent-default/55 text-accent-fg"
    : "border-border-tag text-text-secondary";
}

interface ManageButtonProps {
  label: string;
  expanded: boolean;
  controls: string;
  buttonRef: Ref<HTMLButtonElement>;
  onToggle: () => void;
}

/** Manage, after the badge: owners only (spec §3.4). */
function ManageButton({
  label,
  expanded,
  controls,
  buttonRef,
  onToggle,
}: ManageButtonProps) {
  return (
    <button
      ref={buttonRef}
      type="button"
      aria-label={label}
      aria-expanded={expanded}
      aria-controls={controls}
      onClick={onToggle}
      className="focus-ring h-24 shrink-0 rounded-4 px-4 text-12 text-text-muted hover:text-text-primary"
    >
      Manage
    </button>
  );
}

/** What the Manage button needs; left out for anyone but an owner. */
export interface Manage {
  expanded: boolean;
  controls: string;
  buttonRef: Ref<HTMLButtonElement>;
  onToggle: () => void;
}

interface MemberItemProps {
  member: Member;
  self: boolean;
  /** A sign-in reset is waiting, sent by email or link, until this time. */
  resetUntil: string | undefined;
  now: number;
  manage: Manage | undefined;
}

/** One member (SettingsMembers.dc.html; design/specs/dashboard-settings.md §3.4). */
export function MemberItem({
  member,
  self,
  resetUntil,
  now,
  manage,
}: MemberItemProps) {
  return (
    <div className={ROW}>
      <span aria-hidden="true" className={AVATAR}>
        {initials(member.name)}
      </span>
      <span className="min-w-120 flex-1">
        <span className="block text-14 wrap-anywhere text-text-primary">
          <bdi>{member.name}</bdi>
          {self && <span className="text-text-subtle"> · you</span>}
        </span>
        <span className="block text-12-5 wrap-anywhere text-text-subtle">
          <bdi>{member.email}</bdi>
          {resetUntil !== undefined && (
            <> · new sign-in link sent, expires {inviteDate(resetUntil, now)}</>
          )}
        </span>
      </span>
      <span className={`${BADGE} ${roleLook(member.role)}`}>
        {roleName(member.role)}
      </span>
      {manage && <ManageButton label={`Manage ${member.name}`} {...manage} />}
    </div>
  );
}

interface InviteItemProps {
  invite: Invite;
  now: number;
  manage: Manage | undefined;
}

/** A pending invite: no name yet, a dashed badge (spec §3.4). */
export function InviteItem({ invite, now, manage }: InviteItemProps) {
  const expired = Date.parse(invite.expiresAt) <= now;
  return (
    <div className={ROW}>
      <span aria-hidden="true" className={AVATAR}>
        {initials(Array.from(invite.email)[0] ?? "")}
      </span>
      <span className="min-w-120 flex-1">
        <span className="block text-14 wrap-anywhere text-text-primary">
          <bdi>{invite.email}</bdi>
        </span>
        <span className="block text-12-5 text-text-subtle">
          {expired
            ? `Invite expired ${inviteDate(invite.expiresAt, now)}`
            : `Invited ${inviteDate(invite.createdAt, now)} · expires ${inviteDate(invite.expiresAt, now)}`}
        </span>
      </span>
      <span
        className={`${BADGE} border-dashed border-border-tag ${expired ? "text-text-subtle" : "text-text-muted"}`}
      >
        {roleName(invite.role)} · {expired ? "expired" : "invited"}
      </span>
      {manage && (
        <ManageButton
          label={`Manage the invite for ${invite.email}`}
          {...manage}
        />
      )}
    </div>
  );
}

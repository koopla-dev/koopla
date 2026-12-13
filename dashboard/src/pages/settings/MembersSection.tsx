import type { Invite, Member } from "@koopla/spec/types";
import { useQuery } from "@tanstack/react-query";
import { Navigate } from "@tanstack/react-router";
import {
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { membersQuery, settingsQuery } from "../../api/queries.js";
import { LiveRegion, useAnnouncer } from "../../features/pairing/announce.js";
import { useEditingClosed } from "../../features/roles/useRoleChange.js";
import { useCan, useYou } from "../../features/roles/useYou.js";
import { useClock } from "../../ui/clock.js";
import { RetryButton, useShownAfterDelay } from "../../ui/LoadStates.js";
import { InviteForm } from "./InviteForm.js";
import { InviteResult, type Issued } from "./InviteResult.js";
import { InviteManage, MemberManage, type CloseFocus } from "./ManageRow.js";
import { InviteItem, MemberItem, type Manage } from "./MemberRows.js";
import { OwnerNote } from "./OwnerNote.js";

const CLOCK_PERIOD = 30_000;

/** Where focus goes once the next render is in the DOM. */
type Target = { manage: string } | "email" | undefined;

const NO_ONE =
  "No one has joined yet. Invite the first owner, usually yourself: you'll sign in with your own token from then on, and keep the operator token for emergencies.";

/**
 * Settings › Members (SettingsMembers.dc.html; design/specs/
 * dashboard-settings.md §3): the invite row, the people of the hub and
 * their pending invites. Only owners invite or manage (§6.2).
 */
export function MembersSection(): ReactNode {
  const settings = useQuery(settingsQuery);
  if (settings.data?.singleUser === true)
    return <Navigate to="/settings/general" replace />;
  return <Members />;
}

function Members() {
  const members = useQuery(membersQuery);
  const you = useYou();
  const owner = useCan()("owner");
  const now = useClock(CLOCK_PERIOD);
  const [message, announce] = useAnnouncer();
  useEditingClosed(announce, "owner");
  const headingId = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  const email = useRef<HTMLInputElement>(null);
  const manageButtons = useRef(new Map<string, HTMLButtonElement>());
  const target = useRef<Target>(undefined);
  const [managing, setManaging] = useState<string>();
  // The link just issued: in this state only, never a cache (spec §3.3).
  const [issued, setIssued] = useState<{ issued: Issued; n: number }>();
  // A second link replaces the panel, which then takes focus again.
  const show = (next: Issued) => {
    setIssued((prev) => ({ issued: next, n: (prev?.n ?? 0) + 1 }));
  };

  useLayoutEffect(() => {
    const at = target.current;
    if (at === undefined) return;
    target.current = undefined;
    const button =
      at === "email" ? email.current : manageButtons.current.get(at.manage);
    (button ?? email.current ?? heading.current)?.focus();
  });

  const list = members.data;
  const people = list?.members ?? [];
  // A reset's invite sits on its member's row, not in the invites.
  const resets = new Map<string, Invite>();
  const invites: Invite[] = [];
  for (const invite of list?.invites ?? []) {
    if (invite.member === null) invites.push(invite);
    else resets.set(invite.member, invite);
  }
  const keys = [...people.map((m) => m.id), ...invites.map((i) => i.id)];

  const close = (key: string) => (focus: CloseFocus) => {
    setManaging(undefined);
    if (focus === "manage") target.current = { manage: key };
    else if (focus === "next") {
      const next = keys[keys.indexOf(key) + 1];
      target.current = next === undefined ? "email" : { manage: next };
    }
  };

  const manageFor = (key: string): Manage | undefined =>
    owner
      ? {
          expanded: managing === key,
          controls: `manage-${key}`,
          buttonRef: (el) => {
            if (el === null) manageButtons.current.delete(key);
            else manageButtons.current.set(key, el);
          },
          onToggle: () => {
            setManaging(managing === key ? undefined : key);
          },
        }
      : undefined;

  // Gone with the role: an owner demoted mid-visit keeps no manage row (§6.5).
  const manageRow = (key: string, row: ReactNode) =>
    owner && managing === key ? row : null;

  const nobody = list !== undefined && people.length === 0;

  return (
    <>
      <LiveRegion message={message} />
      <section
        aria-labelledby={headingId}
        className="animate-rise overflow-hidden rounded-16 border border-border-default bg-bg-surface motion-reduce:animate-none"
      >
        <div className="border-b border-border-row px-20 py-18">
          <h2
            id={headingId}
            ref={heading}
            tabIndex={-1}
            className="m-0 text-16 font-semibold outline-none"
          >
            Members
          </h2>
          <OwnerNote />
          {owner && (
            <InviteForm inputRef={email} announce={announce} onIssued={show} />
          )}
        </div>
        {owner && issued !== undefined && (
          <InviteResult
            key={issued.n}
            issued={issued.issued}
            announce={announce}
            onDone={() => {
              setIssued(undefined);
              target.current = "email";
            }}
          />
        )}
        {members.isPending && <Skeleton />}
        {members.isError && list === undefined && (
          <div className="flex flex-col items-start gap-8 border-t border-border-divider p-20">
            <p className="m-0 text-13 text-text-primary">
              Couldn't load the members.
            </p>
            <p className="m-0 text-12-5 text-text-muted">
              {members.error.message}
            </p>
            <RetryButton onClick={() => void members.refetch()} />
          </div>
        )}
        {list !== undefined && (
          <ul className="m-0 list-none p-0">
            {nobody && (
              <li
                className={`border-t border-border-divider ${invites.length === 0 ? "p-20 text-13 text-text-muted" : "px-20 py-12 text-13 text-text-subtle"}`}
              >
                {invites.length === 0 ? NO_ONE : "No one has joined yet."}
              </li>
            )}
            {people.map((member: Member) => {
              const reset = resets.get(member.id);
              return (
                <li key={member.id}>
                  <MemberItem
                    member={member}
                    self={you.member?.id === member.id}
                    resetUntil={
                      reset !== undefined && Date.parse(reset.expiresAt) > now
                        ? reset.expiresAt
                        : undefined
                    }
                    now={now}
                    manage={manageFor(member.id)}
                  />
                  {manageRow(
                    member.id,
                    <MemberManage
                      id={`manage-${member.id}`}
                      member={member}
                      self={you.member?.id === member.id}
                      announce={announce}
                      onClose={close(member.id)}
                      onIssued={show}
                    />,
                  )}
                </li>
              );
            })}
            {invites.map((invite) => (
              <li key={invite.id}>
                <InviteItem
                  invite={invite}
                  now={now}
                  manage={manageFor(invite.id)}
                />
                {manageRow(
                  invite.id,
                  <InviteManage
                    id={`manage-${invite.id}`}
                    invite={invite}
                    announce={announce}
                    onClose={close(invite.id)}
                    onIssued={show}
                  />,
                )}
              </li>
            ))}
          </ul>
        )}
      </section>
    </>
  );
}

/** Three rows after 300 ms, in the list's own frame (spec §3.6). */
function Skeleton() {
  const shown = useShownAfterDelay();
  return (
    <div aria-busy="true" aria-label="Loading the members" role="region">
      {shown &&
        [0, 1, 2].map((i) => (
          <div
            key={i}
            aria-hidden="true"
            className="flex items-center gap-12 border-t border-border-divider px-20 py-12"
          >
            <span className="size-32 shrink-0 rounded-circle bg-bg-control" />
            <span className="flex flex-1 flex-col gap-6">
              <span className="block h-12 w-120 rounded-4 bg-bg-control" />
              <span className="block h-10 w-160 rounded-4 bg-bg-control" />
            </span>
          </div>
        ))}
    </div>
  );
}

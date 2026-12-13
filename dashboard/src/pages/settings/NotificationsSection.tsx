import type {
  NotificationChannel,
  NotificationChannelName,
  NotificationChannelRequest,
  NotificationKind,
} from "@koopla/spec/types";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useId, useState, type ReactNode } from "react";
import { ApiError, NetworkError, problemTitle } from "../../api/errors.js";
import {
  membersQuery,
  notificationsQuery,
  queryKeys,
  setNotificationChannel,
  settingsQuery,
} from "../../api/queries.js";
import { LiveRegion, useAnnouncer } from "../../features/pairing/announce.js";
import { useForbidden } from "../../features/roles/forbidden.js";
import { useEditingClosed } from "../../features/roles/useRoleChange.js";
import { useCan } from "../../features/roles/useYou.js";
import { RetryButton, useShownAfterDelay } from "../../ui/LoadStates.js";
import { ChannelRow } from "./ChannelRow.js";
import { NotificationMatrix } from "./NotificationMatrix.js";
import { CHANNEL_NAME, KINDS, savedWords } from "./notificationWords.js";
import { OwnerNote } from "./OwnerNote.js";

type Pending = Partial<
  Record<NotificationChannelName, NotificationChannelRequest>
>;
type Errors = Partial<Record<NotificationChannelName, string>>;

/**
 * Settings › Notifications (SettingsNotifications.dc.html; design/specs/
 * dashboard-settings.md §4): three channels and what each sends. There is no
 * Save button: every switch and checkbox sends that channel's whole
 * `{ enabled, kinds }` at once, and a channel with a save in flight is
 * aria-disabled while the others stay usable.
 *
 * The requests are plain calls, not mutations: a URL in a mutation's
 * variables would sit in the mutation cache, and the hub never reads one
 * back (ADR-0037 §6).
 */
export function NotificationsSection(): ReactNode {
  const queryClient = useQueryClient();
  const notifications = useQuery(notificationsQuery);
  const settings = useQuery(settingsQuery);
  const members = useQuery(membersQuery);
  const owner = useCan()("owner");
  const forbidden = useForbidden();
  const [message, announce] = useAnnouncer();
  useEditingClosed(announce, "owner");
  const headingId = useId();
  const shown = useShownAfterDelay();
  const [pending, setPending] = useState<Pending>({});
  const [errors, setErrors] = useState<Errors>({});
  const [emailMissing, setEmailMissing] = useState(false);

  const without = <T extends object>(from: T, key: keyof T): T =>
    Object.fromEntries(Object.entries(from).filter(([k]) => k !== key)) as T;

  const save = async (
    channel: NotificationChannelName,
    request: NotificationChannelRequest,
  ): Promise<boolean> => {
    setPending((p) => ({ ...p, [channel]: request }));
    setErrors((e) => without(e, channel));
    try {
      const answer = await setNotificationChannel(channel, request);
      queryClient.setQueryData<NotificationChannel[]>(
        queryKeys.notifications,
        (list) => list?.map((c) => (c.channel === channel ? answer : c)),
      );
      announce(savedWords(channel, answer.enabled, answer.kinds));
      return true;
    } catch (cause) {
      const words = await forbidden(cause);
      const name = CHANNEL_NAME[channel];
      let said: string;
      if (words !== undefined) {
        said = words;
        announce(words);
      } else if (
        cause instanceof ApiError &&
        cause.code === "email_not_configured"
      ) {
        setEmailMissing(true);
        said = "Email isn't set up on this hub.";
      } else if (cause instanceof NetworkError)
        said = "Couldn't reach the hub. Try again.";
      else said = `Couldn't save ${name}. ${problemTitle(cause as Error)}`;
      setErrors((e) => ({ ...e, [channel]: said }));
      return false;
    } finally {
      setPending((p) => without(p, channel));
    }
  };

  const channels = (notifications.data ?? []).map((channel) => {
    const request = pending[channel.channel];
    return request === undefined
      ? channel
      : { ...channel, enabled: request.enabled, kinds: request.kinds };
  });
  const busy = new Set(Object.keys(pending) as NotificationChannelName[]);

  const toggleKind = (channel: NotificationChannel, kind: NotificationKind) => {
    const kinds = channel.kinds.includes(kind)
      ? channel.kinds.filter((k) => k !== kind)
      : KINDS.map((k) => k.kind).filter(
          (k) => k === kind || channel.kinds.includes(k),
        );
    void save(channel.channel, { enabled: channel.enabled, kinds });
  };

  const recipients = members.data?.members.filter(
    (m) => m.role === "owner" || m.role === "editor",
  ).length;

  return (
    <>
      <LiveRegion message={message} />
      <section
        aria-labelledby={headingId}
        aria-busy={notifications.isPending || undefined}
        className="animate-rise overflow-hidden rounded-16 border border-border-default bg-bg-surface motion-reduce:animate-none"
      >
        <div className="border-b border-border-row px-20 py-18">
          <h2 id={headingId} className="m-0 text-16 font-semibold">
            Notifications
          </h2>
          <p className="m-0 mt-6 text-13 text-text-muted">
            Choose where alerts go and what each channel sends. Email goes to
            every owner and editor.
          </p>
          <OwnerNote />
        </div>
        {notifications.isPending && shown && <Skeleton />}
        {notifications.isError && notifications.data === undefined && (
          <div className="flex flex-col items-start gap-8 p-20">
            <p className="m-0 text-13 text-text-primary">
              Couldn't load the notifications.
            </p>
            <p className="m-0 text-12-5 text-text-muted">
              {notifications.error.message}
            </p>
            <RetryButton onClick={() => void notifications.refetch()} />
          </div>
        )}
        {notifications.data !== undefined && (
          <>
            <ul className="m-0 list-none p-0">
              {channels.map((channel) => (
                <ChannelRow
                  key={channel.channel}
                  channel={channel}
                  busy={busy.has(channel.channel)}
                  owner={owner}
                  recipients={recipients}
                  from={settings.data?.email.from ?? null}
                  emailMissing={emailMissing}
                  error={errors[channel.channel]}
                  save={(request) => save(channel.channel, request)}
                />
              ))}
            </ul>
            <NotificationMatrix
              channels={channels}
              busy={busy}
              owner={owner}
              onToggle={toggleKind}
            />
          </>
        )}
      </section>
    </>
  );
}

/** Three rows and the matrix's frame, after 300 ms (spec §4.5). */
function Skeleton() {
  return (
    <div aria-hidden="true">
      {[0, 1, 2].map((i) => (
        <div
          key={i}
          className="flex items-center gap-16 border-t border-border-divider px-20 py-14"
        >
          <span className="flex flex-1 flex-col gap-6">
            <span className="block h-12 w-100 rounded-4 bg-bg-control" />
            <span className="block h-10 w-160 rounded-4 bg-bg-control" />
          </span>
          <span className="block h-switch w-switch rounded-pill bg-bg-control" />
        </div>
      ))}
      <div className="border-t border-border-divider px-20 py-12">
        <span className="block h-12 w-120 rounded-4 bg-bg-control" />
      </div>
    </div>
  );
}

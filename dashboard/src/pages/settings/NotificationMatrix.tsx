import type {
  NotificationChannel,
  NotificationChannelName,
  NotificationKind,
} from "@koopla/spec/types";
import { CHANNEL_NAME, KINDS } from "./notificationWords.js";

const HEAD =
  "py-10 font-mono text-11-5 font-regular tracking-40 text-text-subtle uppercase";

interface NotificationMatrixProps {
  /** The channels as the person sees them: a save in flight already applied. */
  channels: readonly NotificationChannel[];
  /** The channels with a save in flight: their column is aria-disabled. */
  busy: ReadonlySet<NotificationChannelName>;
  owner: boolean;
  onToggle: (channel: NotificationChannel, kind: NotificationKind) => void;
}

/**
 * What each channel sends (design/specs/dashboard-settings.md §4.1): a table
 * of the two kinds against the three channels. Owners tick native
 * checkboxes; everyone else reads ✓ or – (§6.2).
 */
export function NotificationMatrix({
  channels,
  busy,
  owner,
  onToggle,
}: NotificationMatrixProps) {
  return (
    <table className="w-full border-collapse">
      <caption className="sr-only">What each channel sends</caption>
      <thead>
        <tr className="border-t border-border-divider">
          <th scope="col" className={`${HEAD} pr-8 pl-20 text-left`}>
            What to send
          </th>
          {channels.map((channel) => (
            <th
              key={channel.channel}
              scope="col"
              className={`${HEAD} w-matrix-col text-center last:w-80 last:pr-16`}
            >
              {CHANNEL_NAME[channel.channel]}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {KINDS.map((kind) => (
          <tr key={kind.kind} className="border-t border-border-divider">
            <th scope="row" className="py-12 pr-8 pl-20 text-left font-regular">
              <span className="block text-14 text-text-primary">
                {kind.title}
              </span>
              <span className="mt-3 block text-12-5 text-text-subtle">
                {kind.subline}
              </span>
            </th>
            {channels.map((channel) => {
              const sends = channel.kinds.includes(kind.kind);
              return (
                <td
                  key={channel.channel}
                  className="w-matrix-col text-center last:w-80 last:pr-16"
                >
                  {owner ? (
                    <span className="mx-auto flex size-copy items-center justify-center">
                      <input
                        type="checkbox"
                        checked={sends}
                        aria-disabled={busy.has(channel.channel) || undefined}
                        aria-label={`${CHANNEL_NAME[channel.channel]}: ${kind.inName}`}
                        onChange={() => {
                          if (!busy.has(channel.channel))
                            onToggle(channel, kind.kind);
                        }}
                        className="focus-ring size-16 accent-accent-default"
                      />
                    </span>
                  ) : sends ? (
                    <>
                      <span aria-hidden="true" className="text-accent-fg">
                        ✓
                      </span>
                      <span className="sr-only">sends</span>
                    </>
                  ) : (
                    <>
                      <span aria-hidden="true" className="text-text-subtle">
                        –
                      </span>
                      <span className="sr-only">doesn't send</span>
                    </>
                  )}
                </td>
              );
            })}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

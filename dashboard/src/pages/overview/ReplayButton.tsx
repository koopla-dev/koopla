import type { DeliverySummary } from "@koopla/spec/types";
import { useId, useState } from "react";
import { ApiError } from "../../api/errors.js";
import { startReplay } from "../../api/queries.js";
import type { Announce } from "../../features/pairing/announce.js";
import { Forbidden, useGuard } from "../../features/roles/guard.js";
import { Icon } from "../../ui/Icon.js";

type State =
  | { kind: "idle" }
  | { kind: "sending" }
  /** The replay started, or the call was replayed from somewhere else. */
  | { kind: "gone"; replay: string | undefined }
  | { kind: "error"; title: string };

/**
 * The Replay button on an Event stream line that failed (spec §12.7). It
 * replays the one call as it ran. It goes once the replay starts, and comes
 * back only if that replay fails too.
 */
export function ReplayButton({
  event,
  delivery,
  onSend,
  onDone,
  announce,
}: {
  /** The event's app and name, for the button's name. */
  event: string;
  delivery: DeliverySummary;
  /**
   * The request goes out: the line stays while the stream moves its call
   * on, which can come before the answer.
   */
  onSend: () => void;
  /** The answer came; gone, the button went and the line's link takes focus. */
  onDone: (gone: boolean) => void;
  announce: Announce;
}) {
  const [state, setState] = useState<State>({ kind: "idle" });
  const describedBy = useId();
  const guard = useGuard();
  const action = `${delivery.app}.${delivery.action}`;

  if (state.kind === "gone") {
    const failedAgain =
      state.replay !== undefined &&
      delivery.replay?.id === state.replay &&
      delivery.state === "failed";
    if (!failedAgain) return null;
  }

  const send = async () => {
    if (state.kind === "sending") return;
    setState({ kind: "sending" });
    onSend();
    try {
      const answer = await guard(() =>
        startReplay({
          select: { ids: [delivery.call] },
          against: "original",
        }),
      );
      setState({ kind: "gone", replay: answer.replay.id });
      onDone(true);
      announce(`Replaying ${action}`);
    } catch (error) {
      if (
        error instanceof ApiError &&
        error.problem?.code === "nothing_to_replay"
      ) {
        setState({ kind: "gone", replay: undefined });
        onDone(true);
        announce("Nothing to replay: it was replayed from somewhere else");
        return;
      }
      onDone(false);
      setState({
        kind: "error",
        title:
          error instanceof ApiError
            ? (error.problem?.title ?? error.message)
            : error instanceof Error
              ? error.message
              : "",
      });
      announce(
        error instanceof Forbidden
          ? error.message
          : `Couldn't replay ${action}`,
      );
    }
  };

  const name = `Replay ${event} to ${action}`;
  if (state.kind === "error") {
    return (
      <>
        <button
          type="button"
          aria-label={`Retry: ${name}`}
          aria-describedby={describedBy}
          onClick={() => void send()}
          className="focus-ring flex h-26 shrink-0 items-center gap-6 rounded-8 border border-border-control px-10 text-12 text-text-secondary hover:border-border-hover hover:text-text-primary"
        >
          <Icon name="retry" size={13} stroke={2} />
          Retry
        </button>
        <span id={describedBy} hidden>
          {state.title}
        </span>
      </>
    );
  }
  const sending = state.kind === "sending";
  return (
    <button
      type="button"
      aria-label={sending ? undefined : name}
      aria-disabled={sending ? true : undefined}
      onClick={() => void send()}
      className="focus-ring h-26 shrink-0 rounded-7 bg-status-danger-fill px-10 text-12 font-semibold text-text-on-accent btn-lift"
    >
      {sending ? "Replaying…" : "Replay"}
    </button>
  );
}

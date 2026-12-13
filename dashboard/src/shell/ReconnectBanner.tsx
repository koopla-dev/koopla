import { useEffect, useState } from "react";
import type { HubStatus } from "../live/connection.js";
import { useHubStatus, useRetryNow } from "../live/live.js";
import { Dot } from "../ui/Dot.js";
import { Icon } from "../ui/Icon.js";
import { hoursMinutesSeconds } from "../ui/time.js";

type BannerState =
  "hidden" | "reconnecting" | "lost" | "offline" | "restored" | "signedOut";

export function bannerState(status: HubStatus): BannerState {
  if (status.browserOffline) return "offline";
  switch (status.phase) {
    case "reconnecting":
      return "reconnecting";
    case "lost":
      return "lost";
    case "online":
      return status.restored ? "restored" : "hidden";
    case "signedOut":
      // A first visit is not an ending: only a session that ended says so.
      return status.sessionEnded ? "signedOut" : "hidden";
    case "connecting":
      return "hidden";
  }
}

/** What the polite live region says when the banner changes state. */
function announcement(state: BannerState, hub: string): string {
  switch (state) {
    case "reconnecting":
      return `Reconnecting to ${hub}`;
    case "lost":
      return `Lost connection to ${hub}`;
    case "offline":
      return "You're offline";
    case "restored":
      return "Back online";
    case "signedOut":
      return `Signed out of ${hub}`;
    case "hidden":
      return "";
  }
}

/**
 * "Next try in 4 s.", counting down each second. It is hidden from screen
 * readers, so they don't hear it every second (spec §3). Mounted only while
 * a try is due, so its clock starts fresh.
 */
function NextTry({ at }: { at: number }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => {
      setNow(Date.now());
    }, 1000);
    return () => {
      clearInterval(id);
    };
  }, []);
  const seconds = Math.max(1, Math.ceil((at - now) / 1000));
  return <span aria-hidden="true"> Next try in {String(seconds)} s.</span>;
}

/**
 * The reconnect banner (spec §3): the first child of main, above the page
 * header. It never takes focus. One polite live region announces only its
 * changes of state; the countdown is hidden from screen readers. The same
 * slot says when a session ended (BORG-445 sign-in spec §4).
 */
export function ReconnectBanner() {
  const status = useHubStatus();
  const retryNow = useRetryNow();
  const state = bannerState(status);
  const hub = status.hub?.name ?? "the hub";
  const nextTry = status.nextAttemptAt !== undefined && (
    <NextTry key={status.nextAttemptAt} at={status.nextAttemptAt} />
  );
  const retry = (
    <button
      type="button"
      onClick={retryNow}
      disabled={status.attempting}
      className="focus-ring ml-auto h-control shrink-0 rounded-8 border border-border-control px-12 text-12 text-text-secondary transition-colors duration-200 hover:bg-bg-hover disabled:opacity-AA"
    >
      {status.attempting ? "Retrying…" : "Retry now"}
    </button>
  );

  return (
    <>
      <div role="status" className="sr-only">
        {announcement(state, hub)}
      </div>
      <div role="alert" className="sr-only">
        {state === "lost" ? `Lost connection to ${hub}.` : ""}
      </div>
      {state === "reconnecting" && (
        <Banner tone="neutral">
          <span
            aria-hidden="true"
            className="size-spinner shrink-0 animate-spin rounded-circle border-2 border-border-hover border-t-accent-fg motion-reduce:hidden"
          />
          <span
            aria-hidden="true"
            className="hidden text-text-muted motion-reduce:inline"
          >
            ↻
          </span>
          <Text title={`Reconnecting to ${hub}…`}>
            Live updates are paused.
            {nextTry}
          </Text>
          {retry}
        </Banner>
      )}
      {state === "lost" && (
        <Banner tone="danger">
          <span className="text-status-danger">
            <Icon name="close" size={14} stroke={2} />
          </span>
          <Text title={`Lost connection to ${hub}.`}>
            What you see may be out of date.
            {status.lastReceivedAt !== undefined &&
              ` Last update ${hoursMinutesSeconds(status.lastReceivedAt)}.`}
            {nextTry}
          </Text>
          {retry}
        </Banner>
      )}
      {state === "offline" && (
        <Banner tone="danger">
          <span className="text-status-danger">
            <Icon name="close" size={14} stroke={2} />
          </span>
          <Text title="You're offline.">
            Koopla reconnects when your network is back.
          </Text>
        </Banner>
      )}
      {state === "signedOut" && (
        <Banner tone="neutral">
          <Text title={`Signed out of ${hub}.`}>
            Your session ended, or your sign-in was reset or removed. Sign in to
            pick up where you left off.
          </Text>
        </Banner>
      )}
      {state === "restored" && (
        <Banner tone="restored">
          <Dot tone="live" />
          <Text title="Back online.">Live updates are on again.</Text>
        </Banner>
      )}
    </>
  );
}

const TONES = {
  neutral: "bg-bg-surface border-border-default",
  danger: "bg-bg-danger-subtle border-status-danger/40",
  restored: "bg-bg-surface border-accent-fg/40",
} as const;

function Banner({
  tone,
  children,
}: {
  tone: keyof typeof TONES;
  children: React.ReactNode;
}) {
  return (
    <div
      className={`flex animate-banner-in flex-wrap items-center gap-10 rounded-12 border px-14 py-10 text-13 motion-reduce:animate-none ${TONES[tone]}`}
    >
      {children}
    </div>
  );
}

function Text({
  title,
  children,
}: {
  title: string;
  children: React.ReactNode;
}) {
  return (
    <p className="m-0 min-w-0 flex-1">
      <span className="font-medium text-text-primary">{title}</span>{" "}
      <span className="text-text-muted">{children}</span>
    </p>
  );
}

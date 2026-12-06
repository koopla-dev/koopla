import { useHubStatus } from "../live/live.js";
import { Dot, type DotTone } from "../ui/Dot.js";
import { hoursMinutes } from "./time.js";

interface CardState {
  tone: DotTone;
  /** The line under the name. */
  line: string;
  /** What the accessible name adds after the hub's name. */
  spoken: string;
}

/** The hub's tile letter: the first letter of its name, or # (spec §2). */
export function initial(name: string): string {
  const first = name.charAt(0);
  return /\p{L}/u.test(first) ? first.toUpperCase() : "#";
}

/** "v0.1.0" for a release, the bare version otherwise ("dev"). */
const versionText = (v: string) => (/^\d/.test(v) ? `v${v}` : v);

/**
 * The hub card: its name and health (spec §2). A plain group, not a button:
 * P1 has one hub, so the artboard's switcher chevron is left out.
 */
export function HubCard() {
  const status = useHubStatus();
  const name = status.hub?.name ?? "Hub";
  const state = cardState(status);

  return (
    <div
      role="group"
      aria-label={`${name}, ${state.spoken}`}
      className="flex items-center gap-10 rounded-12 border border-border-default bg-bg-surface p-10"
    >
      <span className="relative flex size-hub-tile shrink-0 items-center justify-center rounded-8 bg-bg-control font-mono text-12 text-accent-fg">
        {initial(name)}
        <Dot
          tone={state.tone}
          pulse={state.tone === "live"}
          className="absolute -right-2 -bottom-2 outline-2 outline-bg-surface"
        />
      </span>
      <span className="flex min-w-0 flex-1 flex-col gap-2" aria-hidden="true">
        <span className="truncate text-14 font-medium" title={name}>
          {name}
        </span>
        <span className="truncate text-12 text-text-subtle">{state.line}</span>
      </span>
    </div>
  );
}

function cardState(status: ReturnType<typeof useHubStatus>): CardState {
  switch (status.phase) {
    case "connecting":
      return { tone: "neutral", line: "Connecting…", spoken: "connecting" };
    case "reconnecting":
      return { tone: "neutral", line: "Reconnecting…", spoken: "reconnecting" };
    case "signedOut":
      // The hub answered: it is up. Never "Offline" (sign-in spec §2).
      return { tone: "neutral", line: "Signed out", spoken: "signed out" };
    case "lost": {
      const since =
        status.downSince === undefined
          ? ""
          : ` since ${hoursMinutes(status.downSince)}`;
      return {
        tone: "danger",
        line: `Offline${since}`,
        spoken: `offline${since}`,
      };
    }
    case "online": {
      if (status.hub?.health.status === "degraded") {
        return {
          tone: "warning",
          line: "Degraded · see Settings",
          spoken: "degraded",
        };
      }
      const version = versionText(status.hub?.version ?? "");
      return {
        tone: "live",
        line: `self-hosted · ${version}`,
        spoken: `online, self-hosted, ${version}`,
      };
    }
  }
}

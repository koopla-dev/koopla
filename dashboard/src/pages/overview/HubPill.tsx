import { useHubStatus } from "../../live/live.js";
import { Dot, type DotTone } from "../../ui/Dot.js";

/**
 * "Hub online" beside the search button, 38px like it (spec §2). Plain text:
 * the reconnect banner does the announcing.
 */
export function HubPill() {
  const status = useHubStatus();
  const [tone, text] = pill(status);
  return (
    <span className="flex h-field items-center gap-8 rounded-10 border border-border-default px-12 text-13 whitespace-nowrap text-text-secondary">
      <Dot tone={tone} pulse={tone === "live"} />
      {text}
    </span>
  );
}

function pill(status: ReturnType<typeof useHubStatus>): [DotTone, string] {
  switch (status.phase) {
    case "connecting":
      return ["neutral", "Connecting…"];
    case "reconnecting":
      return ["neutral", "Reconnecting…"];
    case "lost":
      return ["danger", "Hub offline"];
    // Main shows the sign-in panel then, never a page; named for the switch.
    case "signedOut":
      return ["neutral", "Signed out"];
    case "online":
      return status.hub?.health.status === "degraded"
        ? ["warning", "Hub degraded"]
        : ["live", "Hub online"];
  }
}

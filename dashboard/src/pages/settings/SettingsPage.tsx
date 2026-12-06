import { useHubName } from "../../live/live.js";
import { Placeholder } from "../../ui/Placeholder.js";

/** Settings: a placeholder until its page issue builds it. */
export function SettingsPage() {
  return <Placeholder title="Settings" hub={useHubName()} />;
}

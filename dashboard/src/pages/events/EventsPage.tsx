import { useHubName } from "../../live/live.js";
import { Placeholder } from "../../ui/Placeholder.js";

/** Events: a placeholder until its page issue builds it. */
export function EventsPage() {
  return <Placeholder title="Events" hub={useHubName()} />;
}

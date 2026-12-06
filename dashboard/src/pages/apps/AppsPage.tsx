import { useHubName } from "../../live/live.js";
import { Placeholder } from "../../ui/Placeholder.js";

/** Apps: a placeholder until its page issue builds it. */
export function AppsPage() {
  return <Placeholder title="Apps" hub={useHubName()} />;
}

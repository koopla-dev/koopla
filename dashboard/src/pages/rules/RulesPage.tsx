import { useHubName } from "../../live/live.js";
import { Placeholder } from "../../ui/Placeholder.js";

/** Rules: a placeholder until its page issue builds it. */
export function RulesPage() {
  return <Placeholder title="Rules" hub={useHubName()} />;
}

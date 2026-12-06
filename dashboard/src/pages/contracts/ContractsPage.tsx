import { useHubName } from "../../live/live.js";
import { Placeholder } from "../../ui/Placeholder.js";

/** Contracts: a placeholder until its page issue builds it. */
export function ContractsPage() {
  return <Placeholder title="Contracts" hub={useHubName()} />;
}

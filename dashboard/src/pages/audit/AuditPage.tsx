import { useHubName } from "../../live/live.js";
import { Placeholder } from "../../ui/Placeholder.js";

/** Audit log: a placeholder until its page issue builds it. */
export function AuditPage() {
  return <Placeholder title="Audit log" hub={useHubName()} />;
}

import { useHubName } from "../../live/live.js";
import { Placeholder } from "../../ui/Placeholder.js";
import { SearchButton } from "../../ui/SearchButton.js";

/** Overview: a placeholder until its page issue builds it. */
export function OverviewPage() {
  return (
    <Placeholder
      title="Overview"
      hub={useHubName()}
      actions={<SearchButton />}
    />
  );
}

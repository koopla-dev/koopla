import { can, useYou } from "../../features/roles/useYou.js";
import { Icon } from "../../ui/Icon.js";

/**
 * "Only owners can change these. You're an editor." (design/specs/
 * dashboard-settings.md §6.3): the one line at the top of a Settings section
 * whose controls the person can't use. Nothing for an owner, or before the
 * hub has said who is asking. Not a live region: it doesn't announce on load.
 */
export function OwnerNote() {
  const you = useYou();
  if (you.role === undefined || can(you, "owner")) return null;
  return (
    <p className="m-0 mt-6 flex items-center gap-6 text-12-5 text-text-subtle">
      <Icon name="info" size={14} />
      Only owners can change these. You're {you.role === "editor"
        ? "an"
        : "a"}{" "}
      {you.role}.
    </p>
  );
}

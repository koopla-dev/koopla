import { Icon } from "../../ui/Icon.js";
import { useYou } from "./useYou.js";

/**
 * The one line that says why controls are missing (design/specs/
 * dashboard-settings.md §6.3): under a page's subtitle, for a viewer, on each
 * page where something is hidden. It is a fact about the person, not a
 * problem, so it is quiet text and not a live region.
 */
export function RoleNote() {
  const { role } = useYou();
  if (role !== "viewer") return null;
  return (
    <p className="m-0 mt-6 flex items-center gap-6 text-12-5 text-text-subtle">
      <Icon name="info" size={14} />
      <span>
        You're a viewer: you can see everything but not change it. An owner can
        change your role.
      </span>
    </p>
  );
}

import type { Member, Role } from "@koopla/spec/types";
import { useHubStatus } from "../../live/live.js";

const RANK: Record<Role, number> = { viewer: 1, editor: 2, owner: 3 };

/** Who is asking, as the hub says in GET /api/v1/hub's `you` (ADR-0038 §8). */
export interface You {
  /** Nothing is known until the hub's first message arrives. */
  known: boolean;
  /** "operator" acts as an owner and has no member. */
  kind: "operator" | "member";
  role: Role | undefined;
  member: Member | null;
}

/** The person asking, from the stream's latest hub message. */
export function useYou(): You {
  const { hub } = useHubStatus();
  if (!hub)
    return { known: false, kind: "operator", role: undefined, member: null };
  return { known: true, ...hub.you };
}

/**
 * Whether the person has at least this role. Until the hub has answered
 * nothing is allowed, so a control never flashes for a role that can't use
 * it (spec §6). The hub checks every change anyway: this only keeps people
 * from pressing what will fail.
 */
export function can(you: You, least: Role): boolean {
  return you.role !== undefined && RANK[you.role] >= RANK[least];
}

/** `can` for the person asking: `const may = useCan(); may("editor")`. */
export function useCan(): (least: Role) => boolean {
  const you = useYou();
  return (least) => can(you, least);
}

/** A role as people say it: "Owner". */
export function roleName(role: Role): string {
  return role.charAt(0).toUpperCase() + role.slice(1);
}

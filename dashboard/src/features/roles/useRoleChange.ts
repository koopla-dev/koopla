import type { Role } from "@koopla/spec/types";
import { useEffect, useRef } from "react";
import { can, useYou } from "./useYou.js";

const allows = (role: Role, least: Role) =>
  can({ known: true, kind: "member", role, member: null }, least);

/**
 * Says so in the page's polite live region when the person's role drops
 * below `least` during a visit (spec §6.5): their controls have just gone,
 * and what they were using closed with them.
 */
export function useEditingClosed(
  announce: (text: string) => void,
  least: "editor" | "owner" = "editor",
): void {
  const { role } = useYou();
  const before = useRef(role);
  useEffect(() => {
    const was = before.current;
    before.current = role;
    if (was === undefined || role === undefined) return;
    if (allows(was, least) && !allows(role, least))
      announce(`Your role is now ${role}. Editing was closed.`);
  }, [role, least, announce]);
}

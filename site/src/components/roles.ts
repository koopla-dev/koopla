/**
 * The CLI's colour roles as token utilities, with the board's terminal
 * colours on bg.surface (spec §7.2). Dim is text.subtle, not text.hint,
 * which is 4.1:1 on bg.surface.
 */
import type { Role } from "../snippets/transcript.ts";

export const ROLE_CLASS: Readonly<Record<Role, string>> = {
  fg: "text-text-muted",
  bold: "text-text-primary",
  dim: "text-text-subtle",
  green: "text-accent-default",
  red: "text-status-danger",
  yellow: "text-status-warning",
  blue: "text-status-info",
};

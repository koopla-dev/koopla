import type { Hub } from "@koopla/spec/types";
import { getJSON } from "../../api/client.js";
import { ApiError } from "../../api/errors.js";
import { useRetryNow } from "../../live/live.js";

/**
 * What a `403 forbidden` says (design/specs/dashboard-settings.md §6.4): it
 * means the person's role changed since the page last looked, so the page
 * names the role the control needs and the role they have now. The needed
 * role is the problem's `role`.
 */
export function forbiddenWords(
  needs: "editor" | "owner" | undefined,
  now: string | undefined,
): string {
  const who = needs === "owner" ? "Only owners" : "Only editors and owners";
  return now === undefined
    ? `${who} can do this.`
    : `${who} can do this. Your role is now ${now}.`;
}

/**
 * Turns a failed write into its 403 message, or undefined for any other
 * error, which each control words itself. The hub says who the person is now
 * (GET /api/v1/hub), because the role the page holds is the one that just
 * failed; the stream is asked to reconnect, so the page re-renders for the
 * new role and the control goes away (§6.4, §6.5). The message stays where
 * the control showed its errors.
 */
export function useForbidden(): (
  error: unknown,
) => Promise<string | undefined> {
  const refresh = useRetryNow();
  return async (error) => {
    if (!(error instanceof ApiError) || error.status !== 403) return undefined;
    const needs = error.problem?.role;
    let now: string | undefined;
    try {
      now = (await getJSON<Hub>("/api/v1/hub")).you.role;
    } catch {
      now = undefined; // the message still reads without it
    }
    refresh();
    return forbiddenWords(
      needs === "owner" || needs === "editor" ? needs : undefined,
      now,
    );
  };
}

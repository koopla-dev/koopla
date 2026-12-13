import type { InviteCreated, Role } from "@koopla/spec/types";
import { ApiError, NetworkError } from "../../api/errors.js";

/** The roles an invite or a change can name, lowest first. */
export const ROLES: readonly Role[] = ["viewer", "editor", "owner"];

/** "a viewer", "an editor", "an owner". */
export function aRole(role: Role): string {
  return `${role === "viewer" ? "a" : "an"} ${role}`;
}

/** A person's first name, for "Mira's old token" (spec §3.3). */
export function firstName(name: string): string {
  return name.split(/\s+/u)[0] ?? name;
}

/** The invite result's line about the email (spec §3.3's table). */
export function emailLine(created: InviteCreated): {
  text: string;
  warn: boolean;
} {
  const to = created.invite.email;
  if (created.emailed)
    return {
      text: `We emailed the link to ${to}. You can also copy it and send it yourself.`,
      warn: false,
    };
  switch (created.emailError) {
    case "refused":
      return {
        text: `The mail server refused the message. Copy the link and send it to ${to} yourself.`,
        warn: true,
      };
    case "unreachable":
      return {
        text: `Couldn't reach the mail server. Copy the link and send it to ${to} yourself.`,
        warn: true,
      };
    default:
      return {
        text: `Email isn't set up on this hub, so nothing was sent. Copy the link and send it to ${to} yourself.`,
        warn: false,
      };
  }
}

/** The words of a failed write that no control words itself (spec §3.3). */
export function failedWords(error: unknown, did: string): string {
  if (error instanceof NetworkError)
    return "Couldn't reach the hub. Try again.";
  const message =
    error instanceof Error ? error.message.replace(/\.$/, "") : "unknown error";
  return `Couldn't ${did}: ${message}.`;
}

/** The problem's message for a pointer, from a 422. */
export function problemAt(error: unknown, at: string): string | undefined {
  return error instanceof ApiError
    ? error.problem?.problems?.find((p) => p.at === at)?.message
    : undefined;
}

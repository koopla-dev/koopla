// A pairing or link code as people type it (ADR-0016 §4, ADR-0035 §4): both
// have the same form. It defines no command.
import { checkHubAPI } from "@koopla/spec/validate";

/**
 * A code in its canonical form: upper case, spaces and hyphens dropped, KPL
 * optional (ADR-0016 §4). Anything that can't be one comes back trimmed.
 */
export function normaliseCode(value: string): string {
  let text = value.toUpperCase().replace(/[\s-]/gu, "");
  if (text.length === 9 && text.startsWith("KPL")) text = text.slice(3);
  return text.length === 6
    ? `KPL-${text.slice(0, 3)}-${text.slice(3)}`
    : value.trim();
}

/** Whether a value is a code once normalised (the spec's pattern). */
export function isPairingCode(value: string): boolean {
  return checkHubAPI("PairingCodeText", normaliseCode(value)).length === 0;
}

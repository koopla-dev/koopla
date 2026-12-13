// What init's actions and events questions offer, and what each chooses by
// default (ADR-0014 §5). Pure: koopla test's drift check asks it for --yes's
// choices, so init's --yes and drift can't diverge (ADR-0021 §11.4).
import type { JsonObject } from "../kit/index.js";
import type { Found } from "./finders/index.js";
import type {
  ActionCandidate,
  EventCandidate,
  Origin,
} from "./finders/finder.js";
import { membersOf } from "./json.js";

export interface Offer {
  readonly name: string;
  /** Undefined for an entry only in koopla.json. */
  readonly origin: Origin | undefined;
  readonly chosen: boolean;
  /** In koopla.json, and no finder traces it to the code (spec §2.1). */
  readonly stale: boolean;
}

export interface Offered {
  readonly actions: readonly Offer[];
  readonly events: readonly Offer[];
}

export interface OfferOptions {
  /** --yes: nothing is asked, no entry is removed, and only what the SDK
   * declares is added. */
  readonly yes: boolean;
}

/**
 * What the actions and events questions offer. A scan that finds nothing at
 * all can't read this app's code, so it calls nothing stale (spec §2.1).
 * Neither is an entry the SDK declares in a call init can't read yet: it is
 * kept as it is (spec §1.1).
 */
export function offersOf(
  found: Found<unknown>,
  file: JsonObject | undefined,
  options: OfferOptions,
): Offered {
  const read = found.actions.length + found.events.length > 0;
  const unread = (kind: "action" | "event"): ReadonlySet<string> =>
    new Set(
      found.unread.flatMap((u) =>
        u.kind === kind && u.name !== undefined ? [u.name] : [],
      ),
    );
  return {
    actions: offers(
      found.actions,
      file,
      "actions",
      read,
      options.yes,
      unread("action"),
    ),
    events: offers(
      found.events,
      file,
      "events",
      read,
      options.yes,
      unread("event"),
    ),
  };
}

/** The names an offer list chooses by default. */
export function chosenOf(offered: readonly Offer[]): ReadonlySet<string> {
  return new Set(offered.filter((o) => o.chosen).map((o) => o.name));
}

/**
 * Candidates and entries only in koopla.json, offered together. Chosen by
 * default: what koopla.json has, what the SDK declares, and on a first run
 * each candidate's suggestion (ADR-0014 §5). --yes takes no suggestion, so it
 * never adds what the SDK doesn't declare. A stale entry is the exception:
 * not chosen, except under --yes, which never removes an entry.
 */
function offers(
  candidates: readonly (ActionCandidate<unknown> | EventCandidate<unknown>)[],
  file: JsonObject | undefined,
  section: "actions" | "events",
  read: boolean,
  yes: boolean,
  unread: ReadonlySet<string>,
): Offer[] {
  const inFile = Object.keys(membersOf(file?.[section]));
  return [
    ...candidates.map((candidate) => ({
      name: candidate.name,
      origin: candidate.origin,
      chosen:
        inFile.includes(candidate.name) ||
        candidate.origin.kind === "sdk" ||
        (file === undefined && candidate.suggested && !yes),
      stale: false,
    })),
    ...inFile
      .filter((name) => !candidates.some((c) => c.name === name))
      .map((name) => ({
        name,
        origin: undefined,
        chosen: !read || yes || unread.has(name),
        stale: read && !unread.has(name),
      })),
  ];
}

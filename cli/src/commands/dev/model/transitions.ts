// What happened, read off the copies of an event the stream sends (ADR-0033
// §5): received, delivered, retrying, failed and not routed, each emitted
// once per call id and run attempt (attempts − replay.base). A copy that
// skipped states between two messages emits what its newest copy shows;
// nothing is invented. The log, JSON Lines, the counts and the replay
// toasts read them, with the state changes the model sees itself.
import type { App, DeliverySummary, EventSummary } from "@koopla/spec/types";
import type { RuleFileInfo } from "./rules.js";

/** Something that happened to an event or one of its deliveries. */
export type DeliveryTransition =
  | {
      readonly kind: "received";
      readonly at: number;
      readonly event: EventSummary;
    }
  | {
      readonly kind: "not-routed";
      readonly at: number;
      readonly event: EventSummary;
      readonly why: "no_rule" | "contract";
    }
  | {
      readonly kind: "delivered" | "failed";
      readonly at: number;
      readonly event: EventSummary;
      readonly delivery: DeliverySummary;
    }
  | {
      readonly kind: "retrying";
      readonly at: number;
      readonly event: EventSummary;
      readonly delivery: DeliverySummary;
      /** The attempt of the run that failed: another is due. */
      readonly attempt: number;
    };

/** Something that happened to an app or the rules, as the model saw it. */
export type StateTransition =
  | { readonly kind: "app-connected"; readonly at: number; readonly app: App }
  | {
      readonly kind: "app-offline";
      readonly at: number;
      readonly app: App;
      /** Its calls waiting for it already. */
      readonly held: number;
    }
  | {
      readonly kind: "app-back";
      readonly at: number;
      readonly app: App;
      /** Its calls held while it was away, going out now. */
      readonly held: number;
    }
  | {
      readonly kind: "published";
      readonly at: number;
      readonly app: App;
      readonly previous: string;
      /** The active rules that use the app. */
      readonly rules: number;
      /** The rules its contract pauses now: none when it is compatible. */
      readonly breaks: readonly string[];
      /** Of those, the ones this publish paused: not already paused by hand. */
      readonly paused: readonly string[];
    }
  | {
      readonly kind: "rules-applied";
      readonly at: number;
      readonly files: readonly string[];
      readonly changed: readonly string[];
      readonly added: readonly string[];
      readonly removed: readonly string[];
    }
  | {
      readonly kind: "rules-refused";
      readonly at: number;
      /** Only the files with problems. */
      readonly files: readonly RuleFileInfo[];
    };

export type Transition = DeliveryTransition | StateTransition;

/** The keys of what an event has already emitted. */
export type Emitted = ReadonlySet<string>;

/** When an attempt ended, at the hub: its start plus its duration. */
function endOf(d: DeliverySummary, event: EventSummary): number {
  return d.last === null
    ? Date.parse(event.receivedAt)
    : Date.parse(d.last.startedAt) + d.last.durationMs;
}

/**
 * The transitions this copy of an event shows that weren't emitted yet,
 * in rule order, and the keys emitted after it.
 */
export function transitionsOf(
  event: EventSummary,
  emitted: Emitted,
): { readonly transitions: DeliveryTransition[]; readonly emitted: Emitted } {
  const transitions: DeliveryTransition[] = [];
  const keys = new Set(emitted);
  const once = (key: string, transition: DeliveryTransition): void => {
    if (keys.has(key)) return;
    keys.add(key);
    transitions.push(transition);
  };
  const received = Date.parse(event.receivedAt);
  once(`r|${event.id}`, { kind: "received", at: received, event });
  if (!event.valid || event.deliveries.length === 0)
    once(`n|${event.id}`, {
      kind: "not-routed",
      at: received,
      event,
      why: event.valid ? "no_rule" : "contract",
    });
  for (const delivery of event.deliveries) {
    const run = `${delivery.call}|${delivery.replay?.id ?? ""}`;
    const base = delivery.replay?.base ?? 0;
    const at = endOf(delivery, event);
    switch (delivery.state) {
      case "delivered":
        once(`d|${run}`, { kind: "delivered", at, event, delivery });
        break;
      case "failed":
        once(`f|${run}`, { kind: "failed", at, event, delivery });
        break;
      case "pending":
      case "sending": {
        const last = delivery.last;
        // The newest attempt failed, it belongs to this run, and another
        // is due or in flight.
        if (last === null || last.outcome === "ok" || last.attempt <= base)
          break;
        const attempt = last.attempt - base;
        once(`t|${run}|${String(attempt)}`, {
          kind: "retrying",
          at,
          event,
          delivery,
          attempt,
        });
        break;
      }
      case "paused":
        break;
    }
  }
  return { transitions, emitted: keys };
}

// Transitions as log lines (spec cli-dev §13.1, §13.2): the kit's logLine
// prints them plain or pretty. Sending, queued and paused deliveries get no
// line; the app's off line and a rule's pause say it once.
import type { DeliverySummary, EventSummary } from "@koopla/spec/types";
import {
  t,
  type ClockTime,
  type LogLine,
  type LogProblem,
  type Text,
} from "../../../kit/index.js";
import {
  APPS,
  NO_RULE_PARTS,
  RULES,
  contractParts,
  deliveredParts,
  didntLoad,
  findingChange,
  findingPath,
  notLoadedParts,
  retryParts,
  stepParts,
  type Said,
} from "../copy.js";
import type { Transition } from "../model/index.js";
import { deliveryProblems, lastAttempt, type Reads } from "./reads.js";

/** A moment in ms as this machine's local time of day: the kit's clockTime. */
export type Clock = (ms: number) => ClockTime;

/** A said line, at a time or, for a start or stop line, at none. */
export function saidLine(said: Said, time?: ClockTime): LogLine {
  return {
    symbol: said.symbol ?? "none",
    ...(time === undefined ? {} : { time }),
    subject: said.subject,
    detail: said.detail,
  };
}

/** "shop.order.paid → invoicer.create_invoice", always whole. */
function route(event: EventSummary, d: DeliverySummary): Text {
  return [
    `${event.app}.${event.event}`,
    " ",
    t.symbol("flowsTo"),
    " ",
    `${d.app}.${d.action}`,
  ];
}

const problems = (
  list: readonly { readonly at: string; readonly message: string }[],
): LogProblem[] => list.map((p) => ({ at: p.at, message: p.message }));

/** The lines a transition prints: none, one, or one per file. */
export function linesOf(tr: Transition, reads: Reads, clock: Clock): LogLine[] {
  const time = clock(tr.at);
  switch (tr.kind) {
    case "received":
      return [];
    case "delivered":
      return [
        {
          symbol: "done",
          time,
          subject: route(tr.event, tr.delivery),
          detail: deliveredParts(tr.delivery),
          id: tr.event.id,
        },
      ];
    case "retrying": {
      const d = tr.delivery;
      const base = d.replay?.base ?? 0;
      const last = lastAttempt(reads, d.call, tr.attempt + base) ?? d.last;
      return [
        {
          symbol: "retrying",
          time,
          subject: route(tr.event, d),
          detail: retryParts(
            last,
            tr.attempt + 1,
            d.maxAttempts,
            d.state === "pending" && d.dueAt !== undefined
              ? clock(Date.parse(d.dueAt))
              : null,
          ),
          id: tr.event.id,
        },
      ];
    }
    case "failed": {
      const d = tr.delivery;
      return [
        {
          symbol: "failed",
          time,
          subject: route(tr.event, d),
          detail: stepParts({
            delivery: d,
            last: lastAttempt(reads, d.call, d.last?.attempt) ?? null,
            offline: false,
            due: null,
          }),
          id: tr.event.id,
          problems: problems(deliveryProblems(reads, d.call, d.last?.attempt)),
        },
      ];
    }
    case "not-routed": {
      const subject = `${tr.event.app}.${tr.event.event}`;
      return [
        tr.why === "no_rule"
          ? {
              symbol: "none",
              time,
              subject,
              detail: NO_RULE_PARTS,
              id: tr.event.id,
            }
          : {
              symbol: "failed",
              time,
              subject,
              detail: contractParts(
                tr.event.app,
                reads.detail?.version ?? null,
              ),
              id: tr.event.id,
              problems: problems(reads.detail?.problems ?? []),
            },
      ];
    }
    case "app-connected":
      return [saidLine(APPS.connected(tr.app), time)];
    case "app-offline":
      return [saidLine(APPS.offline(tr.app.app), time)];
    case "app-back":
      return [saidLine(APPS.back(tr.app.app, tr.held), time)];
    case "published": {
      const version = tr.app.current.version;
      if (tr.breaks.length === 0)
        return [saidLine(APPS.published(tr.app.app, version, tr.rules), time)];
      return [
        {
          ...saidLine(
            APPS.breaks(tr.app.app, version, tr.breaks.length, tr.paused),
            time,
          ),
          problems: (reads.findings ?? []).map((f) => ({
            at: findingPath(f),
            message: findingChange(f),
          })),
        },
      ];
    }
    case "rules-applied":
      return [
        saidLine(
          RULES.applied(
            tr.files,
            tr.changed.length,
            tr.added.length,
            tr.removed.length,
          ),
          time,
        ),
      ];
    case "rules-refused":
      return tr.files.map((f) => ({
        symbol: "failed",
        time,
        subject: didntLoad(f.path),
        detail: notLoadedParts(f.problems[0]?.line ?? null),
        problems: problems(f.problems),
      }));
  }
}

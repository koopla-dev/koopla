// One event, in the right pane (spec cli-dev §7.1): its id and where it
// came from, the dashboard's timeline, the payload, and one CALL section
// per delivery. Loading and failed reads keep the header from the row.
import type {
  App,
  DeliveryDetail,
  EventDetail,
  EventSummary,
} from "@koopla/spec/types";
import { spinnerFrame, t, type Text } from "../../../kit/index.js";
import {
  DELETED_ATTEMPTS,
  EVENT_LOADING,
  NO_RESPONSE_BODY,
  SECTIONS,
  TIMELINE,
  attemptLine,
  callHeading,
  eventFailed,
  eventFrom,
  eventTitle,
  hasNoBody,
  noInput,
  responseHeading,
  statusWords,
  stepParts,
} from "../copy.js";
import { deliveryStatus, type EventView } from "../model/index.js";
import { jsonLines } from "./json.js";
import { BLANK, type Line } from "./lines.js";
import type { Look } from "./look.js";
import { joined, saidText } from "./text.js";

/** The spinner shows once a read takes this long (spec §7.1). */
export const LOADING_AFTER_MS = 300;
/** How fast the spinner turns, as the kit's does. */
const SPINNER_STEP_MS = 90;

/** "shop.order.paid · 14:28:03" (spec §7.1). */
export function eventDetailTitle(e: EventSummary, look: Look): Text {
  return joined(
    eventTitle(`${e.app}.${e.event}`, look.clock(Date.parse(e.receivedAt))),
  );
}

export interface EventFacts {
  readonly view: EventView;
  /** The row's copy, for the header while the detail loads. */
  readonly summary: EventSummary | undefined;
  readonly apps: ReadonlyMap<string, App>;
  readonly now: number;
}

export function eventDetailLines(facts: EventFacts, look: Look): Line[] {
  const { view } = facts;
  const head = facts.view.detail ?? facts.summary;
  const lines: Line[] = [{ text: view.id, tone: "detail" }];
  if (head !== undefined)
    lines.push({
      text: joined(
        eventFrom(head.app, look.clock(Date.parse(head.receivedAt))),
      ),
    });
  if (view.detail === null) {
    if (view.problem !== null) {
      const words = eventFailed(view.problem);
      lines.push(
        BLANK,
        {
          text: saidText(
            { symbol: "failed", subject: words.title, detail: [] },
            { gap: " ", details: null },
          ),
          tone: "bad",
        },
        { text: words.problem, tone: "detail" },
        { text: words.retry },
      );
    } else if (facts.now - view.since >= LOADING_AFTER_MS)
      lines.push(BLANK, {
        text: `${spinnerFrame((facts.now - view.since) / SPINNER_STEP_MS, look.glyphs)} ${EVENT_LOADING}`,
      });
    return lines;
  }
  const detail = view.detail;
  lines.push(BLANK, ...timeline(detail, facts.apps, look));
  lines.push(BLANK, { text: SECTIONS.payload, tone: "detail" });
  lines.push(...jsonLines(detail.payload, 2));
  for (const d of detail.deliveries) lines.push(BLANK, ...call(d, look));
  return lines;
}

/** The dashboard's steps (dashboard-events §5.2), with the CLI's symbols. */
function timeline(
  detail: EventDetail,
  apps: ReadonlyMap<string, App>,
  look: Look,
): Line[] {
  const step = (s: Parameters<typeof saidText>[0]): Line => ({
    text: saidText(s, { gap: "  ", details: "detail" }),
  });
  const at = look.clock(Date.parse(detail.receivedAt));
  const lines: Line[] = [
    step(TIMELINE.received(at, detail.valid, detail.version)),
  ];
  if (!detail.valid) {
    lines.push(step(TIMELINE.notRouted(detail.app, detail.version)));
    for (const p of detail.problems ?? [])
      lines.push({ text: `${p.at}: ${p.message}`, indent: 4, tone: "bad" });
    return lines;
  }
  const rules = [...new Set(detail.deliveries.map((d) => d.rule))];
  lines.push(
    step(
      rules.length === 0
        ? TIMELINE.matchedNone(`${detail.app}.${detail.event}`)
        : TIMELINE.matched(rules),
    ),
  );
  for (const d of detail.deliveries) {
    const offline = apps.get(d.app)?.presence.status === "offline";
    const status = deliveryStatus(d, offline);
    const words = statusWords(status);
    const failed = d.state === "failed";
    lines.push(
      { text: [t.symbol(words.symbol), " ", `${d.app}.${d.action}`] },
      {
        text: joined(
          stepParts({
            delivery: d,
            last: d.calls.at(-1) ?? null,
            offline,
            due: d.dueAt === undefined ? null : look.clock(Date.parse(d.dueAt)),
          }),
        ),
        indent: 4,
        tone: failed ? "bad" : "detail",
      },
    );
  }
  return lines;
}

/** One CALL section (spec §7.1, dashboard-events §5.4). */
function call(d: DeliveryDetail, look: Look): Line[] {
  const label = (text: Text): Line => ({ text, tone: "detail" });
  const lines: Line[] = [
    label(joined(callHeading(`${d.app}.${d.action}`, d.rule))),
  ];
  if (d.reason === "mapping_error") {
    lines.push(label(SECTIONS.mapProblems));
    for (const p of d.problems ?? [])
      lines.push({ text: `${p.at}: ${p.message}`, indent: 2, tone: "bad" });
  } else if (d.input !== undefined) {
    lines.push(label(SECTIONS.inputSent), ...jsonLines(d.input, 2));
  } else {
    lines.push(label(SECTIONS.input), {
      text: noInput(d),
      indent: 2,
      tone: "detail",
    });
  }
  if (d.calls.length === 0) {
    if (d.attempts > 0)
      lines.push({ text: DELETED_ATTEMPTS, indent: 2, tone: "detail" });
    return lines;
  }
  if (d.calls.length > 1) {
    lines.push(label(SECTIONS.attempts));
    for (const a of d.calls)
      lines.push({
        text: joined(attemptLine(a, look.clock(Date.parse(a.startedAt)))),
        indent: 2,
      });
  }
  const last = d.calls.at(-1);
  if (last === undefined) return lines;
  lines.push(
    label(
      joined(
        responseHeading(last.attempt, look.clock(Date.parse(last.startedAt))),
      ),
    ),
  );
  if (hasNoBody(last.outcome) || last.response === undefined)
    lines.push({ text: NO_RESPONSE_BODY, indent: 2, tone: "detail" });
  else lines.push(...jsonLines(last.response, 2));
  for (const p of last.problems ?? [])
    lines.push({
      text: [t.symbol("failed"), " ", `${p.at}: ${p.message}`],
      indent: 2,
      tone: "bad",
    });
  return lines;
}

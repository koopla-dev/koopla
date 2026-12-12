// 50 events a second for a minute (ADR-0033 §13): the stream sends about
// four activity messages a second of 12 or 13 rows each, and the clock
// ticks. The list stops at 5,000 rows and the model keeps up.
import type { EventSummary } from "@koopla/spec/types";
import { describe, expect, it } from "vitest";
import {
  MAX_ROWS,
  liveRows,
  statusBar,
} from "../../../src/commands/dev/model/index.js";
import { T0, attempt, event, evt, iso } from "./fixtures.js";
import { invoiceOnOrder, invoiceToBudget, world } from "./world.js";

const SECONDS = 60;
const PER_SECOND = 50;
const MESSAGES_PER_SECOND = 4;

/** Event n, received at ms, with two deliveries: one delivered, one queued. */
function busy(n: number, ms: number): EventSummary {
  return event({
    id: evt(1000 + n),
    receivedAt: iso(ms),
    changes: 1,
    status: "pending",
    deliveries: [
      {
        ...invoiceOnOrder,
        state: "delivered",
        attempts: 1,
        last: attempt(1, ms + 5),
      },
      { ...invoiceToBudget, state: "pending", dueAt: iso(ms + 1000) },
    ],
  });
}

describe("50 events a second (ADR-0033 §13)", () => {
  it("stays at 5,000 rows and handles a minute well within it", () => {
    const start = T0 + 5000;
    // Built first, so only the model is timed.
    const batches: { at: number; events: EventSummary[] }[] = [];
    let n = 0;
    for (let s = 0; s < SECONDS; s++)
      for (let m = 0; m < MESSAGES_PER_SECOND; m++) {
        const at = start + s * 1000 + m * (1000 / MESSAGES_PER_SECOND);
        const size = m % 2 === 0 ? 13 : 12;
        const events = Array.from({ length: size }, () => busy(n++, at));
        batches.push({ at, events });
      }
    expect(n / SECONDS).toBeCloseTo(PER_SECOND, 0);

    const run = world().keys("2", "/", "s", "h", "o", "p", "enter");
    const began = performance.now();
    for (const [i, batch] of batches.entries()) {
      run.at(batch.at).activity(...batch.events);
      liveRows(run.state);
      if (i % MESSAGES_PER_SECOND === 0) {
        run.send({ type: "tick" });
        statusBar(run.state);
      }
      run.take();
    }
    const took = performance.now() - began;

    expect(run.state.rows.rows).toHaveLength(MAX_ROWS);
    expect(liveRows(run.state).rows.length).toBeLessThanOrEqual(MAX_ROWS);
    expect(statusBar(run.state).rate).toBeCloseTo(PER_SECOND, -1);
    // Loose: a minute of traffic in well under a minute, on a slow CI box too.
    expect(took).toBeLessThan(15_000);
  });
});

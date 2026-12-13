// 50 events a second for a minute (ADR-0036 §13): the stream sends about
// four activity messages a second of 12 or 13 rows each, and the clock
// ticks. The list stops at 5,000 rows and the model keeps up.
import { describe, expect, it } from "vitest";
import {
  MAX_ROWS,
  liveRows,
  statusBar,
} from "../../../src/commands/dev/model/index.js";
import { T0 } from "./fixtures.js";
import { busyMinute, world } from "./world.js";

const SECONDS = 60;
const PER_SECOND = 50;
const MESSAGES_PER_SECOND = 4;

describe("50 events a second (ADR-0036 §13)", () => {
  it("stays at 5,000 rows and handles a minute well within it", () => {
    const start = T0 + 5000;
    // Built first, so only the model is timed.
    const batches = busyMinute(start, SECONDS);
    const n = batches.reduce((sum, b) => sum + b.events.length, 0);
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

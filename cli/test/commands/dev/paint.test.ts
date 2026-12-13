// 50 events a second, painted (ADR-0033 §13, spec cli-dev §4, §6.3): the
// model, the screen, the kit's frame clock and paintScreen on a fake clock.
// A minute of activity at 50 events a second, the clock's tick, and keys
// at scattered times: at most 10 paints in any second, every key painted
// within 100 ms, the list stopping at 5,000 rows, and drawing kept fast.
import { describe, expect, it } from "vitest";
import {
  MAX_ROWS,
  type MsgBody,
} from "../../../src/commands/dev/model/index.js";
import { ScreenLoop } from "../../../src/commands/dev/screen/index.js";
import { FRAME_MS } from "../../../src/kit/index.js";
import { LOOK } from "./board.js";
import { T0, key } from "./fixtures.js";
import { busyMinute, world } from "./world.js";

const SIZE = { columns: 160, rows: 44 };
const KEYS = ["down", "j", "up", "2", "1", "3", "tab", "k", "g", "p", "p", "G"];

/** A small linear congruential generator: the same "random" times every run. */
function scattered(seed: number): () => number {
  let state = seed;
  return () => {
    state = (Math.imul(state, 1_103_515_245) + 12_345) >>> 0;
    return state / 2 ** 32;
  };
}

interface Scheduled {
  readonly at: number;
  readonly msg: MsgBody | "key";
}

describe("the screen loop's slots (ADR-0033 §6)", () => {
  it("paints a key at once after a due paint that changed nothing on screen", () => {
    const run = world();
    const loop = new ScreenLoop(LOOK, SIZE);
    loop.changed(T0);
    expect(loop.paint(run.state, T0)).not.toBe("");
    // Marked, but the same cells: nothing is written, and no slot is used.
    loop.changed(T0 + 50);
    expect(loop.paint(run.state, T0 + 100)).toBe("");
    run.at(T0 + 101).send({ type: "key", key: key("3"), view: loop.view });
    run.take();
    expect(loop.changed(T0 + 101)).toBe(T0 + 101);
    expect(loop.paint(run.state, T0 + 101)).not.toBe("");
    // The next change waits for the slot after that write.
    expect(loop.changed(T0 + 102)).toBe(T0 + 201);
  });
});

describe("painting at 50 events a second (ADR-0033 §13)", () => {
  it("paints at most 10 times a second and every key within 100 ms", () => {
    const start = T0 + 5000;
    const schedule: Scheduled[] = busyMinute(start).map(({ at, events }) => ({
      at,
      msg: { type: "stream", event: { kind: "activity", events } },
    }));
    for (let s = 0; s < 60; s++)
      schedule.push({ at: start + s * 1000 + 500, msg: { type: "tick" } });
    const random = scattered(42);
    for (let i = 0; i < 180; i++)
      schedule.push({ at: start + Math.floor(random() * 60_000), msg: "key" });
    schedule.sort((a, b) => a.at - b.at);

    const run = world();
    const loop = new ScreenLoop(LOOK, SIZE);
    const paints: number[] = [];
    const latencies: number[] = [];
    let pending: number[] = [];
    let painting = 0;
    let keys = 0;
    let now = run.now;
    loop.changed(now);

    const paintDue = (until: number): void => {
      for (;;) {
        const due = loop.dueAt(now);
        if (due === null || due > until) return;
        now = due;
        const began = performance.now();
        const out = loop.paint(run.state, now);
        painting += performance.now() - began;
        if (out === null) continue;
        // A due paint that changed no cell writes nothing: not a frame.
        if (out !== "") paints.push(now);
        latencies.push(...pending.map((at) => now - at));
        pending = [];
      }
    };

    for (const item of schedule) {
      paintDue(item.at);
      now = item.at;
      run.at(now);
      if (item.msg === "key") {
        run.send({
          type: "key",
          key: key(KEYS[keys++ % KEYS.length] ?? "down"),
          view: loop.view,
        });
        pending.push(now);
      } else run.send(item.msg);
      run.take();
      loop.changed(now);
    }
    paintDue(Number.POSITIVE_INFINITY);

    // At most 10 paints in any second.
    let most = 0;
    for (let i = 0, j = 0; i < paints.length; i++) {
      while ((paints[j] ?? Infinity) < (paints[i] ?? 0) - 999) j += 1;
      most = Math.max(most, i - j + 1);
    }
    expect(most).toBeLessThanOrEqual(10);
    for (let p = 1; p < paints.length; p++)
      expect((paints[p] ?? 0) - (paints[p - 1] ?? 0)).toBeGreaterThanOrEqual(
        FRAME_MS,
      );
    // Four activity messages, a tick and three keys a second, some of which
    // change no cell (a key at the top of a list): a frame for most of them,
    // never two within 100 ms (above).
    expect(paints.length).toBeGreaterThan(300);

    // Every key painted within 100 ms.
    expect(latencies).toHaveLength(180);
    expect(Math.max(...latencies)).toBeLessThanOrEqual(FRAME_MS);

    // The list stops at 5,000 rows, and the last paint shows the newest.
    expect(run.state.rows.rows).toHaveLength(MAX_ROWS);
    expect(loop.grid?.text(0)).toContain("koopla dev");

    // Loose: a minute's paints in well under a minute, on a slow CI box too.
    expect(painting).toBeLessThan(20_000);
    // A minute of model updates as well as paints: the whole suite runs in
    // parallel, so the default 5 s is too tight.
  }, 180_000);
});

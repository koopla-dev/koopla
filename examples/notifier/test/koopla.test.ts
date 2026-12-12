import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  app,
  Notifications,
  rememberedCalls,
  type OutboxEntry,
  type Received,
} from "../src/koopla.js";

const at = new Date("2026-12-12T09:30:00.000Z");
const input = {
  title: "Order ord_1001 paid",
  body: "ada@example.com paid 42.5 EUR",
};

describe("Notifications", () => {
  let dir: string;
  let shown: Received[];

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "notifier-"));
    shown = [];
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  function notifications(outbox?: string): Notifications {
    const taking = new Notifications({ outbox, now: () => at });
    taking.onShow((notification) => shown.push(notification));
    return taking;
  }

  it("shows a call's notification, with its call and time", async () => {
    const result = await notifications().take(input, {
      id: "call_1",
      attempt: 1,
    });

    expect(result).toEqual({ shown: true });
    expect(shown).toEqual([{ ...input, call: "call_1", at: at.toISOString() }]);
  });

  it("shows a call once, however often it arrives", async () => {
    const taking = notifications();
    await taking.take(input, { id: "call_1", attempt: 1 });
    const again = await taking.take(input, { id: "call_1", attempt: 2 });
    await taking.take(input, { id: "call_2", attempt: 1 });

    expect(again).toEqual({ shown: true });
    expect(shown.map((notification) => notification.call)).toEqual([
      "call_1",
      "call_2",
    ]);
  });

  it(`forgets the oldest call past ${String(rememberedCalls)}`, async () => {
    const taking = notifications();
    for (let i = 0; i <= rememberedCalls; i++) {
      await taking.take(input, { id: `call_${String(i)}`, attempt: 1 });
    }
    await taking.take(input, {
      id: `call_${String(rememberedCalls)}`,
      attempt: 2,
    });
    await taking.take(input, { id: "call_0", attempt: 2 });

    expect(shown).toHaveLength(rememberedCalls + 2);
    expect(shown.at(-1)?.call).toBe("call_0");
  });

  it("appends every call to the outbox as it arrived, repeats too", async () => {
    const outbox = join(dir, "outbox.jsonl");
    const taking = notifications(outbox);
    await taking.take(input, { id: "call_1", attempt: 1 });
    await taking.take(input, { id: "call_1", attempt: 2 });

    const lines = (await readFile(outbox, "utf8"))
      .trimEnd()
      .split("\n")
      .map((line) => JSON.parse(line) as OutboxEntry);
    expect(lines).toEqual([
      { id: "call_1", attempt: 1, input },
      { id: "call_1", attempt: 2, input },
    ]);
    expect(shown).toHaveLength(1);
  });

  it("writes no outbox without one", async () => {
    await notifications().take(input, { id: "call_1", attempt: 1 });

    expect(shown).toHaveLength(1);
  });
});

describe("app", () => {
  it("is idle until connect()", () => {
    expect(app.connection).toBe("idle");
  });
});

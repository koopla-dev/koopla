import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ReplayCache, replayCapacity, replayWindowMs } from "../src/replay.js";

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
});
afterEach(() => {
  vi.useRealTimers();
});

describe("ReplayCache", () => {
  it("keeps an attempt for 10 minutes, twice the signature's tolerance", () => {
    const cache = new ReplayCache();

    expect(cache.add("call_1", 1)).toBe(true);
    expect(cache.add("call_1", 1)).toBe(false);
    expect(cache.has("call_1", 2)).toBe(false);
    vi.advanceTimersByTime(replayWindowMs - 1);
    expect(cache.has("call_1", 1)).toBe(true);
    vi.advanceTimersByTime(1);
    expect(cache.has("call_1", 1)).toBe(false);
    expect(replayWindowMs).toBe(600_000);
  });

  it("drops the oldest attempt beyond its capacity", () => {
    const cache = new ReplayCache(replayWindowMs, 2);
    cache.add("call_1", 1);
    cache.add("call_2", 1);
    cache.add("call_3", 1);

    expect(cache.has("call_1", 1)).toBe(false);
    expect(cache.has("call_2", 1)).toBe(true);
    expect(cache.has("call_3", 1)).toBe(true);
    expect(replayCapacity).toBe(10_000);
  });
});

// koopla dev words a delivery as the Events page does (spec cli-dev §6.2,
// dashboard-events §1 and §5). The CLI keeps its own copy of those words,
// so this test reads the outcomes and reasons from hub-api.schema.json: a
// new one fails here until koopla dev words it.
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import type { CallOutcome, DeliverySummary } from "@koopla/spec/types";
import { describe, expect, it } from "vitest";
import {
  REFUSED,
  STATUS_OUTCOME,
  STATUS_REASON,
  attemptWords,
  millis,
  perMinute,
  rate,
  statusWords,
  stepParts,
  type FailReason,
} from "../../src/commands/dev/copy.js";
import { deliveryStatus } from "../../src/commands/dev/model/index.js";
import { moved } from "./dev/fixtures.js";

const require = createRequire(import.meta.url);
const schema = JSON.parse(
  readFileSync(require.resolve("@koopla/spec/hub-api.schema.json"), "utf8"),
) as {
  $defs: {
    CallOutcome: { enum: CallOutcome[] };
    CallAttempt: { properties: { reason: { enum: string[] } } };
    DeliverySummary: { properties: { reason: { enum: FailReason[] } } };
  };
};
const outcomes = schema.$defs.CallOutcome.enum;
const reasons = schema.$defs.DeliverySummary.properties.reason.enum;
const refusals = schema.$defs.CallAttempt.properties.reason.enum;

const failed = (
  reason: FailReason,
  outcome: CallOutcome | null,
): DeliverySummary => ({
  rule: "invoice-to-budget",
  call: "call_4f2a91c07d3e8b16",
  app: "budget",
  action: "add_row",
  state: "failed",
  attempts: 5,
  maxAttempts: 5,
  reason,
  last:
    outcome === null
      ? null
      : {
          attempt: 5,
          outcome,
          startedAt: "2026-12-12T14:29:10.002Z",
          durationMs: 41,
        },
  replay: null,
});

describe("the status column (spec §6.2)", () => {
  it("has words for every outcome but ok", () => {
    expect(Object.keys(STATUS_OUTCOME).sort()).toEqual(
      outcomes.filter((o) => o !== "ok").sort(),
    );
  });

  it("has words for every reason an outcome doesn't explain", () => {
    expect(Object.keys(STATUS_REASON).sort()).toEqual(
      reasons
        .filter((r) => r !== "not_retryable" && r !== "attempts_exhausted")
        .sort(),
    );
  });

  it.each(outcomes.filter((o) => o !== "ok"))(
    "words a call that failed with %s in 16 cells at most",
    (outcome) => {
      const words = statusWords(
        deliveryStatus(failed("attempts_exhausted", outcome), false),
      );
      expect(words.symbol).toBe("failed");
      expect(`x ${words.words}`.length).toBeLessThanOrEqual(16);
    },
  );

  it.each([
    ["attempts_exhausted", "output_invalid", "schema"],
    ["not_retryable", "input_invalid", "input schema"],
    ["attempts_exhausted", "app_error", "app error"],
    ["not_retryable", "bad_response", "bad response"],
    ["attempts_exhausted", "timeout", "timeout"],
    ["attempts_exhausted", "unreachable", "unreachable"],
    ["not_retryable", "refused", "refused"],
    ["attempts_exhausted", "interrupted", "interrupted"],
    ["mapping_error", null, "map failed"],
    ["expired", "timeout", "expired"],
    ["outcome_unknown", "timeout", "no outcome"],
    ["rule_removed", null, "rule removed"],
  ] as const)("%s after %s is ✕ %s", (reason, outcome, words) => {
    expect(statusWords(deliveryStatus(failed(reason, outcome), false))).toEqual(
      {
        symbol: "failed",
        words,
      },
    );
  });

  it("words every other state as the spec's table", () => {
    const d = failed("not_retryable", "ok");
    const pending = moved(d, "pending");
    expect(
      [
        moved(d, "delivered"),
        {
          ...moved(d, "delivered"),
          last: {
            attempt: 5,
            outcome: "ok" as const,
            startedAt: "2026-12-12T14:29:10.002Z",
            durationMs: 1234,
          },
        },
        { ...pending, attempts: 1 },
        { ...moved(d, "sending"), attempts: 1 },
        { ...pending, attempts: 0 },
        { ...moved(d, "paused"), attempts: 0 },
      ].map((x, i) => statusWords(deliveryStatus(x, i === 4))),
    ).toEqual([
      { symbol: "done", words: "41 ms" },
      { symbol: "done", words: "1.2 s" },
      { symbol: "retrying", words: "retry 2/5" },
      { symbol: "waiting", words: "sending" },
      { symbol: "waiting", words: "queued" },
      { symbol: "paused", words: "paused" },
    ]);
  });
});

describe("the timeline's sub lines (dashboard-events §5.2)", () => {
  it("has words for every refusal", () => {
    expect(Object.keys(REFUSED).sort()).toEqual([...refusals].sort());
  });

  it.each(outcomes)("words an attempt that ended %s", (outcome) => {
    expect(attemptWords({ outcome, durationMs: 38 })).not.toBe("");
  });

  it.each(reasons)("words a delivery that failed for %s", (reason) => {
    expect(
      stepParts({
        delivery: failed(reason, "timeout"),
        last: null,
        offline: false,
        due: null,
      }).length,
    ).toBeGreaterThan(0);
  });

  it("words the spec's samples", () => {
    expect(
      stepParts({
        delivery: failed("attempts_exhausted", "output_invalid"),
        last: { outcome: "output_invalid", durationMs: 40, version: "3.1.0" },
        offline: false,
        due: null,
      }),
    ).toEqual(["output breaks contract v3.1.0", "gave up after 5 of 5"]);
    expect(
      stepParts({
        delivery: {
          ...moved(failed("not_retryable", "unreachable"), "pending"),
          attempts: 1,
          dueAt: "2026-12-12T14:28:34.000Z",
        },
        last: null,
        offline: false,
        due: { hours: 14, minutes: 28, seconds: 34, milliseconds: 0 },
      }),
    ).toEqual(["unreachable", "retry 2 of 5 at 14:28:34"]);
  });
});

describe("numbers", () => {
  it.each([
    [38, "38 ms"],
    [1_234, "1.2 s"],
    [12_400, "12 s"],
  ])("millis(%d) is %s", (ms, words) => {
    expect(millis(ms)).toBe(words);
  });

  it.each([
    [92, "92/m"],
    [9_999, "9999/m"],
    [12_345, "12k/m"],
  ])("perMinute(%d) is %s", (n, words) => {
    expect(perMinute(n)).toBe(words);
  });

  it.each([
    [11.4, "11.4 ev/s"],
    [0, "0.0 ev/s"],
    [123.4, "123 ev/s"],
  ])("rate(%d) is %s", (n, words) => {
    expect(rate(n)).toBe(words);
  });
});

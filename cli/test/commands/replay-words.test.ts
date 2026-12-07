// koopla replay words a failed call as the Events page does (spec
// cli-replay, "Shared words"). The CLI keeps its own copy of the
// dashboard's words, so this test reads the outcomes and reasons from
// hub-api.schema.json: a new one fails here until the CLI words it.
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import type { CallAttempt, CallOutcome } from "@koopla/spec/types";
import { describe, expect, it } from "vitest";
import {
  attemptWords,
  failureWords,
  millis,
  OUTCOME_WHY,
  REFUSED,
  whyOf,
  type FailReason,
} from "../../src/commands/replay/copy.js";
import { plainText, t } from "../../src/kit/index.js";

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

const attempt = (more: Partial<CallAttempt>): CallAttempt => ({
  attempt: 1,
  startedAt: "2026-12-07T10:58:00.120Z",
  durationMs: 38,
  outcome: "ok",
  ...more,
});

describe("the why, short (dashboard-events §1)", () => {
  it("has words for every outcome but ok", () => {
    expect(Object.keys(OUTCOME_WHY).sort()).toEqual(
      outcomes.filter((o) => o !== "ok").sort(),
    );
  });

  it.each(reasons)("words %s", (reason) => {
    expect(whyOf(reason, "app_error")).not.toBe("");
  });

  it.each([
    ["mapping_error", undefined, "map failed"],
    ["expired", undefined, "expired"],
    ["outcome_unknown", "timeout", "outcome unknown"],
    ["not_retryable", "output_invalid", "schema mismatch"],
    ["attempts_exhausted", "timeout", "timeout"],
    ["attempts_exhausted", "app_error", "app error"],
    ["not_retryable", undefined, "failed"],
  ] as const)("%s after %s is %s", (reason, outcome, words) => {
    expect(whyOf(reason, outcome)).toBe(words);
  });
});

describe("the last attempt, long (dashboard-events §5)", () => {
  it("has words for every refusal", () => {
    expect(Object.keys(REFUSED).sort()).toEqual([...refusals].sort());
  });

  it.each(outcomes)("words %s", (outcome) => {
    expect(attemptWords(attempt({ outcome }))).not.toBe("");
  });

  it.each([
    [
      { outcome: "output_invalid", version: "3.1.0" },
      "output breaks contract v3.1.0",
    ],
    [{ outcome: "app_error", errorCode: -32001 }, "app error -32001 in 38 ms"],
    [{ outcome: "timeout", durationMs: 10_000 }, "timed out after 10 s"],
    [{ outcome: "unreachable" }, "unreachable"],
    [{ outcome: "refused", reason: "app_not_found" }, "refused: app not found"],
    [{ outcome: "ok", durationMs: 44 }, "200 OK in 44 ms"],
  ] as const)("%j is %s", (more, words) => {
    expect(attemptWords(attempt(more))).toBe(words);
  });

  it("expired and outcome unknown say so, whatever the attempt", () => {
    const base = {
      call: "call_4f2a91c07d3e8b16",
      event: "evt_01KC2D4F6H8J0K2M4N6P8Q0R2S",
      app: "budget",
      action: "add_row",
      last: attempt({ outcome: "timeout", durationMs: 10_000 }),
    };
    expect(plainText(failureWords({ ...base, reason: "expired" }))).toBe(
      "expired after 72 h",
    );
    expect(failureWords({ ...base, reason: "outcome_unknown" })).toEqual([
      "outcome unknown",
      t.detail("not retried, the action isn't idempotent"),
    ]);
    expect(plainText(failureWords({ ...base, reason: "not_retryable" }))).toBe(
      "timed out after 10 s",
    );
    expect(
      plainText(failureWords({ ...base, reason: "not_retryable", last: null })),
    ).toBe("failed");
  });

  it.each([
    [38, "38 ms"],
    [1_234, "1.2 s"],
    [12_400, "12 s"],
  ])("millis(%d) is %s", (ms, words) => {
    expect(millis(ms)).toBe(words);
  });
});

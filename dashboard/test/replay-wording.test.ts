// The replay decisions and words (BORG-405 spec §12, ADR-0021): what a click
// replays, whether a rule changed, skips, plans and progress.
import { describe, expect, it } from "vitest";
import {
  againstWords,
  byAction,
  changedLine,
  detailOffer,
  listSelection,
  mapNote,
  progressParts,
  replayRun,
  ruleChange,
  skipGroups,
  skipNote,
  takesWords,
  type RuleChange,
  type Words,
} from "../src/features/events/replay.js";
import {
  deliveryPill,
  phaseOf,
  rowPill,
  runAttempts,
  stepSub,
} from "../src/features/events/wording.js";
import { delivery, detailOf, event, schemaMismatch } from "./events-data.js";
import {
  activeRule,
  deliveryReplay,
  item,
  replay,
  replayedCall,
  ruleSet,
} from "./replay-data.js";

const say = (words: readonly Words[]) => words.map((x) => x.text).join("");
const strong = (words: readonly Words[]) =>
  words.filter((x) => x.strong).map((x) => x.text);
const none = new Set<string>();
const same = (): RuleChange => "same";
const mapFailed = schemaMismatch({ reason: "mapping_error", last: null });

describe("a replayed delivery counts its run (§12.1)", () => {
  const replayed = replayedCall({
    state: "pending",
    attempts: 3,
    replay: deliveryReplay({ base: 3 }),
  });

  it("reads attempts − base", () => {
    expect(runAttempts(replayed)).toBe(0);
    expect(runAttempts({ ...replayed, attempts: 5 })).toBe(2);
  });

  it("sends and retries by the run", () => {
    // Before its run's first attempt, a replay reads "◌ sending" (§12.7).
    expect(phaseOf(replayed, none)).toBe("sending");
    expect(phaseOf({ ...replayed, state: "sending", attempts: 4 }, none)).toBe(
      "sending",
    );
    expect(phaseOf({ ...replayed, attempts: 4 }, none)).toBe("retrying");
  });

  it("a delivered replay reads ✓ replayed, spoken in words", () => {
    const done = { ...replayed, state: "delivered" as const, attempts: 4 };
    expect(deliveryPill(done, none)).toMatchObject({
      glyph: "✓",
      text: "replayed",
      spoken: "delivered on replay",
    });
    expect(rowPill(event(1, { deliveries: [done] }), none).text).toBe(
      "replayed",
    );
  });

  it("an ordinary delivery keeps its time", () => {
    expect(deliveryPill(delivery("r", "budget.add_row"), none).text).toBe(
      "38 ms",
    );
  });

  it("the step counts the run's attempts", () => {
    const d = detailOf(
      event(2, {
        deliveries: [
          {
            ...replayed,
            state: "failed",
            reason: "attempts_exhausted",
            attempts: 8,
            last: {
              attempt: 8,
              outcome: "timeout",
              startedAt: replayed.last?.startedAt ?? "",
              durationMs: 10_000,
            },
          },
        ],
      }),
    ).deliveries[0];
    if (!d) throw new Error("no delivery");
    expect(stepSub(d, none)).toMatch(/gave up after 5 of 5$/);
  });

  it("the run's state, for the timeline step", () => {
    expect(replayRun(replayed, none)).toBe("waiting");
    expect(replayRun({ ...replayed, app: "budget" }, new Set(["budget"]))).toBe(
      "queued",
    );
    expect(
      replayRun({ ...replayed, state: "sending", attempts: 4 }, none),
    ).toBe("sending");
    expect(
      replayRun({ ...replayed, state: "sending", attempts: 5 }, none),
    ).toBe("retrying");
    expect(replayRun({ ...replayed, state: "delivered" }, none)).toBe(
      "delivered",
    );
    expect(replayRun({ ...replayed, state: "failed" }, none)).toBe("failed");
  });
});

describe("whether a rule changed (§12.3)", () => {
  const then = ruleSet(3, [activeRule("a", "x"), activeRule("b", "y")]);

  it("compares the rule's digest, not the revision", () => {
    const now = ruleSet(4, [activeRule("a", "x"), activeRule("b", "z")]);
    expect(ruleChange("a", then, now, false)).toBe("same");
    expect(ruleChange("b", then, now, false)).toBe("changed");
  });

  it("knows a rule that left the set", () => {
    expect(ruleChange("b", then, ruleSet(4, []), false)).toBe("inactive");
  });

  it("waits for both sets, and counts a failed read as changed", () => {
    expect(ruleChange("a", undefined, then, false)).toBe("unknown");
    expect(ruleChange("a", undefined, undefined, true)).toBe("changed");
  });
});

describe("the detail's offer (§12.3)", () => {
  it("nothing when nothing failed", () => {
    expect(detailOffer([delivery("r", "budget.add_row")], same)).toBe(
      undefined,
    );
  });

  it("one failed call: Replay now, as it ran", () => {
    expect(detailOffer([schemaMismatch()], same)).toEqual({
      kind: "button",
      count: 1,
      against: "original",
      choice: false,
      changed: [],
      label: "Replay now",
    });
  });

  it("two: Replay 2 failed calls", () => {
    const two = [schemaMismatch(), schemaMismatch({ rule: "other" })];
    expect(detailOffer(two, same)).toMatchObject({
      label: "Replay 2 failed calls",
    });
  });

  it("a changed rule offers the choice", () => {
    expect(detailOffer([schemaMismatch()], () => "changed")).toMatchObject({
      choice: true,
      changed: ["invoice-to-budget"],
    });
  });

  it("a failed map with a changed rule: the current rule, no choice", () => {
    expect(detailOffer([mapFailed], () => "changed")).toMatchObject({
      kind: "button",
      against: "current",
      choice: false,
      label: "Replay with the current rule",
    });
    expect(
      detailOffer([mapFailed, { ...mapFailed, rule: "b" }], () => "changed"),
    ).toMatchObject({
      label: "Replay 2 failed calls with the current rules",
    });
  });

  it("a failed map waits for the rules, then explains", () => {
    expect(detailOffer([mapFailed], () => "unknown")).toEqual({
      kind: "waiting",
    });
    expect(detailOffer([mapFailed], same)).toEqual({
      kind: "note",
      rule: "invoice-to-budget",
      why: "unchanged",
    });
    expect(detailOffer([mapFailed], () => "inactive")).toEqual({
      kind: "note",
      rule: "invoice-to-budget",
      why: "inactive",
    });
  });

  it("the words around the choice", () => {
    expect(say(changedLine(["a"]))).toBe("a changed since this event arrived.");
    expect(say(changedLine(["a", "b"]))).toBe(
      "2 rules changed since this event arrived: a, b.",
    );
    expect(againstWords("original", 8, 9)).toBe(
      "Sends the same input again, with revision 8.",
    );
    expect(againstWords("current", 8, 9)).toBe(
      "Maps the payload again with revision 9. The call keeps its id, so an app that already ran it returns its first result.",
    );
    expect(againstWords("current", 8, undefined)).toMatch(
      /^Maps the payload again\. /,
    );
    expect(say(mapNote("r", "unchanged"))).toBe(
      "Its map failed, and r hasn't changed since, so a replay would fail the same way. Fix the map, apply the rules, then replay.",
    );
    expect(say(mapNote("r", "inactive"))).toBe(
      "Its map failed, and r isn't active any more, so there's nothing to replay it with.",
    );
  });
});

describe("skip notes (§12.5)", () => {
  const note = (
    code:
      | "no_input"
      | "rule_not_active"
      | "rule_not_matching"
      | "map_failed"
      | "changed",
    reason: "mapping_error" | "not_retryable" = "not_retryable",
    active = true,
  ) =>
    skipNote(
      { ...item(), skip: { code } },
      "invoicer.invoice.created",
      reason,
      active,
    );

  it("words each code, with its fix", () => {
    expect(say(note("no_input").words)).toBe(
      "budget.add_row wasn't replayed: its map failed when it ran, so there's no input to send.",
    );
    expect(note("no_input").fix).toEqual({
      label: "Replay with the current rule",
      against: "current",
    });
    expect(note("no_input", "mapping_error", false).fix).toBe(undefined);
    expect(say(note("rule_not_active").words)).toBe(
      "budget.add_row wasn't replayed: invoice-to-budget isn't active any more.",
    );
    expect(note("rule_not_active").fix).toEqual({
      label: "Replay as it ran",
      against: "original",
    });
    expect(say(note("rule_not_matching").words)).toBe(
      "budget.add_row wasn't replayed: invoice-to-budget no longer listens for invoicer.invoice.created.",
    );
    expect(say(note("map_failed").words)).toBe(
      "budget.add_row wasn't replayed: the current map of invoice-to-budget fails on this payload.",
    );
    expect(note("map_failed").fix?.label).toBe("Replay as it ran");
    expect(note("map_failed", "mapping_error").fix).toBe(undefined);
    expect(say(note("changed").words)).toBe(
      "budget.add_row wasn't replayed: it changed just before, perhaps replayed from somewhere else.",
    );
    expect(note("changed").fix).toBe(undefined);
  });

  it("sets the action and the rule in bold", () => {
    expect(strong(note("rule_not_active").words)).toEqual([
      "budget.add_row",
      "invoice-to-budget",
    ]);
  });
});

describe("the batch (§12.6)", () => {
  it("replays the list's own filter, without its statuses", () => {
    expect(
      listSelection({ app: "budget", status: ["failed"], q: "", rule: "r" }),
    ).toEqual({ app: "budget", rule: "r" });
    expect(listSelection({ status: ["failed"], q: "inv" })).toEqual({
      q: "inv",
    });
  });

  it("says what it takes", () => {
    expect(say(takesWords({}))).toBe(
      "Every failed call on this hub, from the last 7 days.",
    );
    expect(say(takesWords({ app: "budget", rule: "r", q: "inv" }))).toBe(
      'Every failed call from the last 7 days that involves budget, for rule r, matching "inv".',
    );
  });

  it("groups calls by action, most first, and skips by code and rule", () => {
    const items = [
      item({ call: "1" }),
      item({ call: "2", app: "mailer", action: "send" }),
      item({ call: "3", app: "mailer", action: "send", rule: "m" }),
      item({ call: "4", skip: { code: "rule_not_active" } }),
      item({ call: "5", skip: { code: "rule_not_active" } }),
      item({
        call: "6",
        rule: "x",
        skip: {
          code: "map_failed",
          problems: [
            { code: "type", at: "$.total", message: "must be a number" },
          ],
        },
      }),
    ];
    expect(byAction(items)).toEqual([
      { action: "mailer.send", count: 2, rules: ["invoice-to-budget", "m"] },
      { action: "budget.add_row", count: 1, rules: ["invoice-to-budget"] },
    ]);
    const groups = skipGroups(items);
    expect(groups.map((g) => say(g.words))).toEqual([
      "2 calls: invoice-to-budget isn't active any more.",
      "1 call: the current map of x fails on its payload.",
    ]);
    expect(groups[1]?.problem).toBe("$.total: must be a number");
  });

  it("the progress line, running and settled", () => {
    const running = replay({
      count: 12,
      progress: {
        pending: 6,
        sending: 1,
        delivered: 4,
        failed: 1,
        untracked: 0,
      },
    });
    expect(progressParts(running, 12, false)).toEqual([
      { text: "Replaying 12 calls" },
      { text: "4 delivered" },
      { text: "1 failed again", danger: true },
      { text: "7 running" },
    ]);
    const settled = replay({
      count: 12,
      progress: {
        pending: 0,
        sending: 0,
        delivered: 10,
        failed: 1,
        untracked: 1,
      },
    });
    expect(progressParts(settled, 11, true).map((p) => p.text)).toEqual([
      "Replayed 12 calls (1 failed after the check)",
      "10 delivered",
      "1 failed again",
      "1 replayed again elsewhere",
      "couldn't refresh",
    ]);
    expect(progressParts(settled, 13, false)[0]?.text).toBe(
      "Replayed 12 calls (1 changed after the check)",
    );
  });
});

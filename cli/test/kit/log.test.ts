// The log line block and JSON Lines records (ADR-0033 §11), against spec
// cli-dev §13's samples, exactly.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { t, type ClockTime, type LogLine } from "../../src/kit/index.js";
import { logLines } from "../../src/kit/log.js";
import type { Look } from "../../src/kit/render.js";
import { scenario } from "../support/commands.js";
import { capture, render, snapshot } from "../support/modes.js";

const spec = readFileSync(
  new URL("../../../design/specs/cli-dev.md", import.meta.url),
  "utf8",
);

/** The nth fenced text block under a heading of spec cli-dev.md. */
function sampleUnder(heading: string, nth = 0): string {
  let open = spec.indexOf(heading);
  for (let i = 0; i <= nth; i++)
    open = spec.indexOf("```text\n", open) + "```text\n".length;
  return spec.slice(open, spec.indexOf("```", open)).trimEnd();
}

const at = (clock: string): ClockTime => {
  const [h = "0", m = "0", rest = "0"] = clock.split(":");
  const [s = "0", ms = "0"] = rest.split(".");
  return {
    hours: Number(h),
    minutes: Number(m),
    seconds: Number(s),
    milliseconds: Number(ms),
  };
};
const route = (from: string, to: string) =>
  [from, " ", t.symbol("flowsTo"), " ", to] as const;

/** Spec cli-dev §13.1's sample, line by line. */
const sample: readonly LogLine[] = [
  {
    symbol: "done",
    subject: "Started a hub on localhost:7400",
    detail: ["throwaway", "nothing is kept after you quit"],
  },
  {
    symbol: "done",
    subject: "Paired shop with localhost:7400",
    detail: ["3 actions", "2 events", "token in .env.local"],
  },
  {
    symbol: "done",
    subject: "Loaded 14 rules from rules/",
    detail: ["watching for changes"],
  },
  {
    symbol: "live",
    time: at("14:28:01.002"),
    subject: "budget connected",
    detail: ["v3.1.0", "desktop"],
  },
  {
    symbol: "done",
    time: at("14:28:03.255"),
    subject: route("shop.order.paid", "invoicer.create_invoice"),
    detail: ["delivered in 41 ms"],
    id: "evt_01KC2D4F6H8J0K2M4N6P8Q0R2S",
  },
  {
    symbol: "retrying",
    time: at("14:28:04.002"),
    subject: route("notes.entry.saved", "crm.upsert_contact"),
    detail: ["unreachable", "retry 2 of 5 at 14:28:34"],
    id: "evt_01KC2D5A7B9C1D3E5F7G9H1J3K",
  },
  {
    symbol: "failed",
    time: at("14:28:05.120"),
    subject: route("invoicer.invoice.created", "budget.add_row"),
    detail: ["output breaks contract v3.1.0", "gave up after 5 of 5"],
    id: "evt_01KC2D6C8D0E2F4G6H8J0K2M4N",
    problems: [{ at: "/amount", message: "must be a number" }],
  },
  {
    symbol: "none",
    time: at("14:28:06.300"),
    subject: "stock.level.low",
    detail: ["no rule listens for it"],
    id: "evt_01KC2D7E9F1G3H5J7K9M1N3P5Q",
  },
  {
    symbol: "failed",
    time: at("14:28:07.010"),
    subject: "shop.order.paid",
    detail: ["breaks shop's contract v2.4.1", "not routed"],
    id: "evt_01KC2D8G0H2J4K6M8N0P2Q4R6S",
    problems: [{ at: "/total", message: "must be a number" }],
  },
  {
    symbol: "done",
    time: at("14:28:09.400"),
    subject: route("shop.order.paid", "invoicer.create_invoice"),
    detail: ["delivered in 38 ms", "attempt 3 of 5", "replayed"],
    id: "evt_01KC2D4F6H8J0K2M4N6P8Q0R2S",
  },
  {
    symbol: "offline",
    time: at("14:29:00.000"),
    subject: "budget went offline",
    detail: ["its calls wait until it's back"],
  },
  {
    symbol: "live",
    time: at("14:29:40.500"),
    subject: "budget is back online",
    detail: ["3 held calls going out"],
  },
  {
    symbol: "failed",
    time: at("14:29:41.000"),
    subject: "budget v3.1.0 breaks 2 rules",
    detail: ["paused invoice-to-budget"],
    problems: [
      {
        at: "add_row.output.amount",
        message: ["number ", t.symbol("flowsTo"), " string"],
      },
      { at: "add_row.output.currency", message: "removed" },
    ],
  },
  {
    symbol: "done",
    time: at("14:30:00.310"),
    subject: "Applied rules/invoice-to-budget.yaml",
    detail: ["1 rule changed"],
  },
  {
    symbol: "failed",
    time: at("14:30:05.020"),
    subject: "rules/invoice-to-budget.yaml didn't load",
    detail: ["line 12"],
    problems: [
      { at: "/map/amount", message: "$.total isn't in shop.order.paid" },
    ],
  },
  {
    symbol: "done",
    subject: "Stopped the hub on localhost:7400",
    detail: ["1204 events in 12m 4s", "41 failed"],
  },
];

const look = (over: Partial<Look>): Look => ({
  pretty: true,
  color: false,
  glyphs: true,
  width: null,
  runner: "koopla",
  ...over,
});

const logScenario = (lines: readonly LogLine[]) =>
  scenario("log", (ui) => {
    for (const line of lines) ui.logLine(line);
  });

describe("ui.logLine, plain (spec cli-dev §13.1)", () => {
  it("prints the spec's sample exactly", async () => {
    const { host } = await capture(["log"], "piped", {
      commands: [logScenario(sample)],
    });
    expect(host.text("stdout").trimEnd()).toBe(
      sampleUnder("### 13.1 Plain (the exact format)", 1),
    );
    expect(host.text("stderr")).toBe("");
  });

  it("is the same with NO_COLOR in a terminal", async () => {
    const { host } = await capture(["log"], "no-color", {
      commands: [logScenario(sample)],
    });
    expect(host.text("stdout").trimEnd()).toBe(
      sampleUnder("### 13.1 Plain (the exact format)", 1),
    );
  });

  it("keeps one record on one line, whatever the data holds", () => {
    const lines = logLines(
      {
        symbol: "none",
        time: at("09:05:07.008"),
        subject: "shop\u001b[2J.order\n.paid\tx",
        detail: ["\u001b]8;;http://evil\u0007link"],
        id: "evt_1\u001b[31m",
        problems: [{ at: "/a\nb", message: "bad\r\nvalue" }],
      },
      look({ pretty: false, glyphs: false }),
    );
    expect(lines).toEqual([
      "none  09:05:07.008  shop.order\\x0a.paid\\x09x  link  evt_1",
      "      problem: /a\\x0ab: bad\\x0d\\x0avalue",
    ]);
  });

  it("pads the time and leaves a line without a time or details bare", () => {
    expect(
      logLines(
        { symbol: "waiting", time: at("01:02:03.004"), subject: "x" },
        look({ pretty: false, glyphs: false }),
      ),
    ).toEqual(["wait  01:02:03.004  x"]);
    expect(
      logLines(
        { symbol: "paused", subject: "x" },
        look({ pretty: false, glyphs: false }),
      ),
    ).toEqual(["pause x"]);
  });
});

describe("ui.logLine, pretty (spec cli-dev §13.2)", () => {
  it("prints the spec's sample exactly where it fits", () => {
    const pretty = sample.flatMap((line) =>
      logLines(line, look({ width: 200 })),
    );
    expect(pretty.join("\n")).toContain(sampleUnder("### 13.2 Pretty"));
  });

  it("drops details from the end with …, never the subject", () => {
    const failed = sample[6];
    if (failed === undefined) throw new Error("no sample line");
    expect(logLines(failed, look({ width: 100 }))).toEqual([
      "✕ 14:28:05  invoicer.invoice.created → budget.add_row  output breaks contract v3.1.0 …",
      "    · /amount: must be a number",
    ]);
    expect(logLines(failed, look({ width: 40 }))[0]).toBe(
      "✕ 14:28:05  invoicer.invoice.created →",
    );
  });

  it("uses words and -> without UTF-8", () => {
    const done = sample[4];
    if (done === undefined) throw new Error("no sample line");
    expect(logLines(done, look({ glyphs: false, width: 80 }))).toEqual([
      "ok    14:28:03  shop.order.paid -> invoicer.create_invoice  delivered in 41 ms",
    ]);
  });

  it("dims ok details and keeps fail and retry details in the default colour", async () => {
    await snapshot(
      "block-log",
      ["log"],
      { commands: [logScenario(sample)], columns: 100 },
      ["pretty", "forced", "no-color", "piped"],
    );
  });
});

describe("ui.record (ADR-0033 §11)", () => {
  const records = scenario("records", (ui) => {
    ui.logLine({ symbol: "done", subject: "printed only as text" });
    ui.record({ type: "started", at: "2026-12-12T14:28:00.000Z", rules: 2 });
    ui.record({ type: "stopped", at: "2026-12-12T14:30:00.000Z", ok: true });
  });

  it("writes one JSON object per line on stdout in --json, nothing on stderr", async () => {
    const { host } = await capture(["records"], "json", {
      commands: [records],
    });
    const [first, second] = host.text("stdout").split("\n");
    expect(JSON.parse(first ?? "")).toEqual({
      type: "started",
      at: "2026-12-12T14:28:00.000Z",
      rules: 2,
    });
    expect(JSON.parse(second ?? "")).toEqual({
      type: "stopped",
      at: "2026-12-12T14:30:00.000Z",
      ok: true,
    });
    expect(host.text("stderr")).toBe("");
  });

  it("writes nothing in the other modes, where logLine prints", async () => {
    const captured = await capture(["records"], "piped", {
      commands: [records],
    });
    expect(render("piped", captured)).toBe(
      "--- stdout\nok    printed only as text\n--- stderr\n(nothing)\n\n[exit 0]\n",
    );
  });
});

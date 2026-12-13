// One rule, in the right pane (spec cli-dev §8.2): name, file and line,
// WHEN and THEN, its state and the last 5 minutes; then its test, when one
// ran (§8.3), in the Test run tab's steps.
import { spinnerFrame, t, type Text } from "../../../kit/index.js";
import {
  SECTIONS,
  TEST,
  fileLine,
  lastFive,
  ruleState,
  testSteps,
} from "../copy.js";
import type { RuleDetails, TestView } from "../model/index.js";
import { jsonLines } from "./json.js";
import { BLANK, type Line } from "./lines.js";
import type { Look } from "./look.js";
import { joined, saidText } from "./text.js";

const SPINNER_STEP_MS = 90;

export function ruleDetailLines(
  d: RuleDetails,
  now: number,
  look: Look,
): Line[] {
  const { rule } = d;
  const state =
    d.state === "contract"
      ? ({
          kind: "contract",
          app: d.breaker?.app ?? "",
          version: d.breaker?.version ?? "",
        } as const)
      : d.state === "manual"
        ? ({ kind: "manual" } as const)
        : ({ kind: "active", revision: d.revision } as const);
  const label = (name: string, value: string): Line => ({
    text: [t.detail(name), "  ", value],
  });
  const last = d.lastFive;
  const lines: Line[] = [
    { text: t.subject(rule.rule) },
    {
      text: t.path(
        d.place === null ? rule.source : fileLine(d.place.path, d.place.line),
      ),
    },
    BLANK,
    label(SECTIONS.when, rule.on),
    label(SECTIONS.then, rule.call),
    {
      text: saidText(ruleState(state, d.pinned), {
        gap: " · ",
        details: "detail",
      }),
    },
    BLANK,
    { text: SECTIONS.lastFive, tone: "detail" },
    {
      text: joined(
        lastFive(last?.ok ?? 0, last?.failed ?? 0, last?.p95 ?? null),
        "  ",
      ),
      indent: 2,
    },
  ];
  if (d.test !== null) lines.push(BLANK, ...testLines(d, d.test, now, look));
  return lines;
}

/** The test's heading, then its spinner, error or steps and input (§8.3). */
function testLines(
  d: RuleDetails,
  test: TestView,
  now: number,
  look: Look,
): Line[] {
  const [callApp = ""] = d.rule.call.split(".");
  const lines: Line[] = [
    { text: joined(TEST.heading(callApp)), tone: "detail" },
  ];
  if (test.status === "running") {
    const frame = spinnerFrame(
      (now - test.since) / SPINNER_STEP_MS,
      look.glyphs,
    );
    lines.push({ text: `${frame} ${TEST.running(test.rule)}` });
    return lines;
  }
  if (test.status === "failed" || test.preview === null) {
    lines.push({
      text: saidText(TEST.failed(test.problem ?? ""), {
        gap: " · ",
        details: null,
      }),
      tone: "bad",
    });
    return lines;
  }
  const preview = test.preview;
  const map = d.rule.definition["map"];
  const received = preview.against?.receivedAt;
  const steps = testSteps(
    {
      on: d.rule.on,
      call: d.rule.call,
      fields:
        typeof map === "object" && map !== null ? Object.keys(map).length : 0,
    },
    preview,
    received === undefined ? null : look.clock(Date.parse(received)),
  );
  for (const step of steps) {
    lines.push({
      text: saidText(step.said, { gap: " · ", details: null }),
    });
    for (const problem of step.problems)
      lines.push({ text: problem, indent: 2, tone: "bad" });
  }
  lines.push(BLANK, { text: SECTIONS.input, tone: "detail" });
  lines.push(
    ...(preview.run === undefined
      ? [{ text: TEST.noInput, indent: 2, tone: "detail" } satisfies Line]
      : jsonLines(preview.run.input, 2)),
  );
  return lines;
}

export const ruleTitle = (d: RuleDetails): Text => d.rule.rule;

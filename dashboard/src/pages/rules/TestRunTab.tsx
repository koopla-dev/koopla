import type { CheckProblem, RulePreview } from "@koopla/spec/types";
import { JsonBox } from "../../ui/JsonBox.js";
import { splitAddress, type Definition } from "./model.js";
import type { PreviewView } from "./usePreview.js";
import { EventLine } from "./EventLine.js";
import { Delayed } from "./parts.js";

/** Says something in the page's polite live region. */
type Announce = (text: string) => void;

type Mark = "ok" | "bad" | "skip" | "none";
interface Step {
  mark: Mark;
  text: string;
  lines?: string[];
}

const MARK: Record<Mark, { glyph: string; tone: string }> = {
  ok: { glyph: "✓", tone: "text-accent-fg" },
  bad: { glyph: "✕", tone: "text-status-danger" },
  skip: { glyph: "–", tone: "text-text-subtle" },
  none: { glyph: "○", tone: "text-text-subtle" },
};

const plural = (n: number, one: string) =>
  `${String(n)} ${n === 1 ? one : `${one}s`}`;

/**
 * The input in the map's order, as Mapping lists its rows: the hub sends
 * it in name order (ADR-0023 §6). Fields the map doesn't name go last.
 */
export function inMapOrder(
  input: Record<string, unknown>,
  def: Definition,
): Record<string, unknown> {
  const fields = Object.keys((def["map"] as object | undefined) ?? {});
  const ordered = [
    ...fields.filter((f) => Object.hasOwn(input, f)),
    ...Object.keys(input).filter((f) => !fields.includes(f)),
  ];
  return Object.fromEntries(ordered.map((f) => [f, input[f]]));
}

/** The steps of a preview (spec §8). Pure. */
export function stepsOf(def: Definition, preview: RulePreview): Step[] {
  const on = typeof def["on"] === "string" ? def["on"] : "";
  const call = typeof def["call"] === "string" ? def["call"] : "";
  const [onApp] = splitAddress(on);
  const [callApp, action] = splitAddress(call);
  const fields = Object.keys((def["map"] as object | undefined) ?? {});
  const { check, run, against } = preview;
  const at = (p: CheckProblem) => `${p.at}: ${p.message}`;
  const steps: Step[] = [];

  steps.push(
    check.problems.length === 0
      ? { mark: "ok", text: "Passes the check koopla rules apply runs" }
      : {
          mark: "bad",
          text: `koopla rules apply would refuse it: ${plural(check.problems.length, "problem")}`,
          lines: check.problems.map(at),
        },
  );

  if (against === undefined) {
    const why = "The rule couldn't run: its app or event is missing.";
    steps.push(
      { mark: "skip", text: why },
      { mark: "skip", text: "" },
      { mark: "skip", text: "" },
    );
  } else {
    if (against.sample !== undefined)
      steps.push({
        mark: "ok",
        text: `Sample built from ${onApp} v${against.version}`,
      });
    else if (against.valid === false)
      steps.push({
        mark: "bad",
        text: `This event breaks ${onApp}'s contract v${against.version}. A real one isn't routed.`,
      });
    else steps.push({ mark: "ok", text: `Event matched ${on}` });

    const failed = (run?.problems ?? []).filter((p) =>
      p.at.startsWith("/map/"),
    );
    const inputs = (run?.problems ?? []).filter((p) =>
      p.at.startsWith("/input"),
    );
    if (run === undefined) {
      steps.push({ mark: "skip", text: "" });
    } else if (failed.length > 0) {
      steps.push({
        mark: "bad",
        text: `Mapping failed on ${String(failed.length)} of ${String(fields.length)} fields: ${failed.map((p) => p.at.slice("/map/".length)).join(", ")}`,
        lines: failed.map((p) => p.message),
      });
    } else {
      const produced = Object.keys(run.input).length;
      steps.push({
        mark: "ok",
        text:
          `Mapping produced ${plural(produced, "field")}` +
          (run.missing.length > 0
            ? ` · ${String(run.missing.length)} gave nothing: ${run.missing.join(", ")}`
            : ""),
      });
    }

    const to = check.to?.split("@")[1];
    if (run === undefined || failed.length > 0) {
      steps.push({ mark: "skip", text: "No input to check: the map failed." });
    } else if (inputs.length > 0) {
      steps.push({
        mark: "bad",
        text: `Input doesn't match ${action}'s schema`,
        lines: inputs.map(at),
      });
    } else if (check.problems.length > 0 && to === undefined) {
      steps.push({
        mark: "skip",
        text: "The input wasn't checked: the rule fails the check.",
      });
    } else {
      steps.push({
        mark: "ok",
        text: `Input matches ${action}'s schema in ${callApp} v${to ?? "?"}`,
      });
    }
  }
  steps.push({
    mark: "none",
    text: `Nothing was sent to ${callApp}. Spec 0.1 has no dry run, so a test never calls an app.`,
  });
  return steps;
}

/** The Test run tab (Rules.dc.html, spec §8): the preview's steps at once. */
export function TestRunTab({
  def,
  preview,
  now,
  announce,
}: {
  def: Definition;
  preview: PreviewView;
  now: number;
  announce: Announce;
}) {
  const on = typeof def["on"] === "string" ? def["on"] : "";
  const call = typeof def["call"] === "string" ? def["call"] : "";
  const [callApp] = splitAddress(call);
  const answer = preview.preview.data;
  const sample = answer?.against?.sample !== undefined;
  // Steps rise only when the rule or the event changes (§8).
  const riseKey = `${String(def["rule"])} ${JSON.stringify(preview.against)}`;
  return (
    <div>
      <EventLine on={on} preview={preview} now={now} checking={preview.stale} />
      <div className="grid grid-cols-1 gap-14 wide:grid-cols-2">
        <div className="min-w-0">
          {answer?.against ? (
            <JsonBox
              value={answer.against.payload}
              label={`${sample ? "Sample" : "Event"} · ${on}`}
              copyLabel="Copy event payload"
              announce={announce}
            />
          ) : (
            <p className="m-0 text-12 text-text-subtle">Event · {on}</p>
          )}
        </div>
        <div className="min-w-0">
          <p className="m-0 mb-8 text-12 text-text-subtle">
            Preview · nothing is sent to {callApp}
          </p>
          <div className="min-h-test-box rounded-12 border border-border-default px-16 py-14">
            {answer === undefined ? (
              <Delayed>
                <p className="m-0 text-13 text-text-muted">
                  Running the preview…
                </p>
              </Delayed>
            ) : (
              <ol key={riseKey} className="m-0 list-none p-0">
                {stepsOf(def, answer).map((s, i) => (
                  <li
                    key={i}
                    className="flex animate-step gap-10 py-5 text-13 motion-reduce:animate-none"
                    style={{ animationDelay: `${String(i * 120)}ms` }}
                  >
                    <span
                      aria-hidden="true"
                      className={`w-14 shrink-0 ${MARK[s.mark].tone}`}
                    >
                      {MARK[s.mark].glyph}
                    </span>
                    <span className="min-w-0 text-text-secondary">
                      {s.text}
                      {s.lines?.map((l) => (
                        <span
                          key={l}
                          className="block font-mono text-12 text-status-danger"
                        >
                          {l}
                        </span>
                      ))}
                    </span>
                  </li>
                ))}
              </ol>
            )}
          </div>
          <div className="mt-14">
            {answer?.run ? (
              <JsonBox
                value={inMapOrder(answer.run.input, def)}
                label="Input"
                copyLabel="Copy input"
                announce={announce}
              />
            ) : answer !== undefined ? (
              <p className="m-0 text-12-5 text-text-subtle">
                No input: the rule couldn't run on this event.
              </p>
            ) : null}
          </div>
        </div>
      </div>
    </div>
  );
}

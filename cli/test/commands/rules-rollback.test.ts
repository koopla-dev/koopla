// koopla rules rollback in every state of spec cli-rules §8 and §12, each in
// pretty, no-color and json (ADR-0006 §9, ADR-0017 §10). The Designer
// reviews the pretty snapshots against the spec.
import { afterAll, describe, expect, it } from "vitest";
import { cleanApps } from "../support/apps.js";
import { scriptedHub } from "../support/hub.js";
import { capture, snapshot, type ModeName } from "../support/modes.js";
import {
  AFTER,
  BEFORE,
  DIGEST,
  rulesInvocation,
  stored,
  type RulesState,
} from "../support/rule-files.js";
import {
  LOCAL,
  daysAgo,
  minutesAgo,
  rulesHub,
  type RulesHubOptions,
} from "../support/rules-hub.js";

interface State extends RulesState {
  readonly argv?: readonly string[];
  readonly modes?: readonly ModeName[];
}

/** Revision 1 from main@1d0e9aa two days ago, then the board's apply. */
const BOARD: RulesHubOptions = {
  history: [
    { commit: "main@1d0e9aa", appliedAt: daysAgo(2), rules: stored(BEFORE) },
    { commit: "main@4f2a91c", appliedAt: minutesAgo(5), rules: stored(AFTER) },
  ],
  activity: {
    "notify-on-refund": { lastRanAt: minutesAgo(3) },
    "invoice-on-order": { lastRanAt: minutesAgo(2) },
  },
};

async function state(name: string, s: State): Promise<void> {
  const base = rulesInvocation({ hub: BOARD, ...s });
  const modes = s.modes ?? ["pretty", "no-color", "json"];
  const terminal = modes.filter((mode) => mode !== "json");
  if (terminal.length > 0)
    await snapshot(
      `commands/rules-rollback.${name}`,
      ["rules", "rollback", ...(s.argv ?? [])],
      { ...base, answers: s.answers ?? ["y\r"] },
      terminal,
    );
  if (modes.includes("json"))
    await snapshot(
      `commands/rules-rollback.${name}`,
      ["rules", "rollback", ...(s.argv ?? []), "--yes"],
      base,
      ["json"],
    );
}

afterAll(cleanApps);

describe("koopla rules rollback", () => {
  it("rollback: the previous set, its plan, a yes and the git note", async () => {
    await state("rollback", {});
  });

  it("restores revision n-1 on top of revision n, reading no files", async () => {
    const hub = rulesHub(BOARD);
    const scripted = scriptedHub(hub.routes);
    const { exit, host } = await capture(
      ["rules", "rollback", "--yes", "--json"],
      "json",
      { ...rulesInvocation({}), fetch: () => scripted.fetch, now: hub.now },
    );
    expect(exit).toBe(0);
    expect(scripted.requests.map((r) => [r.method, r.url, r.body])).toEqual([
      ["GET", `${LOCAL}/api/v1/hub`, undefined],
      ["GET", `${LOCAL}/api/v1/rules`, undefined],
      ["GET", `${LOCAL}/api/v1/rules/revisions/1`, undefined],
      ["GET", `${LOCAL}/api/v1/hub`, undefined],
      ["GET", `${LOCAL}/api/v1/rules`, undefined],
      ["POST", `${LOCAL}/api/v1/rules/plan`, { restore: 1 }],
      ["PUT", `${LOCAL}/api/v1/rules`, { restore: 1, basedOn: 2 }],
    ]);
    expect(host.execs).toEqual([]);
  });

  it("rollback-drops-held: removing a paused rule drops its held events", async () => {
    await state("rollback-drops-held", {
      hub: {
        ...BOARD,
        holds: { "notify-on-refund": { contract: { mailer: "3.0.0" } } },
        activity: {
          ...BOARD.activity,
          "notify-on-refund": { lastRanAt: minutesAgo(3), held: 2 },
        },
      },
    });
  });

  it("rollback-no: nothing rolled back", async () => {
    await state("rollback-no", {
      answers: ["n\r"],
      modes: ["pretty", "no-color"],
    });
  });

  it("rollback-from-first: back to no rules", async () => {
    await state("rollback-from-first", {
      hub: {
        history: [{ commit: "main@4f2a91c", rules: stored(BEFORE.slice(-3)) }],
        activity: { "invoice-on-order": { lastRanAt: minutesAgo(2) } },
      },
    });
  });

  it("rollback-by-revision: a set without a commit", async () => {
    await state("rollback-by-revision", {
      hub: {
        ...BOARD,
        history: [
          { rules: stored(BEFORE) },
          { commit: "main@4f2a91c", rules: stored(AFTER) },
        ],
      },
    });
  });

  it("rollback-refused: a restored rule breaks with today's contracts", async () => {
    const ids = BEFORE.map((r) => String(r["rule"])).sort();
    await state("rollback-refused", {
      hub: {
        ...BOARD,
        refuse: {
          problems: [
            {
              code: "source_not_found",
              at: `/rules/${String(ids.indexOf(String(DIGEST["rule"])))}/rule/map/week`,
              message: "reads week.number, which week.closed doesn't declare",
            },
          ],
        },
      },
    });
  });

  it("nothing-to-roll-back", async () => {
    await state("nothing-to-roll-back", { hub: {} });
  });

  it("rollback-rules-changed: look first, the previous set moved", async () => {
    await state("rollback-rules-changed", {
      hub: { ...BOARD, puts: ["rules_changed"] },
    });
  });

  it("help", async () => {
    await state("help", { argv: ["--help"] });
  });

  it("rollback-timeout: the rules may have been rolled back", async () => {
    await state("rollback-timeout", { hub: { ...BOARD, puts: ["timeout"] } });
  });
});

// koopla rules rollback: applies the revision before the active one again,
// as a new revision (ADR-0017 §4, spec cli-rules §8). It reads no files.
import type { RuleSet, RuleSetRequest } from "@koopla/spec/types";
import { RulesRefusedError } from "../../hub/index.js";
import { t, type JsonObject } from "../../kit/index.js";
import {
  defineCommand,
  done,
  failed,
  type Context,
  type Result,
} from "../../router/index.js";
import { ago, planTitle } from "./copy.js";
import { NothingToRollBackError, type RulesInvalidError } from "./errors.js";
import { rollbackRefused } from "./invalid.js";
import {
  applyPlan,
  asOperator,
  check,
  checkedLine,
  connect,
  countsOf,
  declined,
  readOptions,
  rulesJson,
  showApplied,
  showPlan,
  wordPlan,
} from "./session.js";
import { warnPlainHttp } from "../../operator.js";

/** The folder a rollback's tries name: it has no folder argument (§9). */
const FOLDER = "rules/";

const flags = {
  hub: {
    type: "string",
    value: "<url>",
    help: "The hub to roll back, instead of KOOPLA_HUB or localhost",
  },
} as const;

type Flags = typeof flags;

export const rollback = defineCommand({
  path: ["rules", "rollback"],
  group: "rules",
  summary: "Restore the rules from before the last apply",
  flags,
  run: async (ctx) => session(ctx),
});

async function session(ctx: Context<Flags>) {
  const { ui } = ctx;
  const again = ["rules", "rollback"];
  const apply = ["rules", "apply", FOLDER];
  const connection = await connect(ctx, ctx.flags.hub, "rules rollback", again);
  warnPlainHttp(ui, connection.hub);

  // 1. The previous set, under "Reading the previous rule set".
  const options = readOptions(connection);
  const { name, previous } = await ui.step(
    "Reading the previous rule set",
    () =>
      asOperator(connection, async () => {
        const hub = await connection.client.hubInfo(options);
        const active = await connection.client.activeRules(options);
        if (active.revision === 0)
          throw new NothingToRollBackError(hub.name, FOLDER);
        return {
          name: hub.name,
          previous: await connection.client.ruleRevision(
            active.revision - 1,
            options,
          ),
        };
      }),
  );
  const where = whereOf(previous);
  ui.line(
    "done",
    ["Found the previous set on ", t.subject(name)],
    previous.revision === 0
      ? [where]
      : [where, `applied ${ago(appliedAt(previous), ctx.now())}`],
    { spaced: true },
  );

  // 2. The plan of restoring it, against the set active now.
  const request: RuleSetRequest = { restore: previous.revision };
  let checked;
  try {
    checked = await ui.step("Checking mappings against live contracts", () =>
      check(connection, request, (hub) => `${hub} couldn't roll back`),
    );
  } catch (error) {
    if (error instanceof RulesRefusedError)
      return failed(
        base(connection.hub, name, previous),
        refused(previous, error, where, apply),
      );
    throw error;
  }
  const { active, plan } = checked;
  const next = previous.rules.map((r) => ({
    id: r.rule,
    source: r.source,
    document: r.definition as JsonObject,
  }));
  const worded = wordPlan(
    plan,
    active,
    next,
    ctx.now(),
    "not in the previous set",
  );
  const result = (applied: boolean, revision: number): Result => ({
    ...base(connection.hub, name, previous),
    based_on: plan.basedOn,
    revision,
    applied,
    counts: countsOf(plan),
    rules: rulesJson(worded, true),
  });
  checkedLine(ui, plan, previous.rules.length);

  // 3. The question, then the rollback.
  showPlan(ui, planTitle(name, `back to ${where}`), plan, worded);
  const yes = await ui.confirm({
    message: `Roll back ${name}?`,
    default: false,
  });
  if (!yes) {
    declined(ui, "Nothing rolled back", "rules-rollback");
    return done(result(false, plan.basedOn));
  }
  ui.blank();
  const applied = await applyPlan(ctx, connection, checked, request, {
    failed: `${name} couldn't roll back`,
    rollback: true,
    invalid: (error) => refused(previous, error, where, apply),
  });
  showApplied(
    ui,
    applied,
    worded,
    { to: previous.commit === "" ? undefined : previous.commit },
    name,
  );
  return done(result(true, applied.plan.revision ?? plan.basedOn));
}

/** How the previous set is named: its commit, its revision, or no rules. */
function whereOf(set: RuleSet): string {
  if (set.revision === 0) return "no rules";
  return set.commit === "" ? `revision ${String(set.revision)}` : set.commit;
}

function appliedAt(set: RuleSet): number {
  return set.appliedAt === null ? 0 : Date.parse(set.appliedAt);
}

function base(hub: string, name: string, previous: RuleSet): JsonObject {
  return {
    hub: { url: hub, name },
    restores: previous.revision,
    commit: previous.commit === "" ? null : previous.commit,
  };
}

function refused(
  previous: RuleSet,
  error: RulesRefusedError,
  where: string,
  apply: readonly string[],
): RulesInvalidError {
  return rollbackRefused(
    previous.rules.map((r) => ({ id: r.rule, source: r.source })),
    error.problems,
    where,
    apply,
  );
}

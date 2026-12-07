// plan → show → confirm → apply, shared by rules apply and rules rollback
// (ADR-0017 §5). Each command says what it sends and how its rules are
// worded; this file talks to the hub, prints the plan and applies it.
import type {
  CheckProblem,
  PlannedRule,
  RulePlan,
  RuleSet,
  RuleSetRequest,
} from "@koopla/spec/types";
import { readEnvFile } from "../../env-file.js";
import {
  HubClient,
  RulesConflictError,
  RulesRefusedError,
  TIMEOUTS,
  unreachableContext,
  type Candidate,
  type RequestOptions,
} from "../../hub/index.js";
import {
  count,
  duration,
  itemsOf,
  t,
  type JsonObject,
  type JsonValue,
  type PlanItem,
  type Row,
  type Text,
  type Ui,
} from "../../kit/index.js";
import type { Context, FlagSpecs } from "../../router/index.js";
import { diffRules, type Change } from "../../rules/index.js";
import {
  auditLine,
  changedDetail,
  docsHint,
  type Detail,
  type DocsPage,
  flowOf,
  pausedDetail,
  planTitle,
  removedDetail,
  resultDetail,
} from "./copy.js";
import { ruleAt } from "./invalid.js";
import {
  asOperator as asOperatorOf,
  operatorOf,
  type TokenSource,
} from "../../operator.js";
import { ContractsChangedError, RulesChangedError } from "./errors.js";

/** How many times an apply is sent while apps keep publishing (§5). */
export const ATTEMPTS = 3;

/** A rule as the command will send or restore it. */
export interface NextRule {
  readonly id: string;
  readonly source: string;
  readonly document: JsonObject;
}

/** The hub, as the session reaches it. */
export interface Connection {
  readonly client: HubClient;
  readonly hub: string;
  /** Where the address came from, for an address that doesn't answer. */
  readonly candidate: Candidate;
  readonly tokenSource: TokenSource;
  /** The koopla arguments to run again, for errors' tries. */
  readonly again: readonly string[];
}

/** Reads .env.local, the hub and the token, and warns about plain HTTP. */
export async function connect<F extends FlagSpecs>(
  ctx: Context<F>,
  hubFlag: string | undefined,
  name: string,
  again: readonly string[],
  /** What only the operator can do, for a missing token's why. */
  job?: string,
): Promise<Connection> {
  const envFile = await readEnvFile(ctx.cwd);
  const operator = operatorOf(hubFlag, ctx.env, envFile, name, job);
  const client = new HubClient(operator.candidate.hub, {
    fetch: ctx.fetch,
    signal: ctx.signal,
    command: { name, argv: again },
    token: operator.token,
  });
  return {
    client,
    hub: operator.candidate.hub,
    candidate: operator.candidate,
    tokenSource: operator.tokenSource,
    again,
  };
}

/** Request options for a read, with the copy for an address that's down. */
export function readOptions(connection: Connection): RequestOptions {
  return {
    timeout: TIMEOUTS.read,
    unreachable: () =>
      unreachableContext(connection.candidate, {
        name: "rules",
        argv: connection.again,
      }),
  };
}

/** Runs a request, turning a refused token into its error (§2). */
export async function asOperator<T>(
  connection: Connection,
  work: () => Promise<T>,
): Promise<T> {
  return asOperatorOf(connection, work);
}

/** The plan of a request and the active set it was made against. */
export interface Checked {
  readonly name: string;
  readonly active: RuleSet;
  readonly plan: RulePlan;
}

/**
 * GET /api/v1/hub, GET /api/v1/rules and the plan, in parallel. The plan's
 * basedOn must be the active revision, so the words and the plan describe
 * one revision; when an apply lands in between, both are read once more.
 * failed words a problem the hub answers the plan with, by the hub's name.
 */
export async function check(
  connection: Connection,
  request: RuleSetRequest,
  failed: (name: string) => string,
): Promise<Checked> {
  const { client } = connection;
  const options = readOptions(connection);
  return asOperator(connection, async () => {
    const [hub, active] = await settled(
      client.hubInfo(options),
      client.activeRules(options),
    );
    const plan = (req: RuleSetRequest) =>
      client.rules(req, false, {
        ...options,
        timeout: TIMEOUTS.rules,
        failed: failed(hub.name),
      });
    let checked = { active, plan: await plan(request) };
    if (checked.plan.basedOn !== active.revision) {
      const again = await client.activeRules(options);
      checked = { active: again, plan: await plan(request) };
    }
    return { name: hub.name, ...checked };
  });
}

/** Both results, or the first one's error before the second's. */
async function settled<A, B>(a: Promise<A>, b: Promise<B>): Promise<[A, B]> {
  const [first, second] = await Promise.allSettled([a, b]);
  if (first.status === "rejected") throw first.reason;
  if (second.status === "rejected") throw second.reason;
  return [first.value, second.value];
}

/** "8 apps checked": the distinct apps of the plan's from and to (§5). */
export function appsChecked(plan: RulePlan): number {
  const apps = new Set<string>();
  for (const rule of plan.rules)
    for (const at of [rule.from, rule.to])
      if (at !== undefined) apps.add(at.slice(0, at.lastIndexOf("@")));
  return apps.size;
}

/**
 * The check step's line (§1). Paused rules that fail don't refuse the set,
 * so they need a look instead (§2.6).
 */
export function checkedLine(ui: Ui, plan: RulePlan, sent: number): void {
  const failing = plan.rules.filter((r) => r.problems !== undefined).length;
  if (sent === 0) ui.line("done", "No mappings to check");
  else if (failing > 0)
    ui.line(
      "attention",
      `Every mapping matches, except in ${count(failing, "paused rule")}`,
      [`${count(appsChecked(plan), "app")} checked`],
    );
  else
    ui.line("done", "Every mapping matches", [
      `${count(appsChecked(plan), "app")} checked`,
    ]);
}

/**
 * One rule of the plan, with what the session knows of it. An unchanged
 * rule is worded only when it stays paused (§2.6).
 */
export interface Worded {
  readonly planned: PlannedRule;
  readonly change: PlannedRule["change"];
  readonly source: string | undefined;
  readonly changes: readonly Change[];
  /** The active source, when only that differs. */
  readonly movedFrom: string | undefined;
  readonly detail: Detail;
  /** Under the row: a paused rule's problems. */
  readonly notes: readonly Text[];
}

/**
 * Words each added, changed and removed rule of a plan, and each unchanged
 * one that stays paused: added, then changed, then removed, then paused,
 * each by id (§1, §2.6). active is the set the plan was made against, next
 * what the request holds, and gone what a removed rule says first: "no
 * longer in rules/".
 */
export function wordPlan(
  plan: RulePlan,
  active: RuleSet,
  next: readonly NextRule[],
  now: number,
  gone: string,
): Worded[] {
  const before = new Map(active.rules.map((r) => [r.rule, r]));
  const after = new Map(next.map((r) => [r.id, r]));
  const order = { added: 0, changed: 1, removed: 2, unchanged: 3 } as const;
  const out: Worded[] = [];
  for (const planned of plan.rules) {
    if (planned.change === "unchanged" && planned.paused !== true) continue;
    const old = before.get(planned.rule);
    const rule = after.get(planned.rule);
    const changes =
      planned.change === "changed" && old !== undefined && rule !== undefined
        ? diffRules(old.definition as JsonValue, rule.document)
        : [];
    const movedFrom =
      old !== undefined && rule !== undefined && old.source !== rule.source
        ? old.source
        : undefined;
    const detail =
      planned.change === "added"
        ? ([flowOf(rule?.document ?? {})] as const)
        : planned.change === "changed"
          ? changedDetail(changes, movedFrom, planned)
          : planned.change === "removed"
            ? removedDetail(planned, now, gone)
            : pausedDetail(planned);
    out.push({
      planned,
      change: planned.change,
      source: rule?.source ?? old?.source,
      changes,
      movedFrom,
      detail,
      notes: problemNotes(planned.problems ?? []),
    });
  }
  return out.sort(
    (a, b) =>
      order[a.change] - order[b.change] ||
      (a.planned.rule < b.planned.rule ? -1 : 1),
  );
}

/**
 * A paused rule's problems, each at its pointer into the rule, padded to
 * the longest plus 2 (§2.6).
 */
function problemNotes(problems: readonly CheckProblem[]): Text[] {
  const ats = problems.map((p) => ruleAt(p.at));
  const width = Math.min(Math.max(0, ...ats.map((at) => at.length)) + 2, 32);
  return problems.map((p, i): Text => [
    (ats[i] ?? "").padEnd(width),
    p.message,
  ]);
}

/** Whether a plan changes anything: rules that only stay paused don't. */
export function changesAny(worded: readonly Worded[]): boolean {
  return worded.some((w) => w.change !== "unchanged");
}

/** Prints the plan block, with "no rules left" when it removes them all. */
export function showPlan(
  ui: Ui,
  title: Text,
  plan: RulePlan,
  worded: readonly Worded[],
): void {
  const unchanged = plan.rules.filter(
    (r) => r.change === "unchanged" && r.paused !== true,
  ).length;
  const left = plan.rules.some((r) => r.change !== "removed");
  ui.blank();
  ui.plan(
    title,
    worded.map((w): PlanItem => {
      const [detail, ...more] = w.detail;
      return {
        change: w.change === "unchanged" ? "paused" : w.change,
        name: w.planned.rule,
        detail,
        more,
        notes: w.notes,
      };
    }),
    unchanged,
    left ? undefined : "no rules left",
  );
  ui.blank();
}

/**
 * The rules that stay paused when nothing changes (§2.6): the plan's !
 * rows, without a plan.
 */
export function showPaused(ui: Ui, worded: readonly Worded[]): void {
  ui.blank();
  ui.section(
    null,
    worded.map((w): Row => ({
      symbol: "attention",
      cells: [t.subject(w.planned.rule), w.detail.flatMap(itemsOf)],
      notes: w.notes,
    })),
    { indent: 2 },
  );
}

export { planTitle };

/** What applying sent and got back. */
export interface Applied {
  readonly plan: RulePlan;
  /** The PUTs, re-checks included, in milliseconds. */
  readonly took: number;
}

/**
 * PUT /api/v1/rules under "Applying" (§5). contracts_changed re-plans the
 * same request and, if the plan still has the same changes and no
 * problems, sends it again, up to 3 attempts. rules_changed always stops.
 * invalid words a re-plan's problems.
 */
export async function applyPlan<F extends FlagSpecs>(
  ctx: Context<F>,
  connection: Connection,
  checked: Checked,
  request: RuleSetRequest,
  copy: {
    readonly failed: string;
    readonly rollback: boolean;
    /** The error for a re-plan the hub refused. */
    readonly invalid: (error: RulesRefusedError) => Error;
  },
): Promise<Applied> {
  const { client } = connection;
  const started = ctx.now();
  const timeout = {
    timeout: TIMEOUTS.rules,
    failed: copy.failed,
    unreachable: (reason: string) =>
      reason === "timeout"
        ? {
            title: `${checked.name} didn't answer in time`,
            // Run the same command again: after a rollback that landed,
            // rules apply would plan git's set back, undoing it (§9).
            why: copy.rollback
              ? `The rules may have been rolled back. If they were, running it again plans a return to ${setName(checked.active)}: answer no.`
              : "The rules may have been applied.",
            tries: [
              {
                label: "see where it stands",
                command: t.koopla(...connection.again),
              },
            ],
            details: { source: "apply" },
          }
        : unreachableContext(connection.candidate, {
            name: "rules",
            argv: connection.again,
          }),
  };
  const sent: RuleSetRequest = { ...request, basedOn: checked.plan.basedOn };
  return ctx.ui.step(copy.rollback ? "Rolling back" : "Applying", (step) =>
    asOperator(connection, async () => {
      for (let attempt = 1; ; attempt++) {
        try {
          const plan = await client.rules(sent, true, timeout);
          return { plan, took: ctx.now() - started };
        } catch (error) {
          if (!(error instanceof RulesConflictError)) throw error;
          if (error.conflict === "rules_changed")
            throw changed(connection, checked, error.revision, copy.rollback);
          if (attempt >= ATTEMPTS)
            throw new ContractsChangedError(
              checked.name,
              ATTEMPTS,
              connection.again,
            );
          step.retrying(
            `An app published a new contract during the check, checking again (${String(attempt + 1)} of ${String(ATTEMPTS)})`,
          );
          let again: RulePlan;
          try {
            again = await client.rules(sent, false, timeout);
          } catch (refused) {
            if (refused instanceof RulesRefusedError)
              throw copy.invalid(refused);
            throw refused;
          }
          if (again.basedOn !== checked.plan.basedOn)
            throw changed(connection, checked, again.basedOn, copy.rollback);
          if (!sameChanges(again, checked.plan))
            throw changed(connection, checked, undefined, copy.rollback);
        }
      }
    }),
  );
}

function changed(
  connection: Connection,
  checked: Checked,
  revision: number | undefined,
  rollback: boolean,
): RulesChangedError {
  return new RulesChangedError(
    checked.name,
    revision,
    connection.again,
    rollback,
  );
}

/** A set by its commit, or its revision when it has none. */
function setName(set: RuleSet): string {
  return set.commit === "" ? `revision ${String(set.revision)}` : set.commit;
}

function sameChanges(a: RulePlan, b: RulePlan): boolean {
  const key = (p: RulePlan) =>
    p.rules.map((r) => `${r.rule}:${r.change}`).join(",");
  return key(a) === key(b);
}

/** The applied line, a result line per rule, and the audit line (§1, §8). */
export function showApplied(
  ui: Ui,
  applied: Applied,
  worded: readonly Worded[],
  rollback: { readonly to: string | undefined } | undefined,
  hub: string,
): void {
  // Removing a paused rule drops what it held: the plan said so and the
  // user agreed, so the line still reads done (§2.1).
  const dropped = applied.plan.rules
    .filter((r) => r.change === "removed")
    .reduce((sum, r) => sum + (r.held ?? 0), 0);
  ui.line(
    "done",
    [
      rollback === undefined ? "Applied in " : "Rolled back in ",
      t.subject(duration(applied.took)),
    ],
    [
      dropped === 0
        ? "no events dropped"
        : `${count(dropped, "held event")} dropped`,
    ],
    { separated: true },
  );
  ui.section(
    null,
    worded.map((w): Row => ({
      symbol: w.change === "unchanged" ? "attention" : "done",
      cells: [
        w.planned.rule,
        resultDetail(w.change, w.changes, w.movedFrom !== undefined, w.planned),
      ],
    })),
    { indent: 2 },
  );
  if (rollback !== undefined) {
    ui.blank();
    ui.aside(
      rollback.to === undefined
        ? [
            hub,
            " now runs the previous rules, and git still has the newer ones.",
          ]
        : [
            hub,
            ` now runs ${rollback.to}'s rules, and git still has the newer ones.`,
          ],
    );
    ui.aside("Revert them in git, or the next rules apply brings them back.");
  }
  ui.note(auditLine());
}

/** "Nothing applied", or "Nothing rolled back", and the docs hint (§4.2). */
export function declined(ui: Ui, what: string, page: DocsPage): void {
  ui.blank();
  ui.aside(what, { quiet: true });
  ui.note(docsHint(page));
}

/** The --json rules of a result (ADR-0017 §9). */
export function rulesJson(
  worded: readonly Worded[],
  rollback: boolean,
): JsonValue[] {
  return worded.map((w): JsonObject => {
    const { planned } = w;
    return {
      rule: planned.rule,
      change: w.change,
      ...(rollback || w.source === undefined ? {} : { source: w.source }),
      ...(planned.from === undefined ? {} : { from: planned.from }),
      ...(planned.to === undefined ? {} : { to: planned.to }),
      changes: [
        ...w.changes.map((c) => ({ ...c })),
        ...(w.movedFrom === undefined || rollback
          ? []
          : [{ at: "/source", before: w.movedFrom, after: w.source ?? null }]),
      ],
      ...(planned.lastRanAt === undefined
        ? {}
        : { last_ran_at: planned.lastRanAt }),
      ...(planned.queued === undefined ? {} : { queued: planned.queued }),
      ...(planned.held === undefined ? {} : { held: planned.held }),
      ...(planned.paused === undefined ? {} : { paused: planned.paused }),
      ...(planned.pausedBy === undefined
        ? {}
        : { paused_by: planned.pausedBy.map((p) => ({ ...p })) }),
      ...(planned.resumes === undefined ? {} : { resumes: planned.resumes }),
      ...(planned.pinned === undefined ? {} : { pinned: [...planned.pinned] }),
      ...(planned.problems === undefined
        ? {}
        : {
            problems: planned.problems.map((p) => ({
              code: p.code,
              at: p.at,
              message: p.message,
            })),
          }),
    };
  });
}

/** Counts by kind, for the result (ADR-0017 §9). */
export function countsOf(plan: RulePlan): JsonObject {
  const n = (change: PlannedRule["change"]) =>
    plan.rules.filter((r) => r.change === change).length;
  return {
    added: n("added"),
    changed: n("changed"),
    removed: n("removed"),
    unchanged: n("unchanged"),
  };
}

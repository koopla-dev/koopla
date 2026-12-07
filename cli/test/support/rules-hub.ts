// A scripted hub for the rules commands' tests (ADR-0017 §10). It keeps
// revisions and works out each plan from the documents sent, as the hub's
// core does, so a test names the sets and the activity, not the plans. Its
// bodies and the requests it receives are checked against hub-api.schema.json.
import { createHash } from "node:crypto";
import type {
  ActiveRule,
  CheckProblem,
  PlannedRule,
  RulePlan,
  RuleSet,
  RuleSetRequest,
} from "@koopla/spec/types";
import { checkHubAPI } from "@koopla/spec/validate";
import { problem, scriptedHub, type Answer, type Route } from "./hub.js";

export const LOCAL = "http://localhost:7400";

/** An operator token: kpl_op_ and 64 hex characters. */
export const OPERATOR_TOKEN = `kpl_op_${"a1".repeat(32)}`;

/** 2026-12-06T15:00:00Z, the clock every rules test starts at. */
export const NOW = Date.parse("2026-12-06T15:00:00.000Z");

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

/** A time before NOW: minutesAgo(3), daysAgo(41). */
export const minutesAgo = (n: number): string =>
  new Date(NOW - n * MINUTE).toISOString();
export const daysAgo = (n: number): string =>
  new Date(NOW - n * DAY).toISOString();

export type Doc = Readonly<Record<string, unknown>>;

/** A rule as a revision holds it. */
export interface Stored {
  readonly source: string;
  readonly rule: Doc;
}

/** A revision: its commit, when it was applied, and its rules. */
export interface Revision {
  readonly commit?: string;
  readonly appliedAt?: string;
  readonly rules: readonly Stored[];
}

export interface Activity {
  readonly lastRanAt: string | null;
  readonly queued?: number;
}

/** What one PUT answers, in order; after the list, every PUT applies. */
export type PutAnswer =
  "apply" | "rules_changed" | "contracts_changed" | "timeout" | "error";

export interface RulesHubOptions {
  readonly url?: string;
  readonly name?: string;
  /** Revisions 1 to n; the last is active. None: nothing was applied. */
  readonly history?: readonly Revision[];
  /** Each rule's last run and queued calls; a rule left out never ran. */
  readonly activity?: Readonly<Record<string, Activity>>;
  /** Problems the check finds, from the nth plan or PUT on (1 by default). */
  readonly refuse?: {
    readonly problems: readonly CheckProblem[];
    readonly from?: number;
  };
  readonly puts?: readonly PutAnswer[];
  /** How long each PUT takes on the clock, in ms: 300 by default. */
  readonly took?: number;
  /** Answer every request with this instead, such as a 401. */
  readonly answer?: Answer;
  /** Rules the hub calls changed though no field differs. */
  readonly changed?: readonly string[];
  /** Each app's manifest version: 1.0.0 when it isn't listed. */
  readonly versions?: Readonly<Record<string, string>>;
}

/** A response with a body. */
interface Reply {
  readonly status: number;
  readonly body: unknown;
}

export interface RulesHub {
  readonly routes: Record<string, Route>;
  readonly now: () => number;
}

/** A fresh hub and clock: call it once per mode. */
export function rulesHub(options: RulesHubOptions = {}): RulesHub {
  const url = options.url ?? LOCAL;
  let at = NOW;
  let checks = 0;
  const puts = [...(options.puts ?? [])];
  const history: RuleSet[] = (options.history ?? []).map((r, i) =>
    ruleSet(i + 1, r.commit ?? "", r.appliedAt ?? daysAgo(2), r.rules),
  );
  const active = (): RuleSet =>
    history.at(-1) ?? { revision: 0, appliedAt: null, commit: "", rules: [] };
  const revision = (n: number): RuleSet | undefined =>
    n === 0
      ? { revision: 0, appliedAt: null, commit: "", rules: [] }
      : history[n - 1];

  const plan = (request: RuleSetRequest): Reply => {
    checks++;
    const restored =
      request.restore === undefined ? undefined : revision(request.restore);
    if (request.restore !== undefined && restored === undefined)
      return {
        status: 404,
        body: problem(404, "revision_not_found", "No such revision.", {
          revision: request.restore,
        }),
      };
    const next: Stored[] =
      restored === undefined
        ? (request.rules ?? []).map((r) => ({
            source: r.source,
            rule: r.rule,
          }))
        : restored.rules.map((r) => ({ source: r.source, rule: r.definition }));
    const problems = [
      ...duplicates(next),
      ...(checks >= (options.refuse?.from ?? 1)
        ? (options.refuse?.problems ?? [])
        : []),
    ];
    if (problems.length > 0)
      return {
        status: 422,
        body: problem(422, "rules_invalid", "The rules are invalid.", {
          problems,
        }),
      };
    return {
      status: 200,
      body: {
        basedOn: active().revision,
        rules: planned(
          active(),
          next,
          options.activity ?? {},
          options.versions ?? {},
          options.changed ?? [],
        ),
      } satisfies RulePlan,
    };
  };

  const apply = (request: RuleSetRequest): Answer => {
    at += options.took ?? 300;
    const now = active();
    if (request.basedOn !== now.revision) return rulesChanged(now.revision);
    const answer = puts.shift() ?? "apply";
    if (answer === "rules_changed") return rulesChanged(now.revision + 1);
    if (answer === "timeout") return { fail: "timeout" };
    if (answer === "error")
      return {
        status: 500,
        body: problem(500, "internal", "The database is locked."),
      };
    if (answer === "contracts_changed")
      return {
        status: 409,
        body: problem(409, "contracts_changed", "An app published.", {}),
      };
    const planning = plan(request);
    if (planning.status !== 200) return planning;
    const body = planning.body as RulePlan;
    const changes = body.rules.some((r) => r.change !== "unchanged");
    if (!changes)
      return {
        status: 200,
        body: { ...body, revision: now.revision, appliedAt: now.appliedAt },
      };
    const restored =
      request.restore === undefined ? undefined : revision(request.restore);
    const stored = ruleSet(
      now.revision + 1,
      restored?.commit ?? request.commit ?? "",
      new Date(at).toISOString(),
      restored?.rules.map((r) => ({ source: r.source, rule: r.definition })) ??
        (request.rules ?? []).map((r) => ({ source: r.source, rule: r.rule })),
    );
    history.push(stored);
    return {
      status: 200,
      body: { ...body, revision: stored.revision, appliedAt: stored.appliedAt },
    };
  };

  const fixed = options.answer;
  const route =
    (answer: (request: { method: string; body: unknown }) => Answer): Route =>
    (request) => {
      if (fixed !== undefined) return fixed;
      return answer(request);
    };
  const routes: Record<string, Route> = {
    [`${url}/api/v1/hub`]: route(() => ({
      status: 200,
      body: {
        name: options.name ?? "hub.local",
        version: "0.1.0",
        health: { status: "ok", checks: [] },
      },
    })),
    [`${url}/api/v1/rules`]: route((request) =>
      request.method === "PUT"
        ? apply(sent(request.body))
        : { status: 200, body: active() },
    ),
    [`${url}/api/v1/rules/plan`]: route((request) => plan(sent(request.body))),
  };
  for (let n = 0; n <= history.length + 1; n++)
    routes[`${url}/api/v1/rules/revisions/${String(n)}`] = route(() => {
      const set = revision(n);
      return set === undefined
        ? {
            status: 404,
            body: problem(404, "revision_not_found", "No such revision.", {
              revision: n,
            }),
          }
        : { status: 200, body: set };
    });
  return { routes, now: () => at };
}

/** The scripted fetch of a fresh rulesHub, for an Invocation. */
export function rulesFetch(hub: RulesHub) {
  return scriptedHub(hub.routes).fetch;
}

function rulesChanged(revision: number): Reply {
  return {
    status: 409,
    body: problem(409, "rules_changed", "Another apply landed.", {
      revision,
    }),
  };
}

/** A request as the CLI sent it, checked against the schema. */
function sent(body: unknown): RuleSetRequest {
  const problems = checkHubAPI("RuleSetRequest", body);
  if (problems.length > 0)
    throw new Error(
      `the CLI sent a RuleSetRequest that breaks the schema: ${JSON.stringify(problems)}`,
    );
  return body as RuleSetRequest;
}

function ruleSet(
  revision: number,
  commit: string,
  appliedAt: string,
  rules: readonly Stored[],
): RuleSet {
  return {
    revision,
    appliedAt,
    commit,
    rules: rules
      .map((r): ActiveRule => {
        const definition = canonical(r.rule) as Record<string, unknown>;
        return {
          rule: String(r.rule["rule"]),
          on: String(r.rule["on"]),
          call: String(r.rule["call"]),
          source: r.source,
          digest: `sha256:${createHash("sha256").update(JSON.stringify(definition)).digest("hex")}`,
          definition,
        };
      })
      .sort((a, b) => (a.rule < b.rule ? -1 : 1)),
  };
}

/** A document with its keys sorted, as the hub's canonical form. */
function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (typeof value !== "object" || value === null) return value;
  return Object.fromEntries(
    Object.keys(value)
      .sort()
      .map((k) => [k, canonical((value as Record<string, unknown>)[k])]),
  );
}

function duplicates(next: readonly Stored[]): CheckProblem[] {
  const seen = new Set<unknown>();
  const problems: CheckProblem[] = [];
  next.forEach((r, i) => {
    const id = r.rule["rule"];
    if (seen.has(id))
      problems.push({
        code: "rule_duplicate",
        at: `/rules/${String(i)}/rule/rule`,
        message: `another rule in the set is "${String(id)}" too`,
      });
    seen.add(id);
  });
  return problems;
}

function planned(
  active: RuleSet,
  next: readonly Stored[],
  activity: Readonly<Record<string, Activity>>,
  versions: Readonly<Record<string, string>>,
  changed: readonly string[],
): PlannedRule[] {
  const before = new Map(active.rules.map((r) => [r.rule, r]));
  const after = new Map(next.map((r) => [String(r.rule["rule"]), r]));
  const ids = [...new Set([...before.keys(), ...after.keys()])].sort();
  const app = (name: unknown) => {
    const id = String(name).split(".")[0] ?? "";
    return `${id}@${versions[id] ?? "1.0.0"}`;
  };
  return ids.map((id): PlannedRule => {
    const old = before.get(id);
    const rule = after.get(id);
    const ran = {
      lastRanAt: activity[id]?.lastRanAt ?? null,
      queued: activity[id]?.queued ?? 0,
    };
    if (rule === undefined) return { rule: id, change: "removed", ...ran };
    const change =
      old === undefined
        ? "added"
        : JSON.stringify(old.definition) !==
              JSON.stringify(canonical(rule.rule)) ||
            old.source !== rule.source ||
            changed.includes(id)
          ? "changed"
          : "unchanged";
    const map = rule.rule["map"];
    return {
      rule: id,
      change,
      from: app(rule.rule["on"]),
      to: app(rule.rule["call"]),
      fields:
        typeof map === "object" && map !== null ? Object.keys(map).sort() : [],
      unchecked: [],
      ...(change === "added" ? {} : ran),
    };
  });
}

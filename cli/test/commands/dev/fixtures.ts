// Builders for koopla dev's model tests: hub bodies checked against
// hub-api.schema.json, a fake clock as plain numbers, and a runner that
// feeds messages and collects what came out.
import type {
  App,
  AttemptSummary,
  DeliverySummary,
  EventSummary,
  RuleSet,
} from "@koopla/spec/types";
import { checkHubAPI } from "@koopla/spec/validate";
import {
  initialState,
  update,
  type Config,
  type Effect,
  type MsgBody,
  type State,
  type Transition,
} from "../../../src/commands/dev/model/index.js";
import type { Key, KeyName } from "../../../src/kit/index.js";

/** 14:28:00.000 UTC on the day of the spec's samples. */
export const T0 = Date.UTC(2026, 11, 12, 14, 28, 0, 0);
export const HUB = "http://localhost:7400";

export const iso = (ms: number): string => new Date(ms).toISOString();

/** A ULID-shaped event id from a number. */
export const evt = (n: number): string =>
  `evt_01KC2D${String(n).padStart(20, "0")}`;

/** A call id for a rule's delivery of an event: call_ and 16 hex digits. */
export function callId(rule: string, salt = 0): string {
  let h = 2166136261 + salt;
  for (const c of rule) h = Math.imul(h ^ c.charCodeAt(0), 16777619) >>> 0;
  return `call_${h.toString(16).padStart(8, "0")}${(h ^ 0x5bd1e995).toString(16).padStart(8, "0").slice(-8)}`;
}

/** A replay id: rpl_ and a ULID. */
export const RPL = "rpl_01KC2E00000000000000000000";

function checked<T>(def: string, body: T): T {
  const problems = checkHubAPI(def, body);
  if (problems.length > 0)
    throw new Error(`${def} breaks the schema: ${JSON.stringify(problems)}`);
  return body;
}

export function attempt(
  n: number,
  startedAt: number,
  more: Partial<AttemptSummary> = {},
): AttemptSummary {
  return {
    attempt: n,
    outcome: "ok",
    startedAt: iso(startedAt),
    durationMs: 41,
    ...more,
  };
}

export function delivery(
  more: Partial<DeliverySummary> & {
    readonly rule: string;
    readonly app: string;
    readonly action: string;
  },
): DeliverySummary {
  return {
    call: callId(more.rule),
    state: "pending",
    attempts: 0,
    maxAttempts: 5,
    last: null,
    replay: null,
    ...more,
  };
}

/**
 * A delivery as the hub writes it: dueAt exactly while pending, reason
 * exactly when failed (hub-api.schema.json).
 */
function shaped(d: DeliverySummary): DeliverySummary {
  const { dueAt, reason, ...rest } = d;
  return {
    ...rest,
    ...(d.state === "pending" ? { dueAt: dueAt ?? iso(T0 + 1000) } : {}),
    ...(d.state === "failed" ? { reason: reason ?? "not_retryable" } : {}),
  };
}

/** The delivery moved on to state, without the reason a failure had. */
export function moved(
  d: DeliverySummary,
  state: Exclude<DeliverySummary["state"], "failed">,
): DeliverySummary {
  const copy = { ...d, state };
  delete copy.reason;
  return copy;
}

export function event(
  more: Partial<EventSummary> & { readonly id: string },
): EventSummary {
  const deliveries = (more.deliveries ?? []).map(shaped);
  return checked("EventSummary", {
    app: "shop",
    event: "order.paid",
    receivedAt: iso(T0),
    valid: true,
    status: deliveries.length === 0 ? "unmatched" : "pending",
    changes: deliveries.reduce((n, d) => n + d.attempts, 0),
    ...more,
    deliveries,
  });
}

export function app(
  id: string,
  more: Partial<Omit<App, "current">> & {
    readonly version?: string;
    readonly digest?: string;
  } = {},
): App {
  const { version = "1.0.0", digest = "0", ...rest } = more;
  return checked("App", {
    app: id,
    firstSeenAt: iso(T0 - 60_000),
    transport: { kind: "http", url: `http://localhost:3000/${id}` },
    presence: { status: "online", lastSeenAt: iso(T0) },
    current: {
      app: id,
      version,
      digest: `sha256:${digest.padStart(64, "0")}`,
      publishedAt: iso(T0 - 60_000),
      actions: 1,
      events: 1,
    },
    ...rest,
  });
}

export function ruleSet(
  rules: readonly {
    readonly id: string;
    readonly on: string;
    readonly call: string;
    readonly source?: string;
  }[],
  revision = 1,
): RuleSet {
  return checked("RuleSet", {
    revision,
    appliedAt: iso(T0),
    commit: "",
    rules: rules.map((r) => ({
      rule: r.id,
      on: r.on,
      call: r.call,
      source: r.source ?? `/work/shop/rules/${r.id}.yaml`,
      digest: `sha256:${"1".repeat(64)}`,
      definition: { id: r.id, on: r.on, call: r.call },
    })),
  });
}

export function config(more: Partial<Config> = {}): Config {
  return {
    hub: HUB,
    joined: false,
    paired: null,
    editor: true,
    opener: true,
    now: T0,
    ...more,
  };
}

/** A key: a name such as "down", or text such as "q". */
export function key(k: KeyName | (string & {})): Key {
  const names: readonly string[] = [
    "up",
    "down",
    "left",
    "right",
    "pageUp",
    "pageDown",
    "home",
    "end",
    "tab",
    "backTab",
    "enter",
    "escape",
    "backspace",
    "ctrlC",
  ];
  return names.includes(k) ? { name: k as KeyName } : { name: "text", text: k };
}

/** A model driven message by message, collecting what comes out. */
export class Run {
  state: State;
  now: number;
  effects: Effect[] = [];
  transitions: Transition[] = [];

  constructor(cfg: Config = config()) {
    this.state = initialState(cfg);
    this.now = cfg.now;
  }

  /** Moves the clock on. */
  at(ms: number): this {
    this.now = ms;
    return this;
  }

  later(ms: number): this {
    this.now += ms;
    return this;
  }

  send(...msgs: readonly MsgBody[]): this {
    for (const msg of msgs) {
      const step = update(this.state, { ...msg, now: this.now });
      this.state = step.state;
      this.effects.push(...step.effects);
      this.transitions.push(...step.transitions);
    }
    return this;
  }

  activity(...events: readonly EventSummary[]): this {
    return this.send({ type: "stream", event: { kind: "activity", events } });
  }

  keys(...names: readonly string[]): this {
    for (const name of names)
      this.send({
        type: "key",
        key: key(name),
        view: { page: 5, scrollMax: 20 },
      });
    return this;
  }

  /** The effects and transitions so far, then forgets them. */
  take(): { readonly effects: Effect[]; readonly transitions: Transition[] } {
    const out = { effects: this.effects, transitions: this.transitions };
    this.effects = [];
    this.transitions = [];
    return out;
  }
}

// The Rules page's fixture hub for the e2e screenshots (BORG-412 spec §16):
// Rules.dc.html's board on the 60 apps, with every status the board shows
// and the ones the spec adds. A small fake of the Rules endpoints answers
// over it, so a screenshot can show a pause, a pin, a draft or a conflict
// without a hub that has all of them. The page's live behaviour (the
// preview, drafts and their YAML) is tested on the real hub in run.ts.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type {
  ActiveRule,
  EventSummary,
  ManifestDetail,
  ManifestSummary,
  Problem,
  RuleDraft,
  RuleDraftRequest,
  RulePreview,
  RuleRevision,
  RuleState,
} from "@koopla/spec/types";
import { emptyHub, LONG_ID, sixtyApps, type FixtureHub } from "./fixtures.ts";

const MIN = 60_000;
const DAY = 24 * 60 * MIN;
const iso = (ms: number) => new Date(ms).toISOString();
const digestOf = (n: number) => `sha256:${n.toString(16).padStart(64, "0")}`;
const specFixture = (kind: string, name: string) =>
  JSON.parse(
    readFileSync(
      join(import.meta.dirname, "../../spec/fixtures", kind, "valid", name),
      "utf8",
    ),
  ) as Record<string, unknown>;

/** The payload every preview runs on: spec's order.paid event. */
const ORDER_PAID = specFixture("events", "order-paid.json")[
  "payload"
] as Record<string, unknown>;

/** What each expression gives on ORDER_PAID, for the fake preview. */
const VALUES: Record<string, unknown> = {
  "$.customer.email": "ana@example.com",
  "$lowercase($.customer.email)": "ana@example.com",
  "$.total": 129.9,
  "$.currency": "EUR",
  "$.amount": 129.9,
  "$.order.id": "ord_7x2k",
};

export interface RulesFixture {
  hub: FixtureHub;
  states: RuleState[];
  drafts: RuleDraft[];
  /** One rule's revisions, newest first. */
  revisions: Record<string, RuleRevision[]>;
  /** Every version of an app's manifest, highest first, as the hub lists. */
  versions: Record<string, ManifestDetail[]>;
  /** The recorded events, newest first; all shop.order.paid. */
  events: EventSummary[];
}

function withVersion(
  hub: FixtureHub,
  app: string,
  manifest: Record<string, unknown>,
): void {
  const version = String(manifest["version"]);
  const current = hub.manifests[app];
  if (current === undefined) throw new Error(`no app ${app}`);
  hub.manifests[app] = {
    ...current,
    version,
    actions: Object.keys(manifest["actions"] ?? {}).length,
    events: Object.keys(manifest["events"] ?? {}).length,
    manifest: { ...manifest, app },
  };
  hub.apps = hub.apps.map((a) =>
    a.app === app ? { ...a, current: { ...a.current, version } } : a,
  );
}

function define(
  hub: FixtureHub,
  id: string,
  definition: Record<string, unknown>,
): void {
  hub.rules = {
    ...hub.rules,
    rules: hub.rules.rules.map((r): ActiveRule =>
      r.rule === id ? { ...r, definition } : r,
    ),
  };
}

/** Every version of an app, highest first, each published a week apart. */
function versionsOf(
  hub: FixtureHub,
  app: string,
  versions: string[],
  now: number,
): ManifestDetail[] {
  const current = hub.manifests[app];
  if (current === undefined) throw new Error(`no app ${app}`);
  return versions.map((version, i) => ({
    ...current,
    version,
    digest: digestOf(i + 100),
    publishedAt: iso(now - (i * 7 + 1) * DAY),
    manifest: { ...current.manifest, version },
  }));
}

/**
 * Rules.dc.html on the 60 apps: invoice-on-order active with traffic,
 * notes-to-crm retrying, refund-to-invoicer failing, invoice-to-budget
 * paused by budget v3.1.0, start-onboarding paused by hand, receipt-on-paid
 * pinned to mailer v1.3.0, a 63-character id, a draft and a stale draft.
 */
export function rulesBoard(now: number): RulesFixture {
  const hub = sixtyApps(now);
  withVersion(hub, "shop", specFixture("manifests", "shop.json"));
  withVersion(hub, "invoicer", specFixture("manifests", "invoicer.json"));
  // A pin goes to an earlier version: mailer is on v1.4.0, pinned to v1.3.0.
  const mailer = hub.manifests["mailer"];
  if (mailer === undefined) throw new Error("no app mailer");
  withVersion(hub, "mailer", { ...mailer.manifest, version: "1.4.0" });
  const budget = hub.manifests["budget"];
  if (budget === undefined) throw new Error("no app budget");
  withVersion(hub, "budget", {
    ...budget.manifest,
    version: "3.1.0",
    actions: {
      add_row: {
        input: {
          type: "object",
          required: ["amount"],
          properties: { amount: { type: "number" } },
        },
        output: { type: "object" },
      },
    },
  });
  hub.apps = hub.apps.map((a) =>
    a.app === "budget"
      ? {
          ...a,
          contract: {
            version: "3.1.0",
            against: "3.0.2",
            breaking: 1,
            paused: ["invoice-to-budget"],
          },
        }
      : a,
  );

  define(hub, "invoice-on-order", {
    rule: "invoice-on-order",
    on: "shop.order.paid",
    call: "invoicer.create_invoice",
    map: {
      billTo: "$.customer.email",
      amount: "$.total",
      currency: "$.currency",
    },
    retry: { attempts: 5 },
  });
  define(hub, "invoice-to-budget", {
    rule: "invoice-to-budget",
    on: "invoicer.invoice.created",
    call: "budget.add_row",
    map: { amount: "$.amount", category: '"sales"' },
  });
  // No stock.level.low is recorded, so its preview falls back to a sample.
  define(hub, "reorder-from-supplier", {
    rule: "reorder-from-supplier",
    on: "stock.level.low",
    call: "purchasing.create_po",
    map: { reference: "$.order.id" },
  });
  // refund-to-invoicer fails, as Rules.dc.html's failing row does.
  hub.traffic = {
    ...hub.traffic,
    rules: hub.traffic.rules.map((t) =>
      t.rule === "refund-to-invoicer"
        ? {
            ...t,
            lastCall: {
              outcome: "output_invalid",
              at: iso(now - 40_000),
              durationMs: 41,
              retrying: false,
            },
          }
        : t,
    ),
  };
  // The 63-character id, quiet.
  const longRule: ActiveRule = {
    rule: LONG_ID,
    on: "shop.order.paid",
    call: "mailer.send_email",
    source: `rules/${LONG_ID}.yaml`,
    digest: digestOf(63),
    definition: {
      rule: LONG_ID,
      on: "shop.order.paid",
      call: "mailer.send_email",
      map: { to: "$.customer.email" },
    },
  };
  hub.rules = { ...hub.rules, rules: [...hub.rules.rules, longRule] };
  hub.traffic = {
    ...hub.traffic,
    rules: [
      ...hub.traffic.rules,
      {
        rule: LONG_ID,
        callsPerMinute: 2,
        lastCall: {
          outcome: "ok",
          at: iso(now - 90_000),
          durationMs: 30,
          retrying: false,
        },
      },
    ],
  };

  const token = hub.tokens[0]?.id ?? null;
  const states = hub.rules.rules.map((r): RuleState => {
    const base: RuleState = {
      rule: r.rule,
      state: "running",
      pauses: [],
      pins: [],
      held: 0,
    };
    if (r.rule === "invoice-to-budget")
      return {
        ...base,
        state: "paused",
        held: 12,
        pauses: [
          {
            cause: "contract",
            app: "budget",
            good: "3.0.2",
            broken: "3.1.0",
            findings: [
              {
                code: "field_removed",
                effect: "breaking",
                at: "/actions/add_row/input",
                path: ["category"],
                reason: "was removed",
                rules: [{ rule: "invoice-to-budget", fields: ["category"] }],
              },
            ],
            at: iso(now - 20 * MIN),
            by: null,
          },
        ],
      };
    if (r.rule === "start-onboarding")
      return {
        ...base,
        state: "paused",
        held: 3,
        pauses: [{ cause: "manual", at: iso(now - 45 * MIN), by: token }],
      };
    if (r.rule === "receipt-on-paid" && token !== null)
      return {
        ...base,
        pins: [
          {
            app: "mailer",
            version: "1.3.0",
            at: iso(now - 2 * DAY),
            by: token,
          },
        ],
      };
    return base;
  });

  const definitionOf = (id: string) => {
    const r = hub.rules.rules.find((x) => x.rule === id);
    if (r === undefined) throw new Error(`no rule ${id}`);
    return r;
  };
  const ticket = definitionOf("ticket-to-crm");
  const notify = definitionOf("notify-customer");
  const drafts: RuleDraft[] = [
    {
      rule: ticket.rule,
      source: ticket.source,
      base: ticket.digest,
      digest: digestOf(201),
      definition: {
        ...ticket.definition,
        map: { subject: "$.subject" },
      },
      savedAt: iso(now - 25 * MIN),
      stale: false,
    },
    {
      rule: notify.rule,
      source: notify.source,
      base: digestOf(1),
      digest: digestOf(202),
      definition: { ...notify.definition, retry: { attempts: 3 } },
      savedAt: iso(now - 2 * DAY),
      stale: true,
    },
  ];

  const onOrder = definitionOf("invoice-on-order");
  const revisions: Record<string, RuleRevision[]> = {
    "invoice-on-order": [
      {
        revision: 7,
        appliedAt: iso(now - 3 * 60 * MIN),
        commit: "main@4f2a91c",
        change: "changed",
        source: onOrder.source,
        digest: onOrder.digest,
      },
      {
        revision: 4,
        appliedAt: iso(now - 3 * DAY),
        commit: "main@9c01e7a",
        change: "changed",
        source: onOrder.source,
        digest: digestOf(4),
      },
      {
        revision: 1,
        appliedAt: iso(now - 14 * DAY),
        commit: "main@1b7d3e0",
        change: "added",
        source: onOrder.source,
        digest: digestOf(3),
      },
    ],
  };

  const versions = {
    budget: versionsOf(hub, "budget", ["3.1.0", "3.0.2", "3.0.1"], now),
    mailer: versionsOf(hub, "mailer", ["1.4.0", "1.3.0"], now),
  };
  const events = [2, 9, 31].map((minutes, i): EventSummary => ({
    id: `evt_${String(i + 1).padStart(26, "0")}`,
    app: "shop",
    event: "order.paid",
    receivedAt: iso(now - minutes * MIN),
    valid: true,
    status: "delivered",
    changes: 1,
    deliveries: [],
  }));
  return { hub, states, drafts, revisions, versions, events };
}

/** A hub with apps and no rules (spec §11's empty state). */
export function noRules(now: number): RulesFixture {
  return {
    hub: emptyHub(now),
    states: [],
    drafts: [],
    revisions: {},
    versions: {},
    events: [],
  };
}

export interface Answer {
  status: number;
  /** A JSON body; none for 204. */
  body?: unknown;
}

const problem = (status: number, code: string, extra = {}): Answer => ({
  status,
  body: {
    type: `https://koopla.dev/docs/errors/${code}`,
    title: code,
    status,
    detail: code,
    code,
    ...extra,
  } satisfies Problem,
});

/**
 * The fixture's answers to the Rules page's requests, as the hub gives them:
 * the app list, traffic, tokens, rules and their state, drafts, revisions,
 * the preview, pause, resume, pins, manifests and one event's recent ones.
 * Writes change the fixture. `saveAnswers` answers draft saves in order.
 */
export class FakeRules {
  readonly saveAnswers: Answer[] = [];
  /** Who pins: the first token, as the operator's session would be. */
  private get operator(): string {
    return this.fixture.hub.tokens[0]?.id ?? "tok_0000000000000000";
  }

  readonly fixture: RulesFixture;
  private readonly now: number;

  constructor(fixture: RulesFixture, now: number) {
    this.fixture = fixture;
    this.now = now;
  }

  answer(method: string, url: string, body: unknown): Answer | undefined {
    const f = this.fixture;
    const u = new URL(url);
    const path = u.pathname;
    const json = (b: unknown): Answer => ({ status: 200, body: b });
    if (path === "/api/v1/apps") return json({ apps: f.hub.apps });
    if (path === "/api/v1/traffic") return json(f.hub.traffic);
    if (path === "/api/v1/tokens") return json({ tokens: f.hub.tokens });
    if (path === "/api/v1/rules") return json(f.hub.rules);
    if (path === "/api/v1/rules/state") return json({ rules: f.states });
    if (path === "/api/v1/rules/revisions")
      return json({
        revisions: f.revisions[u.searchParams.get("rule") ?? ""] ?? [],
      });
    if (path === "/api/v1/rules/preview")
      return json(this.preview(body as Record<string, unknown>));
    if (path === "/api/v1/events") {
      const on = u.searchParams.get("on");
      return json({
        events: f.events.filter(
          (e) => on === null || `${e.app}.${e.event}` === on,
        ),
        next: null,
      });
    }
    if (path === "/api/v1/rule-drafts") return json({ drafts: f.drafts });
    const draft = /^\/api\/v1\/rule-drafts\/(.+)$/.exec(path)?.[1];
    if (draft !== undefined) return this.draft(method, draft, body);
    const action = /^\/api\/v1\/rules\/([^/]+)\/(pause|resume)$/.exec(path);
    if (action) return this.pause(action[1] ?? "", action[2] === "pause");
    const pin = /^\/api\/v1\/rules\/([^/]+)\/pins\/([^/]+)$/.exec(path);
    if (pin) {
      const [, rule = "", app = ""] = pin;
      const version = (body as { version?: string } | null)?.version ?? "";
      return this.update(decodeURIComponent(rule), (s) => ({
        ...s,
        pins:
          method === "DELETE"
            ? s.pins.filter((p) => p.app !== app)
            : [
                ...s.pins.filter((p) => p.app !== app),
                { app, version, at: iso(this.now), by: this.operator },
              ],
      }));
    }
    const list = /^\/api\/v1\/apps\/([^/]+)\/manifests$/.exec(path)?.[1];
    if (list !== undefined) {
      const app = decodeURIComponent(list);
      const all = f.versions[app] ?? [f.hub.manifests[app]].filter(Boolean);
      return json({
        manifests: all.map((m): ManifestSummary => ({
          app: m?.app ?? app,
          version: m?.version ?? "",
          digest: m?.digest ?? "",
          publishedAt: m?.publishedAt ?? iso(this.now),
          actions: m?.actions ?? 0,
          events: m?.events ?? 0,
        })),
      });
    }
    const one = /^\/api\/v1\/apps\/([^/]+)\/manifests\/([^/]+)$/.exec(path);
    if (one) {
      const app = decodeURIComponent(one[1] ?? "");
      const m =
        f.versions[app]?.find((x) => x.version === one[2]) ??
        f.hub.manifests[app];
      return m ? json(m) : problem(404, "manifest_not_found");
    }
    return undefined;
  }

  /** The hub's preview, for the expressions in VALUES. */
  preview(body: Record<string, unknown>): RulePreview {
    const rule = body["rule"] as {
      rule?: string;
      on?: string;
      call?: string;
      map?: Record<string, string>;
    };
    const version = (app: string) =>
      this.fixture.hub.manifests[app]?.version ?? "1.0.0";
    const onApp = (rule.on ?? "").split(".")[0] ?? "";
    const callApp = (rule.call ?? "").split(".")[0] ?? "";
    const event = this.fixture.events.find((e) => e.id === body["event"]);
    const map = rule.map ?? {};
    const input: Record<string, unknown> = {};
    const missing: string[] = [];
    for (const [field, expr] of Object.entries(map)) {
      if (Object.hasOwn(VALUES, expr)) input[field] = VALUES[expr];
      else if (/^".*"$/.test(expr)) input[field] = JSON.parse(expr);
      else missing.push(field);
    }
    const active = this.fixture.hub.rules.rules.find(
      (r) => r.rule === rule.rule,
    );
    return {
      against:
        event === undefined
          ? {
              sample: "one",
              version: version(onApp),
              payload: ORDER_PAID,
            }
          : {
              event: event.id,
              receivedAt: event.receivedAt,
              valid: true,
              version: version(onApp),
              payload: ORDER_PAID,
            },
      check: {
        change:
          active === undefined
            ? "added"
            : JSON.stringify(active.definition) === JSON.stringify(rule)
              ? "unchanged"
              : "changed",
        from: `${onApp}@${version(onApp)}`,
        to: `${callApp}@${version(callApp)}`,
        fields: Object.keys(map).sort(),
        unchecked: [],
        problems: [],
      },
      run: { input, missing: missing.sort(), problems: [] },
    };
  }

  private draft(method: string, id: string, body: unknown): Answer {
    const f = this.fixture;
    const rule = decodeURIComponent(id);
    if (method === "DELETE") {
      f.drafts = f.drafts.filter((d) => d.rule !== rule);
      return { status: 204 };
    }
    const next = this.saveAnswers.shift();
    if (next !== undefined) return next;
    const req = body as RuleDraftRequest;
    const saved: RuleDraft = {
      rule,
      source: req.source,
      base: req.base,
      digest: digestOf(300 + f.drafts.length),
      definition: req.rule,
      savedAt: iso(this.now),
      stale: false,
    };
    f.drafts = [...f.drafts.filter((d) => d.rule !== rule), saved];
    return { status: 200, body: saved };
  }

  private pause(id: string, pause: boolean): Answer {
    return this.update(decodeURIComponent(id), (s) =>
      pause
        ? {
            ...s,
            state: "paused",
            pauses: [
              ...s.pauses,
              { cause: "manual", at: iso(this.now), by: null },
            ],
          }
        : { ...s, state: "running", pauses: [], held: 0 },
    );
  }

  private update(rule: string, change: (s: RuleState) => RuleState): Answer {
    const f = this.fixture;
    const state = f.states.find((s) => s.rule === rule);
    if (state === undefined) return problem(404, "rule_not_found");
    const next = change(state);
    f.states = f.states.map((s) => (s.rule === rule ? next : s));
    return { status: 200, body: next };
  }
}

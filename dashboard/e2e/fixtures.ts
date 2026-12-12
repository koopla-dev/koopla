// Fixture hubs for the e2e script: the API bodies a hub with these apps would
// send, so the screenshots show the canvas's states without running apps and
// calls. run.ts serves them with page.route; test/fixtures.test.ts checks
// every body against hub-api.schema.json. All sample data is made up, after
// the canvas's (Dashboard.dc.html, OverviewScale.dc.html).
import type {
  ActiveRule,
  App,
  AppTraffic,
  CallAttempt,
  DeliverySummary,
  EventDetail,
  EventStats,
  EventStatus,
  EventSummary,
  ManifestDetail,
  RuleSet,
  RuleTraffic,
  Token,
  Traffic,
} from "@koopla/spec/types";

export interface FixtureHub {
  apps: App[];
  traffic: Traffic;
  tokens: Token[];
  /** Each app's current manifest, by app id. */
  manifests: Record<string, ManifestDetail>;
  rules: RuleSet;
}

/**
 * A rule: its id, "app.event", "app.action", its calls per minute and how
 * its last call went. "none" has no calls in the log.
 */
type RuleSpec = [
  id: string,
  on: string,
  call: string,
  callsPerMinute: number,
  last: "ok" | "failing" | "retrying" | "none",
];

const MIN = 60_000;
const iso = (ms: number) => new Date(ms).toISOString();

type Kind = App["transport"]["kind"];

interface Spec {
  id: string;
  kind?: Kind;
  group?: string;
  /** Minutes offline; online when left out. */
  offlineFor?: number;
  /** Minutes since the app first published; two weeks when left out. */
  pairedAgo?: number;
  callsPerMinute?: number;
  /** Failed calls in the last 15 minutes. */
  failing?: number;
  /** True when the app has never been called. */
  noCalls?: boolean;
  actions?: string[];
  events?: string[];
  scopes?: string[];
}

const DEFAULT_SCOPES = ["actions:serve", "contracts:publish", "events:publish"];

/** A small, stable hash, so the "random" sparklines are the same every run. */
function hash(s: string): number {
  let h = 7;
  for (const c of s) h = (h * 31 + c.charCodeAt(0)) % 100_003;
  return h;
}

/** 12 five-minute counts around callsPerMinute × 5, wobbling per app. */
function lastHour(id: string, cpm: number): number[] {
  const h = hash(id);
  return Array.from({ length: 12 }, (_, i) =>
    Math.max(0, Math.round(cpm * 5 * (0.7 + 0.6 * (((h >> i) & 7) / 7)))),
  );
}

/** The active rule set and each rule's traffic. */
function ruleBodies(
  now: number,
  specs: readonly RuleSpec[],
): { set: RuleSet; traffic: RuleTraffic[] } {
  const sorted = [...specs].sort((a, b) => (a[0] < b[0] ? -1 : 1));
  const rules = sorted.map(([id, on, call]): ActiveRule => ({
    rule: id,
    on,
    call,
    source: `rules/${id}.yaml`,
    digest: `sha256:${hash(id).toString(16).padStart(64, "0")}`,
    definition: { call, map: {}, on, rule: id },
  }));
  const traffic = sorted.map(([id, , , cpm, last]): RuleTraffic => ({
    rule: id,
    callsPerMinute: cpm,
    lastCall:
      last === "none"
        ? null
        : {
            outcome:
              last === "ok"
                ? "ok"
                : last === "failing"
                  ? "output_invalid"
                  : "unreachable",
            at: iso(now - 20_000),
            durationMs: last === "retrying" ? 10_000 : 12 + (hash(id) % 80),
            retrying: last === "retrying",
          },
  }));
  return {
    set: {
      revision: rules.length === 0 ? 0 : 7,
      appliedAt: rules.length === 0 ? null : iso(now - 3 * 60 * MIN),
      commit: rules.length === 0 ? "" : "main@4f2a91c",
      rules,
    },
    traffic,
  };
}

function build(
  now: number,
  specs: Spec[],
  ruleSpecs: readonly RuleSpec[] = [],
): FixtureHub {
  const apps: App[] = [];
  const traffic: AppTraffic[] = [];
  const tokens: Token[] = [];
  const manifests: Record<string, ManifestDetail> = {};
  for (const s of specs) {
    const kind = s.kind ?? "http";
    const version = `1.${String(hash(s.id) % 9)}.0`;
    const actions = s.actions ?? ["sync"];
    // MCP servers only answer calls: they declare no events.
    const events = kind === "mcp" ? [] : (s.events ?? []);
    const publishedAt = iso(now - (s.pairedAgo ?? 14 * 24 * 60) * MIN);
    const digest = `sha256:${hash(s.id).toString(16).padStart(64, "0")}`;
    apps.push({
      app: s.id,
      ...(s.group !== undefined && { group: s.group }),
      firstSeenAt: publishedAt,
      transport:
        kind === "websocket"
          ? { kind }
          : { kind, url: `https://${s.id}.example.test/${kind}` },
      presence:
        s.offlineFor === undefined
          ? { status: "online", lastSeenAt: iso(now - 4_000) }
          : { status: "offline", lastSeenAt: iso(now - s.offlineFor * MIN) },
      current: {
        app: s.id,
        version,
        digest,
        publishedAt,
        actions: actions.length,
        events: events.length,
      },
    });
    const cpm = s.offlineFor === undefined ? (s.callsPerMinute ?? 0) : 0;
    const failing = s.failing ?? 0;
    traffic.push({
      app: s.id,
      callsPerMinute: cpm,
      lastHour: {
        bucketSeconds: 300,
        counts: s.noCalls ? Array<number>(12).fill(0) : lastHour(s.id, cpm),
      },
      failingCalls: failing,
      lastFailure:
        failing > 0
          ? {
              action: actions[0] ?? "sync",
              outcome: "output_invalid",
              at: iso(now - 2 * MIN),
            }
          : null,
      lastCallAt: s.noCalls
        ? null
        : iso(now - (s.offlineFor ?? 0) * MIN - 3_000),
    });
    tokens.push({
      id: `tok_${tokens.length.toString(16).padStart(16, "0")}`,
      kind: "app",
      app: s.id,
      prefix: `kpl_live_${tokens.length.toString(16).padStart(4, "0")}`,
      scopes: [...(s.scopes ?? DEFAULT_SCOPES)].sort(),
      createdAt: publishedAt,
      lastUsedAt: s.noCalls ? null : iso(now - 4_000),
      serverCredential: null,
    });
    manifests[s.id] = {
      app: s.id,
      version,
      digest,
      publishedAt,
      actions: actions.length,
      events: events.length,
      manifest: {
        koopla: "0.1",
        app: s.id,
        version,
        transport: apps.at(-1)?.transport ?? { kind },
        actions: Object.fromEntries(
          actions.map((a) => [
            a,
            { input: { type: "object" }, output: { type: "object" } },
          ]),
        ),
        events: Object.fromEntries(
          events.map((e) => [e, { payload: { type: "object" } }]),
        ),
      },
    };
  }
  const total = traffic.reduce((n, t) => n + t.callsPerMinute, 0);
  const rules = ruleBodies(now, ruleSpecs);
  return {
    apps: apps.sort((a, b) => (a.app < b.app ? -1 : 1)),
    traffic: {
      at: iso(now),
      hub: {
        callsPerMinute: total,
        lastHour: {
          bucketSeconds: 60,
          counts: Array.from({ length: 60 }, (_, i) =>
            Math.round(total * (0.8 + 0.4 * (((i * 7) % 10) / 10))),
          ),
        },
      },
      apps: traffic,
      rules: rules.traffic,
    },
    tokens,
    manifests,
    rules: rules.set,
  };
}

/** Overview.png: 8 apps, crm offline 12 min, budget's calls failing. */
export function eightApps(now: number): FixtureHub {
  return build(
    now,
    [
      {
        id: "shop",
        callsPerMinute: 21,
        actions: ["get_order", "refund_order"],
        events: ["order.paid", "refund.created"],
      },
      {
        id: "invoicer",
        callsPerMinute: 14,
        actions: ["create_invoice", "void_invoice"],
        events: ["invoice.created", "invoice.paid"],
      },
      {
        id: "notes",
        kind: "websocket",
        callsPerMinute: 3,
        actions: ["create_entry", "search"],
        events: ["entry.saved"],
      },
      {
        id: "crm",
        offlineFor: 12,
        actions: ["upsert_contact"],
        events: ["contact.updated"],
      },
      {
        id: "mailer",
        kind: "mcp",
        callsPerMinute: 9,
        actions: ["send_receipt", "send_email"],
      },
      {
        id: "budget",
        kind: "websocket",
        callsPerMinute: 6,
        failing: 3,
        actions: ["add_row", "sync_row"],
      },
      {
        id: "stock",
        callsPerMinute: 4,
        actions: ["reserve_item"],
        events: ["level.low"],
      },
      {
        id: "cal",
        kind: "websocket",
        pairedAgo: 3,
        noCalls: true,
        actions: ["create_event"],
      },
    ],
    // Dashboard.dc.html's Rules panel, on these 8 apps.
    [
      [
        "invoice-on-order",
        "shop.order.paid",
        "invoicer.create_invoice",
        12,
        "ok",
      ],
      [
        "receipt-on-paid",
        "invoicer.invoice.paid",
        "mailer.send_receipt",
        9,
        "ok",
      ],
      [
        "notes-to-crm",
        "notes.entry.saved",
        "crm.upsert_contact",
        0.4,
        "retrying",
      ],
      ["low-stock-reminder", "stock.level.low", "cal.create_event", 0, "none"],
      [
        "invoice-to-budget",
        "invoicer.invoice.created",
        "budget.add_row",
        6,
        "failing",
      ],
      [
        "void-on-refund",
        "shop.refund.created",
        "invoicer.void_invoice",
        1,
        "ok",
      ],
      ["reserve-on-order", "shop.order.paid", "stock.reserve_item", 4, "ok"],
    ],
  );
}

/**
 * The 8 apps with budget's new version breaking a rule (ADR-0022 §10): v3.1.0
 * has 4 breaking changes against v3.0.2, and the hub paused invoice-to-budget.
 */
export function brokenContract(now: number): FixtureHub {
  const hub = eightApps(now);
  const version = "3.1.0";
  const budget = hub.manifests["budget"];
  return {
    ...hub,
    apps: hub.apps.map((a) =>
      a.app === "budget"
        ? {
            ...a,
            current: { ...a.current, version },
            contract: {
              version,
              against: "3.0.2",
              breaking: 4,
              paused: ["invoice-to-budget"],
            },
          }
        : a,
    ),
    manifests: {
      ...hub.manifests,
      ...(budget && { budget: { ...budget, version } }),
    },
  };
}

const slug = (name: string) => name.toLowerCase().replaceAll(" ", "-");
const KINDS: Kind[] = ["http", "websocket", "mcp", "http", "http"];

/** Groups of app names; the first problem in each group is set by index. */
function grouped(
  now: number,
  groups: [string, string[]][],
  problems: Record<string, Partial<Spec>>,
  rules: readonly RuleSpec[] = [],
): FixtureHub {
  const specs = groups.flatMap(([group, names]) =>
    names.map((name, i): Spec => {
      const id = slug(name);
      return {
        id,
        group,
        kind: KINDS[hash(id) % KINDS.length] ?? "http",
        callsPerMinute: (hash(id) % 23) + i,
        ...problems[id],
      };
    }),
  );
  return build(now, specs, rules);
}

/**
 * AppsRules.dc.html's 9 lanes, two more that call invoicer (the app
 * DashboardScale.dc.html focuses), then a quiet rule from each other app to
 * the warehouse: 70 rules.
 */
function sixtyRules(ids: readonly string[]): RuleSpec[] {
  const lanes: RuleSpec[] = [
    [
      "invoice-on-order",
      "shop.order.paid",
      "invoicer.create_invoice",
      148,
      "ok",
    ],
    [
      "receipt-on-paid",
      "invoicer.invoice.paid",
      "mailer.send_receipt",
      131,
      "ok",
    ],
    [
      "reorder-from-supplier",
      "stock.level.low",
      "purchasing.create_po",
      96,
      "ok",
    ],
    ["ticket-to-crm", "helpdesk.ticket.opened", "crm.log_activity", 88, "ok"],
    [
      "notify-customer",
      "shipping.label.created",
      "mailer.send_email",
      74,
      "ok",
    ],
    [
      "invoice-to-budget",
      "invoicer.invoice.created",
      "budget.add_row",
      41,
      "failing",
    ],
    ["update-stock", "scanner.item.scanned", "stock.adjust_level", 37, "ok"],
    [
      "start-onboarding",
      "hiring.offer.accepted",
      "onboarding.create_plan",
      9,
      "ok",
    ],
    [
      "notes-to-crm",
      "notes.entry.saved",
      "old-crm.upsert_contact",
      6,
      "retrying",
    ],
    [
      "refund-to-invoicer",
      "refunds.refund.issued",
      "invoicer.void_invoice",
      4,
      "ok",
    ],
    ["payout-on-invoice", "invoicer.invoice.paid", "payouts.schedule", 3, "ok"],
  ];
  const quiet = ids
    .filter((id) => id !== "warehouse-sync")
    .map((id): RuleSpec => [
      `${id}-to-warehouse`,
      `${id}.record.changed`,
      "warehouse-sync.upsert",
      (hash(id) % 5) / 2,
      hash(id) % 7 === 0 ? "none" : "ok",
    ]);
  return [...lanes, ...quiet];
}

/** overview-56-apps.png, grown to 60: six groups, a few problems. */
export function sixtyApps(now: number): FixtureHub {
  const groups: [string, string[]][] = [
    [
      "Finance",
      [
        "Invoicer",
        "Budget",
        "Payroll",
        "Expenses",
        "Tax Export",
        "Ledger",
        "Payouts",
        "Subscriptions",
        "Refunds",
        "FX Rates",
        "Receipts",
        "Billing Portal",
      ],
    ],
    [
      "Sales",
      [
        "Shop",
        "CRM",
        "Old CRM",
        "Quotes",
        "Leads",
        "Pricing",
        "Partner Portal",
        "Contracts",
        "Demo Booker",
        "Referrals",
      ],
    ],
    [
      "Ops",
      [
        "Stock",
        "Shipping",
        "Returns",
        "Scanner",
        "Suppliers",
        "Purchasing",
        "Fleet",
        "Calendar",
        "Field Notes",
        "Rota",
        "Assets",
        "Maintenance",
      ],
    ],
    [
      "Support",
      [
        "Helpdesk",
        "Mailer",
        "Chat Widget",
        "Status Page",
        "Feedback",
        "Knowledge Base",
        "Surveys",
      ],
    ],
    [
      "Data",
      [
        "Analytics",
        "Warehouse Sync",
        "Reports",
        "Forecasts",
        "Exports",
        "Metrics",
        "Audit",
        "Backups",
        "Dashboards",
      ],
    ],
    [
      "Internal",
      [
        "Onboarding",
        "Access Requests",
        "Wiki",
        "Hiring",
        "Desk Booking",
        "Lunch Orders",
        "Holidays",
        "Inventory Sheet",
        "Notes",
        "Polls",
      ],
    ],
  ];
  return grouped(
    now,
    groups,
    {
      budget: { failing: 4 },
      payouts: { failing: 1 },
      "old-crm": { offlineFor: 95 },
      scanner: { offlineFor: 7 },
      "chat-widget": { pairedAgo: 40, noCalls: true },
      "inventory-sheet": { noCalls: true, callsPerMinute: 0 },
    },
    sixtyRules(groups.flatMap(([, names]) => names.map(slug))),
  );
}

/** A 63-character app id (spec §5's long data). */
export const LONG_ID =
  "quarterly-planning-offsite-field-notes-sync-for-the-alps-team-x";

/** Long data (spec §5): 9 groups ("Other"), a 63-char id, 8 scopes. */
export function longData(now: number): FixtureHub {
  return grouped(
    now,
    [
      ["Finance", ["Invoicer", "Budget"]],
      ["Sales", ["Shop", "Quotes"]],
      ["Ops", ["Stock", "Shipping"]],
      ["Support", ["Helpdesk"]],
      ["Data", ["Analytics"]],
      ["Internal", ["Wiki"]],
      ["Logistics and warehouse partners, EU+UK", ["Courier"]],
      ["Marketing", ["Newsletter"]],
      ["Research", [LONG_ID]],
    ],
    {
      budget: { failing: 2 },
      [LONG_ID]: {
        callsPerMinute: 12,
        scopes: [
          ...DEFAULT_SCOPES,
          "actions:call:invoicer",
          "actions:call:budget",
          "actions:call:shop",
          "actions:call:stock",
          "actions:call:helpdesk",
        ],
        actions: [
          "create_entry",
          "update_entry",
          "delete_entry",
          "search",
          "export_csv",
          "import_csv",
          "share_entry",
          "archive_entry",
        ],
        events: ["entry.saved", "entry.deleted"],
      },
    },
    [
      [
        "sync-field-notes-for-the-alps-team-into-the-quarterly-planning-board",
        `${LONG_ID}.entry.saved`,
        "wiki.create_page",
        2,
        "ok",
      ],
      [
        "invoice-on-order",
        "shop.order.paid",
        `${LONG_ID}.create_entry`,
        5,
        "ok",
      ],
      [
        "budget-to-notes",
        "budget.row.added",
        `${LONG_ID}.update_entry`,
        1,
        "failing",
      ],
    ],
  );
}

/** The 63-char id beside two short ones, for the chip graph's truncation. */
export function longChips(now: number): FixtureHub {
  return build(now, [
    { id: "shop", callsPerMinute: 8 },
    { id: LONG_ID, kind: "websocket", callsPerMinute: 2 },
    { id: "invoicer", callsPerMinute: 5 },
  ]);
}

/** A hub with no apps. */
export function emptyHub(now: number): FixtureHub {
  return build(now, []);
}

// Events (BORG-405 spec §11): the bodies of GET /api/v1/events, its detail
// and /event-stats for the Events page and the Overview panels, after the
// canvas's sample events (Events.dc.html pool()).

export type FixtureRange = "15m" | "1h" | "24h" | "7d";

export interface EventsFixture {
  /** Newest first. */
  events: EventSummary[];
  /** Each event's detail, by id. */
  details: Record<string, EventDetail>;
  stats: Record<FixtureRange, EventStats>;
}

const CROCKFORD = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";

/** A ULID for a time: 10 characters of milliseconds, 16 from n. */
function ulid(ms: number, n: number): string {
  let time = "";
  for (let v = ms, i = 0; i < 10; i++, v = Math.floor(v / 32))
    time = (CROCKFORD[v % 32] ?? "0") + time;
  let rest = "";
  for (let v = hash(String(n)) * 7_919 + n, i = 0; i < 16; i++) {
    rest += CROCKFORD[v % 32] ?? "0";
    v = Math.floor(v / 3) + n + i;
  }
  return time + rest;
}

const eventIdAt = (ms: number, n: number) => `evt_${ulid(ms, n)}`;
const callIdOf = (n: number) =>
  `call_${(hash(`call${String(n)}`) * 104_729 + n).toString(16).padStart(32, "0").slice(-32)}`;

type Outcome = "ok" | "fail" | "retry" | "queued" | "paused";

interface PoolEvent {
  app: string;
  event: string;
  payload: Record<string, unknown>;
  /** rule, app.action, how it went */
  calls: [string, string, Outcome][];
}

/** The canvas's events, with ids and names in the spec's form. */
const POOL: PoolEvent[] = [
  {
    app: "shop",
    event: "order.paid",
    payload: {
      orderId: "ord_8812",
      customer: { email: "ana@example.com" },
      total: 129.9,
      currency: "EUR",
      items: [
        { sku: "MUG-BLK-12", qty: 2 },
        { sku: "CUP-WHT-08", qty: 1 },
        { sku: "TEA-GRN-50", qty: 1 },
      ],
    },
    calls: [
      ["invoice-on-order", "invoicer.create_invoice", "ok"],
      ["track-orders", "analytics.track", "ok"],
    ],
  },
  {
    app: "invoicer",
    event: "invoice.created",
    payload: {
      id: "INV-2041",
      amount: 129.9,
      currency: "EUR",
      issuedAt: "2026-12-06",
    },
    calls: [["invoice-to-budget", "budget.add_row", "fail"]],
  },
  {
    app: "invoicer",
    event: "invoice.paid",
    payload: { id: "INV-2038", billTo: "jo@acme.io", amount: 48 },
    calls: [["receipt-on-paid", "mailer.send_receipt", "ok"]],
  },
  {
    app: "notes",
    event: "entry.saved",
    payload: {
      contact: { email: "li@farm.de" },
      text: "Wants a demo in Jan",
    },
    calls: [["notes-to-crm", "old-crm.upsert_contact", "retry"]],
  },
  {
    app: "stock",
    event: "level.low",
    payload: { sku: "MUG-BLK-12", level: 6, reorderQty: 48 },
    calls: [["reorder-from-supplier", "purchasing.create_po", "ok"]],
  },
  {
    app: "helpdesk",
    event: "ticket.opened",
    payload: {
      ticketId: "T-5521",
      requester: { email: "jo@acme.io" },
      subject: "Login loop on iOS",
    },
    calls: [["ticket-to-crm", "crm.log_activity", "ok"]],
  },
  {
    app: "shipping",
    event: "label.created",
    payload: {
      shipmentId: "shp_2210",
      recipient: { email: "ana@example.com" },
      carrier: "DHL",
    },
    calls: [["notify-customer", "mailer.send_email", "ok"]],
  },
  {
    app: "scanner",
    event: "item.scanned",
    payload: { sku: "CUP-WHT-08", delta: -1 },
    calls: [["update-stock", "stock.adjust_level", "ok"]],
  },
];

/** Pool event i, wrapping. */
function pooled(i: number): PoolEvent {
  const p = POOL[i % POOL.length];
  if (p === undefined) throw new Error("empty pool");
  return p;
}

/** The canvas's order of the pool. */
const ORDER = [0, 1, 2, 4, 3, 5, 0, 6, 7, 2, 0, 5];

/** Milliseconds each call took, from its rule's name. */
const took = (rule: string) => 9 + (hash(rule) % 83);

/** An event of the pool, received at ms, as a list row and its detail. */
function eventOf(
  p: PoolEvent,
  at: number,
  n: number,
  now: number,
): { row: EventSummary; detail: EventDetail } {
  const deliveries = p.calls.map(([rule, call, how], i) => {
    const [app = "", action = ""] = call.split(".");
    const id = callIdOf(n * 8 + i);
    const ms = took(rule);
    const startedAt = iso(at + 40);
    const base = { rule, call: id, app, action, maxAttempts: 5, replay: null };
    const ok: CallAttempt = {
      attempt: 1,
      startedAt,
      durationMs: ms,
      outcome: "ok",
      httpStatus: rule === "track-orders" ? 202 : 200,
      version: "3.1.0",
      response: {
        jsonrpc: "2.0",
        id,
        result: { ok: true, ref: `r_${String(n)}` },
      },
    };
    switch (how) {
      case "ok":
        return {
          summary: {
            ...base,
            state: "delivered",
            attempts: 1,
            last: { attempt: 1, outcome: "ok", startedAt, durationMs: ms },
          } satisfies DeliverySummary,
          calls: [ok],
        };
      case "fail":
        return {
          summary: {
            ...base,
            state: "failed",
            attempts: 1,
            reason: "not_retryable",
            last: {
              attempt: 1,
              outcome: "output_invalid",
              startedAt,
              durationMs: 38,
            },
          } satisfies DeliverySummary,
          calls: [
            {
              ...ok,
              durationMs: 38,
              outcome: "output_invalid",
              response: {
                jsonrpc: "2.0",
                id,
                result: { row: "41", total: "129.90" },
              },
              problems: [
                {
                  code: "type",
                  at: "/result/row",
                  message: "row must be an integer",
                },
              ],
            } satisfies CallAttempt,
          ],
        };
      case "retry":
        return {
          summary: {
            ...base,
            state: "pending",
            attempts: 1,
            dueAt: iso(now + 42_000),
            last: {
              attempt: 1,
              outcome: "unreachable",
              startedAt,
              durationMs: 0,
            },
          } satisfies DeliverySummary,
          calls: [
            {
              attempt: 1,
              startedAt,
              durationMs: 0,
              outcome: "unreachable",
              detail: "dial tcp 10.0.4.7:443: connect: connection refused",
            } satisfies CallAttempt,
          ],
        };
      case "queued":
        return {
          summary: {
            ...base,
            state: "pending",
            attempts: 0,
            dueAt: iso(now + 5_000),
            last: null,
          } satisfies DeliverySummary,
          calls: [],
        };
      case "paused":
        return {
          summary: {
            ...base,
            state: "paused",
            attempts: 0,
            last: null,
          } satisfies DeliverySummary,
          calls: [],
        };
    }
  });
  const states = deliveries.map((d) => d.summary);
  const status: EventStatus = states.some((d) => d.state === "failed")
    ? "failed"
    : states.some((d) => d.state === "pending" && d.attempts > 0)
      ? "retrying"
      : states.some((d) => d.state === "pending")
        ? "pending"
        : states.some((d) => d.state === "paused")
          ? "paused"
          : states.length === 0
            ? "unmatched"
            : "delivered";
  const row: EventSummary = {
    id: eventIdAt(at, n),
    app: p.app,
    event: p.event,
    receivedAt: iso(at),
    valid: true,
    status,
    changes: states.reduce((sum, d) => sum + d.attempts + 1, 0),
    deliveries: states,
  };
  const detail: EventDetail = {
    ...row,
    version: `1.${String(hash(p.app) % 9)}.0`,
    payload: p.payload,
    ruleSet: 3,
    // A paused rule's map hasn't run yet: no input (ADR-0022).
    deliveries: deliveries.map((d) => ({
      ...d.summary,
      ...(d.summary.state !== "paused" && { input: p.payload }),
      calls: d.calls,
    })),
  };
  return { row, detail };
}

/** An event that broke its contract: not routed. */
function invalidOf(
  at: number,
  n: number,
): { row: EventSummary; detail: EventDetail } {
  const row: EventSummary = {
    id: eventIdAt(at, n),
    app: "shop",
    event: "order.refunded",
    receivedAt: iso(at),
    valid: false,
    status: "failed",
    changes: 0,
    deliveries: [],
  };
  return {
    row,
    detail: {
      ...row,
      version: "2.4.0",
      payload: { orderId: "ord_8790", amount: "12,50" },
      ruleSet: null,
      problems: [
        { code: "type", at: "/amount", message: "amount must be a number" },
        { code: "required", at: "/currency", message: "currency is required" },
      ],
      deliveries: [],
    },
  };
}

/** An event no rule matched. */
function unmatchedOf(
  at: number,
  n: number,
): { row: EventSummary; detail: EventDetail } {
  const row: EventSummary = {
    id: eventIdAt(at, n),
    app: "calendar",
    event: "event.moved",
    receivedAt: iso(at),
    valid: true,
    status: "unmatched",
    changes: 0,
    deliveries: [],
  };
  return {
    row,
    detail: {
      ...row,
      version: "1.0.0",
      payload: { eventId: "cal_771", from: "10:00", to: "11:30" },
      ruleSet: 3,
      deliveries: [],
    },
  };
}

const BUCKETS: Record<FixtureRange, [number, number]> = {
  "15m": [60, 15],
  "1h": [60, 60],
  "24h": [60, 1_440],
  "7d": [56, 10_800],
};

/** Stats for each range: about perHour events an hour, a few failed. */
function statsOf(
  now: number,
  perHour: number,
): Record<FixtureRange, EventStats> {
  const one = (range: FixtureRange): EventStats => {
    const [n, seconds] = BUCKETS[range];
    const mean = (perHour * seconds) / 3_600;
    const buckets = Array.from({ length: n }, (_, i) => {
      const events =
        perHour === 0
          ? 0
          : Math.max(
              0,
              Math.round(
                mean * (0.6 + (hash(`${range}${String(i)}`) % 80) / 100),
              ),
            );
      const failed = events > 0 && i % 15 === 7 ? 1 : 0;
      // The newest bucket still has a call waiting.
      const other = i === n - 1 && events > 1 ? 1 : 0;
      return { events, delivered: events - failed - other, failed };
    });
    const events = buckets.reduce((s, b) => s + b.events, 0);
    const failed = buckets.reduce((s, b) => s + b.failed, 0);
    return {
      at: iso(now),
      range,
      bucketSeconds: seconds,
      buckets,
      events,
      failed,
      deliveredFirstTry:
        events === 0
          ? null
          : Math.floor((1 - (failed + 1.4) / events) * 1000) / 1000,
    };
  };
  return {
    "15m": one("15m"),
    "1h": one("1h"),
    "24h": one("24h"),
    "7d": one("7d"),
  };
}

function collect(
  now: number,
  made: { row: EventSummary; detail: EventDetail }[],
  perHour: number,
): EventsFixture {
  const events = made.map((m) => m.row).sort((a, b) => (a.id < b.id ? 1 : -1));
  return {
    events,
    details: Object.fromEntries(made.map((m) => [m.row.id, m.detail])),
    stats: statsOf(now, perHour),
  };
}

/** The ids of the board's special events, for the screenshots. */
export interface BoardIds {
  failed: string;
  twoRules: string;
  retrying: string;
  invalid: string;
  unmatched: string;
  paused: string;
}

/**
 * The board (Events.dc.html): 60 events over the last hour in the canvas's
 * order, its failed invoice second from the top, and one each of an invalid
 * event, an unmatched one, a call queued for an offline app and one held for
 * a paused rule (ADR-0022).
 */
export function boardEvents(now: number): EventsFixture & { ids: BoardIds } {
  const made = Array.from({ length: 60 }, (_, i) =>
    eventOf(
      pooled(ORDER[i % ORDER.length] ?? 0),
      now - 900 - i * 5_300,
      i,
      now,
    ),
  );
  const invalid = invalidOf(now - 4 * 5_300 - 2_000, 100);
  const unmatched = unmatchedOf(now - 7 * 5_300 - 2_000, 101);
  const queued = eventOf(
    {
      app: "helpdesk",
      event: "ticket.closed",
      payload: { ticketId: "T-5519", resolution: "fixed" },
      calls: [["ticket-to-crm", "old-crm.log_activity", "queued"]],
    },
    now - 9 * 5_300 - 2_000,
    102,
    now,
  );
  const paused = eventOf(
    {
      app: "invoicer",
      event: "invoice.created",
      payload: {
        id: "INV-2042",
        amount: 64.5,
        currency: "EUR",
        issuedAt: "2026-12-06",
      },
      calls: [["invoice-to-budget", "budget.add_row", "paused"]],
    },
    now - 2 * 5_300 - 2_000,
    103,
    now,
  );
  const all = [...made, invalid, unmatched, queued, paused];
  const id = (i: number) => made[i]?.row.id ?? "";
  return {
    ...collect(now, all, 512),
    ids: {
      failed: id(1),
      twoRules: id(0),
      retrying: id(4),
      invalid: invalid.row.id,
      unmatched: unmatched.row.id,
      paused: paused.row.id,
    },
  };
}

/** The ids of the long data's events. */
export interface LongIds {
  longApp: string;
  bigPayload: string;
}

/** Long data: events from the 63-character app, and a 1 MB payload. */
export function longEvents(now: number): EventsFixture & { ids: LongIds } {
  const long = eventOf(
    {
      app: LONG_ID,
      event: "entry.saved",
      payload: { entryId: "e_1", text: "Visit the hut at 2,100 m" },
      calls: [[`${LONG_ID.slice(0, 40)}-to-crm`, `crm.log_activity`, "ok"]],
    },
    now - 2_000,
    200,
    now,
  );
  const rows = Array.from({ length: 7_000 }, (_, i) => ({
    sku: `SKU-${String(i).padStart(5, "0")}`,
    name: `Item ${String(i)} of the spring catalogue, in three colours`,
    price: Math.round((hash(String(i)) % 9_000) + 100) / 100,
    tags: ["spring", "catalogue", "import"],
    stock: hash(`s${String(i)}`) % 400,
  }));
  const big = eventOf(
    {
      app: "stock",
      event: "catalogue.imported",
      payload: { importId: "imp_42", rows },
      calls: [["catalogue-to-shop", "shop.import_products", "ok"]],
    },
    now - 6_000,
    201,
    now,
  );
  const rest = Array.from({ length: 10 }, (_, i) =>
    eventOf(pooled(i), now - 10_000 - i * 5_300, 210 + i, now),
  );
  return {
    ...collect(now, [long, big, ...rest], 512),
    ids: { longApp: long.row.id, bigPayload: big.row.id },
  };
}

/** A hub that has received no events. */
export function noEvents(now: number): EventsFixture {
  return collect(now, [], 0);
}

/**
 * Event number seq of a stream at 50 events a second: the canvas's events in
 * its order, received at ms, delivered or failed as the pool says.
 */
export function streamedEvent(ms: number, seq: number): EventSummary {
  return eventOf(pooled(ORDER[seq % ORDER.length] ?? 0), ms, 1_000 + seq, ms)
    .row;
}

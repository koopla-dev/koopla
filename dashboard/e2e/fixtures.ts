// Fixture hubs for the e2e script: the API bodies a hub with these apps would
// send, so the screenshots show the canvas's states without running apps and
// calls. run.ts serves them with page.route; test/fixtures.test.ts checks
// every body against hub-api.schema.json. All sample data is made up, after
// the canvas's (Dashboard.dc.html, OverviewScale.dc.html).
import type {
  ActiveRule,
  App,
  AppTraffic,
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
      app: s.id,
      prefix: `kpl_live_${tokens.length.toString(16).padStart(4, "0")}`,
      scopes: [...(s.scopes ?? DEFAULT_SCOPES)].sort(),
      createdAt: publishedAt,
      lastUsedAt: s.noCalls ? null : iso(now - 4_000),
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

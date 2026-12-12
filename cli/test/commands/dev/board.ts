// The artboard's world (design/artboards/cli/dev.png): eight apps, Budget's
// v3.1.0 breaking two rules, 14 rules, and the board's 18 newest rows over
// a minute of older traffic. Hub bodies are checked against
// hub-api.schema.json. Times are UTC, and the screen's clock reads UTC.
import type {
  App,
  AppCheck,
  CompatFinding,
  DeliveryDetail,
  DeliverySummary,
  EventDetail,
  EventSummary,
  ManifestDetail,
  RulePreview,
  RuleState,
} from "@koopla/spec/types";
import { checkHubAPI } from "@koopla/spec/validate";
import type { ClockTime } from "../../../src/kit/index.js";
import type { RuleFileInfo } from "../../../src/commands/dev/model/index.js";
import type { Look } from "../../../src/commands/dev/screen/index.js";
import {
  Run,
  T0,
  app,
  attempt,
  config,
  delivery,
  event,
  evt,
  iso,
  ruleSet,
} from "./fixtures.js";

/** The board's clock: 14:28:04. */
export const NOW = T0 + 4000;

/** The screen's clock reads UTC, so snapshots don't depend on the machine. */
export function utc(ms: number): ClockTime {
  const d = new Date(ms);
  return {
    hours: d.getUTCHours(),
    minutes: d.getUTCMinutes(),
    seconds: d.getUTCSeconds(),
    milliseconds: d.getUTCMilliseconds(),
  };
}

export const LOOK: Look = {
  color: true,
  glyphs: true,
  runner: "npx koopla",
  clock: utc,
};

export function checked<T>(def: string, body: T): T {
  const problems = checkHubAPI(def, body);
  if (problems.length > 0)
    throw new Error(`${def} breaks the schema: ${JSON.stringify(problems)}`);
  return body;
}

// ------------------------------------------------------------------ apps

/** The board's apps in the order they joined, Shop paired first. */
const APPS: readonly {
  readonly id: string;
  readonly kind: App["transport"]["kind"];
  readonly version: string;
  readonly offline?: true;
  readonly actions: readonly string[];
  readonly events: readonly string[];
}[] = [
  {
    id: "shop",
    kind: "http",
    version: "2.4.1",
    actions: ["get_order", "refund_order", "set_stock_flag"],
    events: ["order.paid", "refund.created"],
  },
  {
    id: "invoicer",
    kind: "http",
    version: "1.2.0",
    actions: ["create_invoice", "void_invoice"],
    events: ["invoice.created", "invoice.paid"],
  },
  {
    id: "notes",
    kind: "websocket",
    version: "0.9.3",
    actions: ["create_entry", "search"],
    events: ["entry.saved"],
  },
  {
    id: "crm",
    kind: "http",
    version: "0.3.0",
    offline: true,
    actions: ["upsert_contact"],
    events: ["contact.updated"],
  },
  {
    id: "mailer",
    kind: "mcp",
    version: "1.0.0",
    actions: ["send_receipt", "send_email"],
    events: ["reply.received"],
  },
  {
    id: "budget",
    kind: "websocket",
    version: "3.1.0",
    actions: ["add_row", "sync_row"],
    events: [],
  },
  {
    id: "stock",
    kind: "http",
    version: "1.7.2",
    actions: ["reserve_item"],
    events: ["level.low"],
  },
  {
    id: "calendar",
    kind: "http",
    version: "0.2.0",
    actions: ["create_event"],
    events: [],
  },
];

/** Budget's v3.1.0 pauses these (ADR-0022). */
export const BROKEN = ["budget-sync", "invoice-to-budget"];

export function boardApps(): App[] {
  return APPS.map((a, i) =>
    app(a.id, {
      version: a.version,
      digest: String(i + 1),
      firstSeenAt: iso(T0 - 3_600_000 + i * 1000),
      transport:
        a.kind === "http"
          ? { kind: "http", url: `http://localhost:${String(3001 + i)}` }
          : { kind: a.kind },
      presence: {
        status: a.offline === true ? "offline" : "online",
        lastSeenAt: iso(a.offline === true ? T0 - 12 * 60_000 : NOW),
      },
      ...(a.id === "budget"
        ? {
            contract: {
              version: "3.1.0",
              against: "3.0.2",
              breaking: 4,
              paused: BROKEN,
            },
          }
        : {}),
    }),
  );
}

export function manifestOf(id: string): ManifestDetail {
  const a = APPS.find((x) => x.id === id);
  if (a === undefined) throw new Error(`no app ${id}`);
  return checked("ManifestDetail", {
    app: id,
    version: a.version,
    digest: `sha256:${"2".repeat(64)}`,
    publishedAt: iso(T0 - 600_000),
    actions: a.actions.length,
    events: a.events.length,
    manifest: {
      koopla: "0.1",
      app: id,
      version: a.version,
      actions: Object.fromEntries(a.actions.map((n) => [n, {}])),
      events: Object.fromEntries(a.events.map((n) => [n, {}])),
    },
  });
}

function finding(
  part: string,
  path: string,
  code: CompatFinding["code"],
  reason: string,
): CompatFinding {
  return {
    code,
    effect: "breaking",
    at: `/actions/add_row/${part}`,
    path: [path],
    reason,
    rules: [{ rule: "invoice-to-budget", fields: [path] }],
  };
}

/** Budget's check: four breaking findings, two of them on the board. */
export const BUDGET_CHECK: AppCheck = checked("AppCheck", {
  app: "budget",
  version: "3.1.0",
  against: "3.0.2",
  report: {
    breaking: true,
    affected: BROKEN,
    findings: [
      finding("output", "amount", "type_changed", "number → string"),
      finding("output", "currency", "field_removed", "removed"),
      finding("input", "category", "required_added", "now required"),
      finding("input", "note", "type_changed", "string → array"),
    ],
  },
});

// ----------------------------------------------------------------- rules

const RULE_DEFS: readonly (readonly [string, string, string])[] = [
  ["invoice-on-order", "shop.order.paid", "invoicer.create_invoice"],
  ["receipt-on-paid", "invoicer.invoice.paid", "mailer.send_receipt"],
  ["notes-to-crm", "notes.entry.saved", "crm.upsert_contact"],
  ["low-stock-reminder", "stock.level.low", "mailer.send_email"],
  ["invoice-to-budget", "invoicer.invoice.created", "budget.add_row"],
  ["refund-void", "shop.refund.created", "invoicer.void_invoice"],
  ["reply-to-notes", "mailer.reply.received", "notes.create_entry"],
  ["stock-flag", "stock.level.low", "shop.set_stock_flag"],
  ["order-to-stock", "shop.order.paid", "stock.reserve_item"],
  ["low-stock-calendar", "stock.level.low", "calendar.create_event"],
  ["budget-sync", "invoicer.invoice.paid", "budget.sync_row"],
  ["refund-note", "shop.refund.created", "notes.create_entry"],
  ["contact-receipt", "crm.contact.updated", "mailer.send_email"],
  ["paid-note", "invoicer.invoice.paid", "notes.create_entry"],
];

/** Each rule in its own file, as rules/<id>.yaml, at line 1. */
export const FILES: RuleFileInfo[] = RULE_DEFS.map(([id]) => ({
  path: `rules/${id}.yaml`,
  file: `/work/shop/rules/${id}.yaml`,
  rules: [{ id, line: 1 }],
  problems: [],
}));

export const RULE_SET = ruleSet(
  RULE_DEFS.map(([id, on, call]) => ({
    id,
    on,
    call,
    source: `/work/shop/rules/${id}.yaml`,
  })),
  9,
);

export const RULE_STATES: RuleState[] = [
  checked("RuleState", {
    rule: "low-stock-reminder",
    state: "paused",
    pauses: [{ cause: "manual", at: iso(T0 - 600_000), by: null }],
    pins: [],
    held: 0,
  }),
  ...["invoice-to-budget", "budget-sync"].map((rule) =>
    checked<RuleState>("RuleState", {
      rule,
      state: "paused",
      pauses: [
        {
          cause: "contract",
          app: "budget",
          good: "3.0.2",
          broken: "3.1.0",
          findings: BUDGET_CHECK.report.findings,
          at: iso(T0 - 300_000),
          by: null,
        },
      ],
      pins: [],
      held: 0,
    }),
  ),
];

// ---------------------------------------------------------------- events

/** The rule that routes an event to an action, from the rule list. */
function ruleFor(on: string, call: string): string {
  const def = RULE_DEFS.find(([, o, c]) => o === on && c === call);
  if (def === undefined) throw new Error(`no rule for ${on} → ${call}`);
  return def[0];
}

type Outcome = "ok" | "retry" | "fail";

/** A call id from a number: call_ and 16 hex digits. */
export const callOf = (n: number): string =>
  `call_${n.toString(16).padStart(16, "0")}`;

/** One delivered, retrying or failed call, received at ms. */
export function routed(
  n: number,
  ms: number,
  on: string,
  call: string,
  outcome: Outcome,
  took = 41,
): EventSummary {
  const [app = "", ...name] = on.split(".");
  const [to = "", action = ""] = call.split(".");
  const rule = ruleFor(on, call);
  const base = delivery({ rule, app: to, action, call: callOf(n) });
  const d: DeliverySummary =
    outcome === "ok"
      ? {
          ...base,
          state: "delivered",
          attempts: 1,
          last: attempt(1, ms + 10, { durationMs: took }),
        }
      : outcome === "retry"
        ? {
            ...base,
            state: "pending",
            attempts: 1,
            dueAt: iso(ms + 30_000),
            last: attempt(1, ms + 10, {
              outcome: "unreachable",
              durationMs: 0,
            }),
          }
        : {
            ...base,
            state: "failed",
            attempts: 5,
            reason: "attempts_exhausted",
            last: attempt(5, ms + 10, {
              outcome: "output_invalid",
              durationMs: 41,
            }),
          };
  return event({
    id: evt(n),
    app,
    event: name.join("."),
    receivedAt: iso(ms),
    changes: d.attempts,
    status:
      outcome === "ok"
        ? "delivered"
        : outcome === "retry"
          ? "retrying"
          : "failed",
    deliveries: [d],
  });
}

/** The board's rows, oldest first: seconds before 14:28:04 and what each did. */
const BOARD_ROWS: readonly (readonly [
  number,
  string,
  string,
  Outcome,
  number,
])[] = [
  [26, "notes.entry.saved", "crm.upsert_contact", "retry", 0],
  [25, "shop.order.paid", "invoicer.create_invoice", "ok", 41],
  [23, "shop.order.paid", "invoicer.create_invoice", "ok", 38],
  [21, "stock.level.low", "calendar.create_event", "ok", 51],
  [19, "mailer.reply.received", "notes.create_entry", "ok", 112],
  [18, "shop.order.paid", "stock.reserve_item", "ok", 22],
  [16, "invoicer.invoice.created", "budget.add_row", "fail", 0],
  [14, "shop.refund.created", "invoicer.void_invoice", "ok", 29],
  [13, "stock.level.low", "shop.set_stock_flag", "ok", 17],
  [11, "invoicer.invoice.paid", "mailer.send_receipt", "ok", 64],
  [9, "notes.entry.saved", "crm.upsert_contact", "retry", 0],
  [8, "shop.order.paid", "invoicer.create_invoice", "ok", 41],
  [6, "shop.order.paid", "invoicer.create_invoice", "ok", 38],
  [4, "mailer.reply.received", "notes.create_entry", "ok", 112],
  [3, "stock.level.low", "calendar.create_event", "ok", 51],
  [2, "shop.order.paid", "invoicer.create_invoice", "ok", 38],
  [1, "shop.order.paid", "invoicer.create_invoice", "ok", 41],
  [0, "notes.entry.saved", "crm.upsert_contact", "retry", 0],
];

/** The event at 14:28:03 the detail opens: shop.order.paid, the spec's §7.1 sample. */
export const OPENED_ID = evt(100 + 16);

export function boardEvents(): EventSummary[] {
  return BOARD_ROWS.map(([ago, on, call, outcome, took], i) =>
    routed(100 + i, NOW - ago * 1000, on, call, outcome, took),
  );
}

/** A minute of older traffic, oldest first, with Budget's 41 failures. */
export function olderEvents(): EventSummary[] {
  const pool: readonly (readonly [string, string, Outcome])[] = [
    ["shop.order.paid", "invoicer.create_invoice", "ok"],
    ["invoicer.invoice.paid", "mailer.send_receipt", "ok"],
    ["invoicer.invoice.created", "budget.add_row", "fail"],
    ["stock.level.low", "calendar.create_event", "ok"],
    ["mailer.reply.received", "notes.create_entry", "ok"],
    ["shop.order.paid", "stock.reserve_item", "ok"],
    ["shop.refund.created", "invoicer.void_invoice", "ok"],
  ];
  const out: EventSummary[] = [];
  let failed = 0;
  for (let i = 0; i < 280; i++) {
    const ms = NOW - 27_000 - (280 - i) * 250;
    let [on, call, outcome] = pool[i % pool.length] ??
      pool[0] ?? ["", "", "ok"];
    // 40 here and the board's one make Budget's 41.
    if (outcome === "fail" && failed === 40) {
      [on, call, outcome] = pool[0] ?? ["", "", "ok"];
    }
    if (outcome === "fail") failed += 1;
    out.push(routed(1000 + i, ms, on, call, outcome, 20 + (i % 7) * 9));
  }
  for (let i = 0; failed < 40; i++, failed++)
    out.push(
      routed(
        2000 + i,
        NOW - 90_000 - i * 1000,
        "invoicer.invoice.created",
        "budget.add_row",
        "fail",
      ),
    );
  return out.sort((a, b) => a.receivedAt.localeCompare(b.receivedAt));
}

// ------------------------------------------------------------ the world

/**
 * The board's state at 14:28:04: Shop paired, every app read, the rules
 * applied, older traffic then the board's rows, Budget selected and Apps
 * focused. Its LAST 5 MIN comes from the clock's tick.
 */
export function board(more: Parameters<typeof config>[0] = {}): Run {
  const run = new Run(
    config({
      paired: { app: "shop", at: T0 - 3_600_000 },
      now: NOW - 120_000,
      ...more,
    }),
  );
  run.send(
    { type: "apps", apps: boardApps() },
    { type: "rules", set: RULE_SET, states: RULE_STATES },
    { type: "applied", outcome: { kind: "unchanged", files: FILES } },
  );
  run.at(NOW);
  run.activity(...olderEvents());
  run.activity(...boardEvents());
  for (const a of APPS)
    run.send({
      type: "app-detail",
      app: a.id,
      manifest: manifestOf(a.id),
      check: a.id === "budget" ? BUDGET_CHECK : null,
    });
  // Budget is the sixth app: Shop is selected first.
  run.keys("down", "down", "down", "down", "down");
  run.send({ type: "tick" });
  run.take();
  return run;
}

// -------------------------------------------------------- one event's detail

const ORDER = { order_id: "ord_8812", total: 42.5 };

/** The spec §7.1 sample: shop.order.paid at 14:28:03, two deliveries. */
export function openedDetail(): EventDetail {
  const received = NOW - 1000;
  const invoice: DeliveryDetail = {
    rule: "invoice-on-order",
    call: callOf(116),
    app: "invoicer",
    action: "create_invoice",
    state: "delivered",
    attempts: 1,
    maxAttempts: 5,
    last: attempt(1, received + 27),
    replay: null,
    input: { order: "ord_8812", amount: 42.5, currency: "EUR" },
    calls: [
      {
        attempt: 1,
        startedAt: iso(received + 27),
        durationMs: 41,
        outcome: "ok",
        httpStatus: 200,
        response: { invoice_id: "inv_2041", status: "draft" },
      },
    ],
  };
  const budgetCalls = [1, 2, 3, 4, 5].map((n) => ({
    attempt: n,
    startedAt: iso(received + 26 + (n - 1) * 16_000),
    durationMs: 41,
    outcome: "output_invalid" as const,
    httpStatus: 200,
    version: "3.1.0",
    response: { row: 812, amount: "42.50" },
    problems: [{ code: "schema", at: "/amount", message: "must be a number" }],
  }));
  const budget: DeliveryDetail = {
    rule: "invoice-to-budget",
    call: callOf(1116),
    app: "budget",
    action: "add_row",
    state: "failed",
    attempts: 5,
    maxAttempts: 5,
    reason: "attempts_exhausted",
    last: attempt(5, received + 26 + 64_000, { outcome: "output_invalid" }),
    replay: null,
    input: { amount: 42.5, currency: "EUR", note: "ord_8812" },
    calls: budgetCalls,
  };
  return checked("EventDetail", {
    id: OPENED_ID,
    app: "shop",
    event: "order.paid",
    receivedAt: iso(received + 214),
    valid: true,
    status: "failed",
    changes: 6,
    version: "2.4.1",
    payload: ORDER,
    ruleSet: 9,
    deliveries: [invoice, budget],
  });
}

/** A test of invoice-to-budget whose input fails add_row's schema (spec §8.3). */
export const FAILING_PREVIEW: RulePreview = checked("RulePreview", {
  against: {
    event: evt(116),
    receivedAt: iso(NOW - 16_000),
    valid: true,
    version: "1.2.0",
    payload: { invoice: "inv_2041", total: 42.5 },
  },
  check: {
    change: "unchanged",
    to: "budget@3.1.0",
    fields: ["amount", "currency", "note"],
    problems: [],
  },
  run: {
    input: { amount: "42.50", currency: "EUR", note: "inv_2041" },
    missing: [],
    problems: [
      { code: "schema", at: "/input/amount", message: "must be a number" },
    ],
  },
});

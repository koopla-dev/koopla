// The log of koopla dev against spec cli-dev §13, exactly (ADR-0033 §13):
// the session's messages go through the model, and its transitions through
// the log's lines and records. Nothing here writes a LogLine by hand.
import { readFileSync } from "node:fs";
import type { App, CompatFinding, EventDetail } from "@koopla/spec/types";
import { checkHubAPI } from "@koopla/spec/validate";
import { describe, expect, it } from "vitest";
import {
  loadedLine,
  pairedLine,
  startedLine,
  stoppedLine,
} from "../../../src/commands/dev/copy.js";
import {
  linesOf,
  readFor,
  recordsOf,
  saidLine,
  type Clock,
  type Reads,
} from "../../../src/commands/dev/log/index.js";
import type {
  RuleFileInfo,
  Transition,
} from "../../../src/commands/dev/model/index.js";
import type { DevRecord } from "../../../src/commands/dev/records.js";
import type { LogLine } from "../../../src/kit/index.js";
import { logLines } from "../../../src/kit/log.js";
import type { Look } from "../../../src/kit/render.js";
import {
  RPL,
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

const spec = readFileSync(
  new URL("../../../../design/specs/cli-dev.md", import.meta.url),
  "utf8",
);

/** The nth fenced text block under a heading of spec cli-dev.md. */
function sampleUnder(heading: string, nth = 0): string {
  let open = spec.indexOf(heading);
  for (let i = 0; i <= nth; i++)
    open = spec.indexOf("```text\n", open) + "```text\n".length;
  return spec.slice(open, spec.indexOf("```", open)).trimEnd();
}

/** 14:28:03.255 on the day of the samples, in ms. */
function at(clock: string): number {
  const [h = "0", m = "0", rest = "0"] = clock.split(":");
  const [s = "0", ms = "0"] = rest.split(".");
  return Date.UTC(2026, 11, 12, Number(h), Number(m), Number(s), Number(ms));
}

/** The samples' times are UTC: the session's clock is local. */
const utc: Clock = (ms) => {
  const d = new Date(ms);
  return {
    hours: d.getUTCHours(),
    minutes: d.getUTCMinutes(),
    seconds: d.getUTCSeconds(),
    milliseconds: d.getUTCMilliseconds(),
  };
};

function checked<T>(def: string, body: T): T {
  expect(checkHubAPI(def, body)).toEqual([]);
  return body;
}

const HUB = "localhost:7400";
const ID = {
  paid: "evt_01KC2D4F6H8J0K2M4N6P8Q0R2S",
  saved: "evt_01KC2D5A7B9C1D3E5F7G9H1J3K",
  invoice: "evt_01KC2D6C8D0E2F4G6H8J0K2M4N",
  low: "evt_01KC2D7E9F1G3H5J7K9M1N3P5Q",
  broken: "evt_01KC2D8G0H2J4K6M8N0P2Q4R6S",
};
const FILE: RuleFileInfo = {
  path: "rules/invoice-to-budget.yaml",
  file: "/work/shop/rules/invoice-to-budget.yaml",
  rules: [{ id: "invoice-to-budget", line: 1 }],
  problems: [],
};

const onOrder = delivery({
  rule: "invoice-on-order",
  app: "invoicer",
  action: "create_invoice",
});
const toBudget = delivery({
  rule: "invoice-to-budget",
  app: "budget",
  action: "add_row",
});
const toCrm = delivery({
  rule: "notes-to-crm",
  app: "crm",
  action: "upsert_contact",
});

const paid = event({
  id: ID.paid,
  receivedAt: iso(at("14:28:03.200")),
  status: "delivered",
  deliveries: [
    {
      ...onOrder,
      state: "delivered",
      attempts: 1,
      last: attempt(1, at("14:28:03.214")),
    },
  ],
});
const replayed = event({
  ...paid,
  changes: 4,
  deliveries: [
    {
      ...onOrder,
      state: "delivered",
      attempts: 4,
      last: attempt(4, at("14:28:09.362"), { durationMs: 38 }),
      replay: {
        id: RPL,
        at: iso(at("14:28:09.000")),
        actor: "operator",
        against: "current",
        base: 1,
      },
    },
  ],
});
const saved = event({
  id: ID.saved,
  app: "notes",
  event: "entry.saved",
  receivedAt: iso(at("14:28:03.990")),
  status: "retrying",
  deliveries: [
    {
      ...toCrm,
      attempts: 1,
      dueAt: iso(at("14:28:34.000")),
      last: attempt(1, at("14:28:03.998"), {
        outcome: "unreachable",
        durationMs: 4,
      }),
    },
  ],
});
const invoice = event({
  id: ID.invoice,
  app: "invoicer",
  event: "invoice.created",
  receivedAt: iso(at("14:28:04.500")),
  status: "failed",
  deliveries: [
    {
      ...toBudget,
      state: "failed",
      attempts: 5,
      reason: "attempts_exhausted",
      last: attempt(5, at("14:28:05.079"), { outcome: "output_invalid" }),
    },
  ],
});
const low = event({
  id: ID.low,
  app: "stock",
  event: "level.low",
  receivedAt: iso(at("14:28:06.300")),
});
const broken = event({
  id: ID.broken,
  receivedAt: iso(at("14:28:07.010")),
  valid: false,
  status: "failed",
});
/** Calls to budget queued while it's away. */
const held = [101, 102, 103].map((n) =>
  event({
    id: evt(n),
    app: "invoicer",
    event: "invoice.created",
    receivedAt: iso(at("14:29:10.000")),
    deliveries: [
      { ...toBudget, call: `call_00000000000000${String(n)}0`.slice(0, 21) },
    ],
  }),
);

/** What the session reads for a line: an event's detail, a version's check. */
const details: ReadonlyMap<string, EventDetail> = new Map(
  [
    checked<EventDetail>("EventDetail", {
      ...invoice,
      version: "1.0.0",
      payload: {},
      ruleSet: 1,
      deliveries: invoice.deliveries.map((d) => ({
        ...d,
        calls: [
          {
            attempt: 5,
            startedAt: iso(at("14:28:05.079")),
            durationMs: 41,
            outcome: "output_invalid",
            version: "3.1.0",
            problems: [
              { code: "schema", at: "/amount", message: "must be a number" },
            ],
          },
        ],
      })),
    }),
    checked<EventDetail>("EventDetail", {
      ...broken,
      version: "2.4.1",
      payload: { total: "12.00" },
      problems: [{ code: "schema", at: "/total", message: "must be a number" }],
      ruleSet: 1,
      deliveries: [],
    }),
  ].map((d) => [d.id, d]),
);
const findings: readonly CompatFinding[] = [
  {
    code: "type_changed",
    effect: "breaking",
    at: "/actions/add_row/output",
    path: ["amount"],
    reason: "number → string",
    rules: [{ rule: "invoice-to-budget", fields: ["amount"] }],
  },
  {
    code: "field_removed",
    effect: "breaking",
    at: "/actions/add_row/output",
    path: ["currency"],
    reason: "removed",
    rules: [],
  },
];

function readsOf(tr: Transition): Reads {
  const read = readFor(tr);
  if (read === null) return {};
  if (read.kind === "check") return { findings };
  const detail = details.get(read.id);
  return detail === undefined ? {} : { detail };
}

const budget = (more: Parameters<typeof app>[1] = {}): App =>
  app("budget", {
    version: "3.1.0",
    digest: "1",
    transport: { kind: "websocket" },
    ...more,
  });

/** The session of the samples, message by message. */
function session(): Transition[] {
  const run = new Run(config({ paired: { app: "shop", at: T0 - 60_000 } }));
  const apps = (more: readonly App[]) => ({
    type: "apps" as const,
    apps: [app("shop"), app("invoicer"), ...more],
  });
  run.send(apps([]), {
    type: "rules",
    set: ruleSet([
      {
        id: "invoice-on-order",
        on: "shop.order.paid",
        call: "invoicer.create_invoice",
      },
      {
        id: "invoice-to-budget",
        on: "invoicer.invoice.created",
        call: "budget.add_row",
      },
      { id: "budget-sync", on: "budget.row.added", call: "shop.sync" },
    ]),
    states: [
      {
        rule: "budget-sync",
        state: "paused",
        pauses: [
          { cause: "manual", at: iso(T0 - 1000), by: "tok_0123456789abcdef" },
        ],
        pins: [],
        held: 0,
      },
    ],
  });
  run.at(at("14:28:01.002")).send(apps([budget()]));
  run.at(at("14:28:03.300")).activity(paid);
  run.at(at("14:28:04.100")).activity(saved);
  run.at(at("14:28:05.200")).activity(invoice);
  run.at(at("14:28:06.400")).activity(low);
  run.at(at("14:28:07.100")).activity(broken);
  run.at(at("14:28:09.500")).activity(replayed);
  const offline = {
    status: "offline",
    lastSeenAt: iso(at("14:28:59.000")),
  } as const;
  run.at(at("14:29:00.000")).send(apps([budget({ presence: offline })]));
  run.at(at("14:29:10.000")).activity(...held);
  run.at(at("14:29:40.500")).send(apps([budget()]));
  const contract = {
    version: "3.1.0",
    against: "3.0.0",
    breaking: 2,
    paused: ["budget-sync", "invoice-to-budget"],
  };
  run.at(at("14:29:41.000")).send(apps([budget({ digest: "2", contract })]));
  run.at(at("14:30:00.310")).send({
    type: "applied",
    outcome: {
      kind: "applied",
      files: [FILE],
      saved: [FILE.path],
      changed: ["invoice-to-budget"],
      added: [],
      removed: [],
    },
  });
  run.at(at("14:30:05.020")).send({
    type: "applied",
    outcome: {
      kind: "refused",
      byHub: false,
      files: [
        {
          ...FILE,
          problems: [
            {
              line: 12,
              column: 5,
              code: "mapping_error",
              at: "/map/amount",
              message: "$.total isn't in shop.order.paid",
            },
          ],
        },
      ],
    },
  });
  return run.take().transitions;
}

const look = (over: Partial<Look>): Look => ({
  pretty: true,
  color: false,
  glyphs: true,
  width: null,
  runner: "koopla",
  ...over,
});
const PLAIN = look({ pretty: false, glyphs: false });

const transitionLines = (): LogLine[] =>
  session().flatMap((tr) => linesOf(tr, readsOf(tr), utc));

describe("the log, plain (spec cli-dev §13.1)", () => {
  it("prints the spec's sample exactly", () => {
    const lines: LogLine[] = [
      saidLine(startedLine(HUB, false)),
      saidLine(pairedLine("shop", HUB, 3, 2)),
      saidLine(loadedLine(14, "rules/")),
      ...transitionLines(),
      saidLine(stoppedLine(HUB, 1204, 12 * 60_000 + 4000, 41)),
    ];
    expect(lines.flatMap((l) => logLines(l, PLAIN)).join("\n")).toBe(
      sampleUnder("### 13.1 Plain (the exact format)", 1),
    );
  });

  it("prints problems that didn't arrive as a line without them", () => {
    const [failed] = session().filter((tr) => tr.kind === "failed");
    if (failed === undefined) throw new Error("no failed transition");
    expect(linesOf(failed, {}, utc).flatMap((l) => logLines(l, PLAIN))).toEqual(
      [
        "fail  14:28:05.120  invoicer.invoice.created -> budget.add_row  output breaks contract, gave up after 5 of 5  " +
          ID.invoice,
      ],
    );
  });
});

describe("the log, pretty (spec cli-dev §13.2)", () => {
  it("prints the spec's sample where it fits", () => {
    const pretty = transitionLines().flatMap((l) =>
      logLines(l, look({ width: 200 })),
    );
    expect(pretty.join("\n")).toContain(sampleUnder("### 13.2 Pretty"));
  });
});

describe("JSON Lines (spec cli-dev §13.3, ADR-0033 §11)", () => {
  const records = (): DevRecord[] =>
    session().flatMap((tr) => recordsOf(tr, readsOf(tr)));

  it("writes a record for each line, type then at, in the same order", () => {
    const all = records();
    expect(all.map((r) => r.type)).toEqual([
      "app",
      "delivery",
      "delivery",
      "delivery",
      "event",
      "event",
      "delivery",
      "app",
      "app",
      "contract",
      "rules",
      "rules",
    ]);
    for (const r of all)
      expect(Object.keys(r).slice(0, 2)).toEqual(["type", "at"]);
    expect(all.map((r) => r.at)).toEqual(
      [
        "14:28:01.002",
        "14:28:03.255",
        "14:28:04.002",
        "14:28:05.120",
        "14:28:06.300",
        "14:28:07.010",
        "14:28:09.400",
        "14:29:00.000",
        "14:29:40.500",
        "14:29:41.000",
        "14:30:00.310",
        "14:30:05.020",
      ].map((c) => iso(at(c))),
    );
  });

  it("words each with the hub's names and enumerations", () => {
    const [
      connected,
      delivered,
      retrying,
      failed,
      none,
      broke,
      again,
      off,
      back,
      contract,
      applied,
      refused,
    ] = records();
    expect(connected).toEqual({
      type: "app",
      at: iso(at("14:28:01.002")),
      id: "budget",
      status: "online",
      version: "3.1.0",
      held: 0,
    });
    expect(delivered).toEqual({
      type: "delivery",
      at: iso(at("14:28:03.255")),
      event: { id: ID.paid, app: "shop", name: "order.paid" },
      action: { app: "invoicer", name: "create_invoice" },
      rule: "invoice-on-order",
      status: "delivered",
      outcome: "ok",
      reason: null,
      attempt: 1,
      max_attempts: 5,
      duration_ms: 41,
      due_at: null,
      replay: null,
      problems: [],
    });
    expect(retrying).toMatchObject({
      status: "retrying",
      outcome: "unreachable",
      attempt: 1,
      due_at: iso(at("14:28:34.000")),
    });
    expect(failed).toMatchObject({
      status: "failed",
      outcome: "output_invalid",
      reason: "attempts_exhausted",
      attempt: 5,
      problems: [
        { code: "schema", at: "/amount", message: "must be a number" },
      ],
    });
    expect(none).toEqual({
      type: "event",
      at: iso(at("14:28:06.300")),
      event: { id: ID.low, app: "stock", name: "level.low" },
      routed: false,
      why: "no_rule",
      problems: [],
    });
    expect(broke).toMatchObject({
      why: "contract",
      problems: [{ code: "schema", at: "/total", message: "must be a number" }],
    });
    expect(again).toMatchObject({
      status: "delivered",
      attempt: 3,
      duration_ms: 38,
      replay: RPL,
    });
    expect(off).toMatchObject({ id: "budget", status: "offline", held: 0 });
    expect(back).toMatchObject({ id: "budget", status: "online", held: 3 });
    expect(contract).toEqual({
      type: "contract",
      at: iso(at("14:29:41.000")),
      app: "budget",
      version: "3.1.0",
      breaks: findings,
      paused: ["invoice-to-budget"],
    });
    expect(applied).toEqual({
      type: "rules",
      at: iso(at("14:30:00.310")),
      applied: true,
      files: [FILE.path],
      changed: ["invoice-to-budget"],
      added: [],
      removed: [],
      problems: [],
    });
    expect(refused).toMatchObject({
      applied: false,
      files: [FILE.path],
      problems: [
        {
          file: FILE.path,
          line: 12,
          column: 5,
          code: "mapping_error",
          at: "/map/amount",
          message: "$.total isn't in shop.order.paid",
        },
      ],
    });
  });
});

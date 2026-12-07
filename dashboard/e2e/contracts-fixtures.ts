// The Contracts page's e2e hub (ADR-0023 §11, contracts spec §13): the
// board's ten apps with Budget's 2.9.0 → 3.0.0 → 3.0.2 → 3.1.0 and its two
// rules paused, a 40-change app across ten actions and events with rules
// it pauses, and the odd cases. run.ts publishes these to a real hub in
// order: every first version, the rules, then the versions that change.

type Schema = Record<string, unknown>;
type Manifest = Record<string, unknown>;

const obj = (
  properties: Record<string, Schema>,
  required: string[] = [],
): Schema => ({
  type: "object",
  properties,
  ...(required.length > 0 && { required }),
});
const str = { type: "string" };
const num = { type: "number" };

function manifest(
  app: string,
  version: string,
  actions: Record<string, Schema>,
  events: Record<string, Schema> = {},
  extra: Manifest = {},
): Manifest {
  return {
    koopla: "0.1",
    app,
    version,
    transport: { kind: "http", url: `https://${app}.example/koopla` },
    actions,
    ...(Object.keys(events).length > 0 && {
      events: Object.fromEntries(
        Object.entries(events).map(([name, payload]) => [name, { payload }]),
      ),
    }),
    ...extra,
  };
}

const action = (input: Schema, output: Schema = obj({ id: str })) => ({
  input,
  output,
});

// Budget, as on the board: add_row loses currency, makes category required
// and amount a string in 3.1.0; sync_row's rowId becomes an integer.
function budget(version: string): Manifest {
  const current = version === "3.1.0";
  const early = version === "2.9.0";
  return manifest(
    "budget",
    version,
    {
      add_row: action(
        current
          ? obj({ id: str, amount: str, category: str, note: str }, [
              "id",
              "amount",
              "category",
            ])
          : obj(
              {
                id: str,
                amount: num,
                currency: str,
                ...(!early && { category: str }),
              },
              ["id", "amount"],
            ),
      ),
      sync_row: action(
        obj({
          rowId: current ? { type: "integer" } : str,
          values: { type: "object" },
          ...(current && { updatedAt: str, dryRun: { type: "boolean" } }),
        }),
        obj({ ok: { type: "boolean" } }),
      ),
    },
    { "row.added": obj({ id: str, amount: num }) },
  );
}

export const BUDGET_VERSIONS = ["2.9.0", "3.0.0", "3.0.2", "3.1.0"];

const invoicer = (version: string) =>
  manifest(
    "invoicer",
    version,
    {
      create_invoice: action(
        obj(
          {
            billTo: str,
            amount: num,
            currency: str,
            ...(version === "1.2.0" && { dueDays: { type: "integer" } }),
          },
          ["billTo", "amount"],
        ),
      ),
      void_invoice: action(obj({ id: str }, ["id"])),
    },
    {
      "invoice.paid": obj(
        {
          id: str,
          amount: num,
          currency: str,
          ...(version === "1.2.0" && { paidAt: str }),
        },
        ["id", "amount", "currency"],
      ),
    },
  );

const shop = (version: string) =>
  manifest(
    "shop",
    version,
    {
      get_order: action(obj({ id: str }, ["id"])),
      refund_order: action(
        obj({ id: str, amount: version === "2.4.1" ? str : num }, ["id"]),
      ),
    },
    {
      "order.paid": obj({ id: str, total: num, currency: str }, [
        "id",
        "total",
        "currency",
      ]),
    },
  );

const expenses = manifest(
  "expenses",
  "1.4.0",
  { approve: action(obj({ id: str }, ["id"])) },
  {
    "expense.added": obj(
      { id: str, amount: num, currency: str, category: str },
      ["id", "amount", "currency", "category"],
    ),
  },
);

/**
 * The board's other apps: one action each, at an earlier version and the
 * board's, which adds a safe field.
 */
const SIMPLE: [
  app: string,
  action: string,
  earlier: string,
  current: string,
][] = [
  ["mailer", "send_email", "0.9.0", "1.0.0"],
  ["stock", "adjust_level", "1.7.0", "1.7.2"],
  ["helpdesk", "open_ticket", "4.0.0", "4.0.1"],
  ["shipping", "create_label", "2.1.0", "2.2.0"],
  ["calendar", "create_event", "0.1.0", "0.2.0"],
  ["analytics", "track", "5.1.2", "5.1.3"],
];

const simple = (app: string, name: string, version: string, later: boolean) =>
  manifest(app, version, {
    [name]: action(obj({ id: str, ...(later && { tag: str }) }, ["id"])),
  });

const LEDGER_ACTIONS = [
  "post_entry",
  "void_entry",
  "close_period",
  "open_period",
  "adjust_balance",
  "import_statement",
  "export_ledger",
  "reconcile",
];

/**
 * ledger 1.0.0 → 2.0.0: 40 changes, 12 breaking, across eight actions and
 * two events, and two actions unchanged. post_entry's input is 30 fields
 * long, so its unchanged runs fold.
 */
function ledger(version: string): Manifest {
  const v2 = version === "2.0.0";
  const actions: Record<string, Schema> = {};
  LEDGER_ACTIONS.forEach((name, i) => {
    const width = i === 0 ? 30 : 6;
    const props: Record<string, Schema> = {};
    for (let f = 0; f < width; f++) {
      const field = `f${String(f)}`;
      if (v2 && f === 2 && i % 3 === 0) continue; // removed: 3 breaking
      props[field] = v2 && f === 1 && i % 2 === 0 ? str : f === 1 ? num : str; // type: 4 breaking
    }
    if (v2) for (const added of ["memo", "source", "tags"]) props[added] = str; // 24 safe
    const required = v2 && i < 4 ? ["f3"] : []; // 4 breaking
    actions[name] = action(
      obj(props, required),
      obj({ id: str, ...(v2 && i < 2 && { createdBy: str }) }), // 2 safe
    );
  });
  actions["ping"] = action(obj({ id: str }));
  actions["status"] = action(obj({ id: str }));
  return manifest("ledger", version, actions, {
    "entry.posted": obj({
      id: str,
      amount: num,
      ...(v2 && { postedBy: str }), // 1 safe
    }),
    "period.closed": obj({
      id: str,
      ...(!v2 && { closedBy: str }), // 1 breaking
      ...(v2 && { closedAt: str }), // 1 safe
    }),
  });
}

/** 63 characters, the longest id the spec allows. */
export const LONG_APP =
  "quarterly-planning-offsite-field-notes-for-the-alps-team-2026-q";

const longApp = (version: string) =>
  manifest(LONG_APP, version, {
    record_a_very_long_action_name_for_the_offsite: action(
      obj(
        {
          id: str,
          ...(version !== "1.0.0" && { attendeeDietaryRequirements: str }),
        },
        ["id"],
      ),
    ),
  });

/** A schema past the dashboard's 2,000-object inlining budget. */
function bigSchema(version: string): Manifest {
  const wide: Record<string, Schema> = {};
  for (let i = 0; i < 2_100; i++) wide[`c${String(i)}`] = str;
  return manifest(
    "warehouse",
    version,
    {
      import_catalog: action(
        obj({
          catalog: { $ref: "#/schemas/Catalog" },
          item: { $ref: "#/schemas/Item" },
          ...(version === "2.0.0" && { dryRun: { type: "boolean" } }),
        }),
      ),
    },
    {},
    {
      schemas: {
        Catalog: obj(wide),
        Item: obj({ sku: str, ...(version === "2.0.0" && { batch: str }) }),
      },
    },
  );
}

const rule = (
  id: string,
  on: string,
  call: string,
  map: Record<string, string>,
) => ({ source: `rules/${id}.yaml`, rule: { rule: id, on, call, map } });

/** The active rules: Budget's two, ledger's three and the board's others. */
export const RULES = [
  rule("invoice-to-budget", "invoicer.invoice.paid", "budget.add_row", {
    id: "$.id",
    amount: "$.amount",
    currency: "$.currency",
  }),
  rule("expenses-to-budget", "expenses.expense.added", "budget.add_row", {
    id: "$.id",
    amount: "$.amount",
  }),
  rule("expenses-to-ledger", "expenses.expense.added", "ledger.post_entry", {
    f1: "$.amount",
  }),
  rule("invoice-to-ledger", "invoicer.invoice.paid", "ledger.close_period", {
    f1: "$.amount",
  }),
  rule("shop-to-ledger", "shop.order.paid", "ledger.adjust_balance", {
    f1: "$.total",
  }),
  rule("invoice-on-order", "shop.order.paid", "invoicer.create_invoice", {
    billTo: "$.id",
    amount: "$.total",
  }),
];

/** What run.ts publishes before the rules, in order. */
export const BEFORE_RULES: Manifest[] = [
  budget("2.9.0"),
  budget("3.0.0"),
  budget("3.0.2"),
  invoicer("1.1.0"),
  shop("2.4.0"),
  expenses,
  ledger("1.0.0"),
  manifest("notes", "0.9.3", {
    create_entry: action(obj({ text: str }, ["text"])),
  }),
  ...SIMPLE.map(([app, name, earlier]) => simple(app, name, earlier, false)),
  longApp("1.0.0"),
  bigSchema("1.0.0"),
];

/** And after them: the versions that change, oldest first. */
export const AFTER_RULES: Manifest[] = [
  ...SIMPLE.map(([app, name, , current]) => simple(app, name, current, true)),
  longApp("12.4.0-beta.17+build.20261207.4f2a91c"),
  bigSchema("2.0.0"),
  shop("2.4.1"),
  invoicer("1.2.0"),
  ledger("2.0.0"),
  budget("3.1.0"),
];

// koopla test in every state of spec cli-test §10, each in pretty, no-color
// and json, the artboard's failing case first, then the github snapshots
// (ADR-0021 §10 step 6). The Designer reviews the pretty snapshots against
// the spec and the board.
import type {
  CompatFinding,
  ContractCheck,
  ContractCheckRule,
} from "@koopla/spec/types";
import { realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { commands } from "../../src/commands/index.js";
import { test as command } from "../../src/commands/test/index.js";
import {
  cleanApps,
  copyApp,
  edit,
  editPackage,
  read,
  remove,
  runInit,
  tempDir,
  write,
} from "../support/apps.js";
import { RANDOM_TOKEN } from "../support/host.js";
import {
  HUB,
  SECRET,
  problem,
  scriptedHub,
  type Route,
} from "../support/hub.js";
import {
  capture,
  render,
  snapshot,
  type Invocation,
  type ModeName,
} from "../support/modes.js";

// A scan that throws, for drift's scan_failed: a parse error's own words
// change between Node versions, so the snapshot's come from here.
const scan = vi.hoisted(() => ({ fails: undefined as string | undefined }));
vi.mock("../../src/manifest/program.js", async (original) => {
  const real = await original<typeof import("../../src/manifest/program.js")>();
  return {
    ...real,
    createScan: (...args: Parameters<typeof real.createScan>) => {
      if (scan.fails !== undefined) throw new SyntaxError(scan.fails);
      return real.createScan(...args);
    },
  };
});

const LOCAL = "http://localhost:7400";
const CHECK = "/api/v1/manifests/check";
/** A CI token: kpl_ci_ and 64 hex characters. */
const CI_TOKEN = `kpl_ci_55f1${"0a".repeat(30)}`;
const ENV = { npm_command: "exec", KOOPLA_TOKEN: CI_TOKEN };

type Schema = Readonly<Record<string, unknown>>;
const object = (properties: Readonly<Record<string, Schema>>): Schema => ({
  type: "object",
  properties,
});
const STRING = { type: "string" };
const NUMBER = { type: "number" };
const INTEGER = { type: "integer" };

/** budget's koopla.json, at a version, with its actions and events. */
function manifest(
  version: string,
  actions: Readonly<Record<string, Schema>> = BUDGET_ACTIONS,
  events: Readonly<Record<string, Schema>> = {},
): Schema {
  return {
    koopla: "0.1",
    app: "budget",
    version,
    transport: { kind: "http", url: "http://localhost:3000/api/koopla" },
    actions,
    ...(Object.keys(events).length > 0 ? { events } : {}),
  };
}

/** The board's two actions, after the change. */
const BUDGET_ACTIONS: Readonly<Record<string, Schema>> = {
  add_row: {
    input: {
      ...object({ amount: STRING, category: STRING, note: STRING }),
      required: ["amount", "category"],
    },
    output: object({ id: STRING }),
  },
  sync_row: {
    input: object({ rowId: INTEGER }),
    output: object({ synced: { type: "boolean" }, at: STRING, by: STRING }),
  },
};

function finding(
  at: string,
  path: readonly string[],
  code: CompatFinding["code"],
  reason: string,
  rules: Readonly<Record<string, readonly string[]>> = {},
): CompatFinding {
  const effect: CompatFinding["effect"] = [
    "action_added",
    "event_added",
    "field_added",
    "required_removed",
  ].includes(code)
    ? "safe"
    : "breaking";
  return {
    code,
    effect,
    at,
    path: [...path],
    reason,
    rules: Object.entries(rules).map(([rule, fields]) => ({
      rule,
      fields: [...fields],
    })),
  };
}

const ADD_ROW_IN = "/actions/add_row/input";
const ADD_ROW_OUT = "/actions/add_row/output";
const SYNC_IN = "/actions/sync_row/input";
const SYNC_OUT = "/actions/sync_row/output";

const INVOICE: ContractCheckRule = {
  rule: "invoice-to-budget",
  on: "invoicer.invoice.paid",
  call: "budget.add_row",
  map: { amount: "$.amount" },
};
const EXPENSES: ContractCheckRule = {
  rule: "expenses-to-budget",
  on: "expenses.expense.approved",
  call: "budget.add_row",
  map: { currency: "$.currency" },
};

/** The board: four breaking changes, two of them used by two rules. */
const FAILING_FINDINGS: readonly CompatFinding[] = [
  finding(ADD_ROW_IN, ["amount"], "type_changed", "number → string", {
    "invoice-to-budget": ["amount"],
  }),
  finding(ADD_ROW_IN, ["category"], "required_added", "now required", {
    "expenses-to-budget": [],
    "invoice-to-budget": [],
  }),
  finding(ADD_ROW_IN, ["currency"], "field_removed", "removed", {
    "expenses-to-budget": ["currency"],
  }),
  finding(SYNC_IN, ["rowId"], "type_changed", "string → integer"),
  finding(SYNC_OUT, ["at"], "field_added", "added"),
  finding(SYNC_OUT, ["by"], "field_added", "added"),
];

/** A ContractCheck for budget, built from what a state changes. */
function contractCheck(
  version: string,
  more: Partial<Omit<ContractCheck, "report">> & {
    readonly findings?: readonly CompatFinding[];
  } = {},
): ContractCheck {
  const findings = [...(more.findings ?? [])];
  const affected = [
    ...new Set(
      findings
        .filter((f) => f.effect === "breaking")
        .flatMap((f) => f.rules.map((r) => r.rule)),
    ),
  ].sort();
  const breaking = findings.some((f) => f.effect === "breaking");
  return {
    app: "budget",
    version,
    hub: { name: more.hub?.name ?? "hub.local" },
    live:
      more.live === undefined
        ? {
            app: "budget",
            version: "3.0.2",
            digest: `sha256:${"4e".repeat(32)}`,
            publishedAt: "2026-12-01T09:12:44.120Z",
            actions: 2,
            events: 0,
          }
        : more.live,
    publish: more.publish ?? "new",
    nextVersion: more.nextVersion ?? null,
    using: more.using ?? 2,
    report: { breaking, affected, findings },
    rules: [...(more.rules ?? [])],
  };
}

const FAILING = contractCheck("3.1.0", {
  findings: FAILING_FINDINGS,
  nextVersion: "4.0.0",
  rules: [EXPENSES, INVOICE],
});

interface State {
  /** The app's folder, with its koopla.json: a fresh copy per run. */
  readonly app?: () => string;
  readonly manifest?: Schema | string | null;
  readonly yaml?: boolean;
  readonly envFile?: string;
  readonly check?: Route;
  readonly env?: Readonly<Record<string, string>>;
  readonly argv?: readonly string[];
  readonly url?: string;
  readonly columns?: number;
}

/** The clock: 0 when a run starts, 600 ms once the hub has answered. */
let clock = 0;

function invocation(s: State): Invocation {
  const url = s.url ?? LOCAL;
  const answer = s.check ?? { status: 200, body: FAILING };
  return {
    commands: [command],
    env: s.env ?? ENV,
    ...(s.columns === undefined ? {} : { columns: s.columns }),
    cwd: () => {
      if (s.app !== undefined) return s.app();
      const dir = tempDir();
      if (s.manifest !== null) {
        const m = s.manifest ?? manifest("3.1.0");
        write(
          dir,
          "koopla.json",
          typeof m === "string" ? m : `${JSON.stringify(m, null, 2)}\n`,
        );
      }
      if (s.yaml === true) write(dir, "koopla.yaml", "app: budget\n");
      if (s.envFile !== undefined) write(dir, ".env.local", s.envFile);
      return dir;
    },
    fetch: () => {
      clock = 0;
      return scriptedHub({
        [`${url}${CHECK}`]: (request) => {
          clock = 600;
          return typeof answer === "function" ? answer(request) : answer;
        },
      }).fetch;
    },
    now: () => clock,
  };
}

const MODES: readonly ModeName[] = ["pretty", "no-color", "json"];

async function state(name: string, s: State = {}): Promise<void> {
  await snapshot(
    `commands/test.${name}`,
    ["test", ...(s.argv ?? [])],
    invocation(s),
    MODES,
  );
}

/** The run in a GitHub Actions log: piped, with --format github. */
async function github(name: string, s: State = {}): Promise<string> {
  const captured = await capture(
    ["test", "--format", "github", ...(s.argv ?? [])],
    "piped",
    invocation(s),
  );
  const text = render("piped", captured);
  await expect(text).toMatchFileSnapshot(
    `../__snapshots__/commands/test.${name}.github.txt`,
  );
  return captured.host.text("stdout");
}

const checked = (body: ContractCheck): Route => ({ status: 200, body });

afterAll(cleanApps);

describe("koopla test: the failing case (spec §1)", () => {
  it("failing: the board, a rule uses a breaking change, exit 1", async () => {
    await state("failing");
  });

  it("failing-conflict: and a version conflict, which prints as a line", async () => {
    await state("failing-conflict", {
      check: checked({ ...FAILING, publish: "conflict" }),
    });
  });

  it("sends koopla.json as it is, with the token, and nothing else", async () => {
    const requests: unknown[] = [];
    const { exit } = await capture(["test"], "piped", {
      ...invocation({}),
      fetch: () =>
        scriptedHub({
          [`${LOCAL}${CHECK}`]: (request) => {
            requests.push(request);
            return { status: 200, body: FAILING };
          },
        }).fetch,
    });
    expect(exit).toBe(1);
    expect(requests).toEqual([
      expect.objectContaining({
        method: "POST",
        url: `${LOCAL}${CHECK}`,
        body: manifest("3.1.0"),
      }),
    ]);
  });
});

describe("koopla test: no live manifest and conflicts (§2, §3)", () => {
  it("no-live: nothing to compare", async () => {
    await state("no-live", {
      manifest: manifest("1.0.0"),
      check: checked(contractCheck("1.0.0", { live: null, using: 0 })),
    });
  });

  it("version-conflict: compatible, and the version didn't change", async () => {
    await state("version-conflict", {
      manifest: manifest("3.0.2"),
      check: checked(
        contractCheck("3.0.2", {
          publish: "conflict",
          findings: [finding(ADD_ROW_OUT, ["created"], "field_added", "added")],
        }),
      ),
    });
  });

  it("version-conflict-next: a breaking change no rule uses, under an unbumped version", async () => {
    await state("version-conflict-next", {
      manifest: manifest("3.0.2"),
      check: checked(
        contractCheck("3.0.2", {
          publish: "conflict",
          nextVersion: "4.0.0",
          findings: [
            finding(ADD_ROW_OUT, ["currency"], "field_removed", "removed"),
          ],
        }),
      ),
    });
  });
});

describe("koopla test: passing states (§4)", () => {
  it("no-change", async () => {
    await state("no-change", {
      manifest: manifest("3.0.2"),
      check: checked(contractCheck("3.0.2", { publish: "unchanged" })),
    });
  });

  it("safe-only: safe changes and an added action", async () => {
    await state("safe-only", {
      check: checked(
        contractCheck("3.1.0", {
          findings: [
            finding(
              "/actions/add_row/input",
              ["note"],
              "required_removed",
              "no longer required",
            ),
            finding("/actions/export_csv", [], "action_added", "added"),
            finding(SYNC_OUT, ["at"], "field_added", "added"),
            finding(SYNC_OUT, ["by"], "field_added", "added"),
          ],
        }),
      ),
      manifest: manifest("3.1.0", {
        ...BUDGET_ACTIONS,
        export_csv: { input: object({}), output: object({ url: STRING }) },
      }),
    });
  });

  it("safe-in-broken-part: a safe finding beside a breaking one", async () => {
    await state("safe-in-broken-part", {
      check: checked(
        contractCheck("3.1.0", {
          nextVersion: "4.0.0",
          findings: [
            finding(ADD_ROW_IN, ["amount"], "type_changed", "number → string", {
              "invoice-to-budget": ["amount"],
            }),
            finding(ADD_ROW_IN, ["note"], "field_added", "added"),
          ],
          rules: [INVOICE],
        }),
      ),
    });
  });

  it("unused-breaking: W-MAJOR-VERSION-NEEDED", async () => {
    await state("unused-breaking", {
      check: checked(
        contractCheck("3.1.0", {
          nextVersion: "4.0.0",
          findings: [
            finding(ADD_ROW_OUT, ["currency"], "field_removed", "removed"),
          ],
        }),
      ),
    });
  });

  it("unused-breaking-major-bumped: no warning, a green summary", async () => {
    await state("unused-breaking-major-bumped", {
      manifest: manifest("4.0.0"),
      check: checked(
        contractCheck("4.0.0", {
          findings: [
            finding(ADD_ROW_OUT, ["currency"], "field_removed", "removed"),
          ],
        }),
      ),
    });
  });

  it("actions-and-events: a payload change and a removed event", async () => {
    await state("actions-and-events", {
      manifest: manifest(
        "3.1.0",
        { add_row: BUDGET_ACTIONS["add_row"] ?? {} },
        {
          "row.added": {
            payload: object({ total: { type: ["string", "null"] } }),
          },
        },
      ),
      check: checked(
        contractCheck("3.1.0", {
          nextVersion: "4.0.0",
          findings: [
            finding(
              "/events/row.added/payload",
              ["total"],
              "type_changed",
              "number → string | null",
              {
                "budget-to-ledger": ["amount"],
              },
            ),
            finding("/events/row.deleted", [], "event_removed", "removed", {
              "purge-ledger": [],
            }),
          ],
          rules: [
            {
              rule: "budget-to-ledger",
              on: "budget.row.added",
              call: "ledger.add_entry",
              map: { amount: "$.total" },
            },
            {
              rule: "purge-ledger",
              on: "budget.row.deleted",
              call: "ledger.clear_month",
              map: {},
            },
          ],
        }),
      ),
    });
  });
});

describe("koopla test: long and odd data (§5, §9)", () => {
  it("large-manifest: parts that match collapse into one line", async () => {
    const others = Object.fromEntries(
      Array.from({ length: 22 }, (_, i) => [
        `task_${String(i + 1).padStart(2, "0")}`,
        {
          input: object({ id: STRING }),
          output: object({ ok: { type: "boolean" } }),
        },
      ]),
    );
    await state("large-manifest", {
      manifest: manifest("3.1.0", {
        add_row: BUDGET_ACTIONS["add_row"] ?? {},
        export_csv: {
          input: object({}),
          output: object({ url: STRING, size: INTEGER }),
        },
        ...others,
      }),
      check: checked(
        contractCheck("3.1.0", {
          using: 6,
          nextVersion: "4.0.0",
          findings: [
            finding(ADD_ROW_IN, ["amount"], "type_changed", "number → string", {
              "invoice-to-budget": ["amount"],
            }),
            finding("/actions/close_month", [], "action_removed", "removed"),
            finding(
              "/actions/export_csv/output",
              ["size"],
              "field_added",
              "added",
            ),
          ],
          rules: [INVOICE],
        }),
      ),
    });
  });

  it("too-large: a part too large to compare is one breaking change", async () => {
    await state("too-large", {
      check: checked(
        contractCheck("3.1.0", {
          nextVersion: "4.0.0",
          findings: [
            finding(
              ADD_ROW_IN,
              [],
              "schema_changed",
              "too large to compare node by node",
              {
                "invoice-to-budget": [],
              },
            ),
          ],
          rules: [{ ...INVOICE, map: {} }],
        }),
      ),
    });
  });

  it("several-entries: a rule uses one change through two map entries", async () => {
    await state("several-entries", {
      check: checked(
        contractCheck("3.1.0", {
          nextVersion: "4.0.0",
          findings: [
            finding(ADD_ROW_IN, ["amount"], "type_changed", "number → string", {
              "invoice-to-budget": ["amount", "note"],
            }),
          ],
          rules: [
            {
              ...INVOICE,
              map: { amount: "$.total", note: "$.total" },
            },
          ],
        }),
      ),
    });
  });

  it("long-expression: wraps under the use column, whitespace as one space", async () => {
    await state("long-expression", {
      check: checked(
        contractCheck("3.1.0", {
          nextVersion: "4.0.0",
          findings: [
            finding(ADD_ROW_IN, ["note"], "type_changed", "string → object", {
              "invoice-to-budget": ["note"],
            }),
          ],
          rules: [
            {
              ...INVOICE,
              map: {
                note: "concat($.customer.first_name, ' ',\n    $.customer.last_name, ' paid invoice ', $.invoice.number, ' on ', $.paid_at)",
              },
            },
          ],
        }),
      ),
    });
  });

  it("odd-field-names: dots, spaces, quotes and wide characters", async () => {
    await state("odd-field-names", {
      manifest: manifest("3.1.0", {
        add_row: {
          input: object({
            "unit.price": NUMBER,
            "line items": NUMBER,
            'say "hi"': STRING,
            金额: STRING,
          }),
          output: object({ id: STRING }),
        },
      }),
      check: checked(
        contractCheck("3.1.0", {
          nextVersion: "4.0.0",
          findings: [
            finding(
              ADD_ROW_IN,
              ["line items"],
              "type_changed",
              "integer → number",
            ),
            finding(ADD_ROW_IN, ['say "hi"'], "field_added", "added"),
            finding(
              ADD_ROW_IN,
              ["unit.price"],
              "type_changed",
              "string → number",
              {
                "invoice-to-budget": ["unit.price"],
              },
            ),
            finding(ADD_ROW_IN, ["金额"], "type_changed", "number → string"),
          ],
          rules: [{ ...INVOICE, map: { "unit.price": "$.lines[0].price" } }],
        }),
      ),
    });
  });

  it("long-id: names and rule ids over 32 cells keep a gap of their own", async () => {
    const name = "reconcile_quarterly_bank_statement_rows";
    const rule = "quarterly-bank-statements-to-budget-reconciliation";
    await state("long-id", {
      manifest: manifest("3.1.0", {
        [name]: { input: object({ amount: STRING }), output: object({}) },
      }),
      check: checked(
        contractCheck("3.1.0", {
          nextVersion: "4.0.0",
          findings: [
            finding(
              `/actions/${name}/input`,
              ["amount"],
              "type_changed",
              "number → string",
              {
                [rule]: ["amount"],
              },
            ),
          ],
          rules: [
            {
              rule,
              on: "bank.statement.imported",
              call: `budget.${name}`,
              map: { amount: "$.amount" },
            },
          ],
        }),
      ),
    });
  });

  it("plain-http: W-PLAIN-HTTP names the CI token", async () => {
    await state("plain-http", {
      url: "http://hub.lan:7400",
      env: { ...ENV, KOOPLA_HUB: "http://hub.lan:7400" },
      check: checked(contractCheck("3.0.2", { publish: "unchanged" })),
      manifest: manifest("3.0.2"),
    });
  });

  it("hub-name-injection: a hub name with escape sequences is cleaned", async () => {
    await state("hub-name-injection", {
      manifest: manifest("3.0.2"),
      check: checked(
        contractCheck("3.0.2", {
          publish: "unchanged",
          hub: {
            name: "hub\u001b[31m.local\u001b]8;;https://evil.example\u0007",
          },
        }),
      ),
    });
  });
});

describe("koopla test: errors (§6)", () => {
  it("unreachable-in-ci: KOOPLA_HUB isn't set, so test tried localhost", async () => {
    await state("unreachable-in-ci", {
      env: { ...ENV, CI: "true" },
      check: { fail: "refused" },
    });
  });

  it("hub-unreachable: on a laptop, pair's tries", async () => {
    await state("hub-unreachable", { check: { fail: "refused" } });
  });

  it("hub-timeout: run it again", async () => {
    await state("hub-timeout", { check: { fail: "timeout" } });
  });

  it("not-a-hub: an answer no hub gives", async () => {
    await state("not-a-hub", {
      check: { status: 404, body: "<html>Not found</html>" },
    });
  });

  it("hub-error: the hub couldn't check koopla.json", async () => {
    await state("hub-error", {
      check: {
        status: 500,
        body: problem(500, "internal", "The store is read-only."),
      },
    });
  });

  it("token-missing", async () => {
    await state("token-missing", { env: { npm_command: "exec" } });
  });

  it("token-operator: the operator token in .env.local", async () => {
    await state("token-operator", {
      env: { npm_command: "exec" },
      envFile: `KOOPLA_TOKEN=kpl_op_${"a1".repeat(32)}\n`,
    });
  });

  it("token-other: something that isn't a Koopla token", async () => {
    await state("token-other", {
      env: { npm_command: "exec", KOOPLA_TOKEN: "ghp_0123456789abcdef" },
    });
  });

  it("token-refused-ci: 401 for a CI token", async () => {
    await state("token-refused-ci", {
      check: {
        status: 401,
        body: problem(401, "unauthenticated", "The token was revoked."),
      },
    });
  });

  it("token-refused-app: 401 for the app token in .env.local", async () => {
    await state("token-refused-app", {
      env: { npm_command: "exec" },
      envFile: `KOOPLA_TOKEN=${SECRET}\n`,
      check: {
        status: 401,
        body: problem(401, "unauthenticated", "The token was revoked."),
      },
    });
  });

  it("token-other-app: 403 with app", async () => {
    await state("token-other-app", {
      check: {
        status: 403,
        body: problem(403, "forbidden", "The token is for invoicer.", {
          app: "invoicer",
        }),
      },
    });
  });

  it("scope-missing: 403 with scope", async () => {
    await state("scope-missing", {
      env: { npm_command: "exec" },
      envFile: `KOOPLA_TOKEN=${SECRET}\n`,
      check: {
        status: 403,
        body: problem(403, "forbidden", "The token lacks contracts:check.", {
          scope: "contracts:check",
        }),
      },
    });
  });

  it("manifest-missing", async () => {
    await state("manifest-missing", { manifest: null });
  });

  it("manifest-yaml", async () => {
    await state("manifest-yaml", { manifest: null, yaml: true });
  });

  it("manifest-invalid: nothing is sent", async () => {
    await state("manifest-invalid", {
      manifest: { koopla: "0.1", app: "budget", version: "three" },
    });
  });

  it("manifest-refused: the hub's manifest_invalid", async () => {
    await state("manifest-refused", {
      check: {
        status: 422,
        body: problem(422, "manifest_invalid", "The manifest is invalid.", {
          problems: [
            {
              code: "schema",
              at: "/actions/add_row/input",
              message: "must be an object schema",
            },
          ],
        }),
      },
    });
  });

  it("bad-hub: --hub isn't an address", async () => {
    await state("bad-hub", { argv: ["--hub", "ftp://hub.local"] });
  });

  it("bad-format: test has no format xml", async () => {
    await state("bad-format", { argv: ["--format", "xml"] });
  });

  it("format-and-json: --format github with --json", async () => {
    await snapshot(
      "commands/test.format-and-json",
      ["test", "--format", "github", "--json"],
      invocation({}),
      ["pretty"],
    );
  });

  it("is never sent a probe, and never prints a token", async () => {
    for (const mode of MODES) {
      const { host } = await capture(
        ["test"],
        mode,
        invocation({
          env: {
            npm_command: "exec",
            KOOPLA_TOKEN: `kpl_op_${"a1".repeat(32)}`,
          },
        }),
      );
      expect(host.text("stdout") + host.text("stderr")).not.toContain("a1a1");
    }
    const hub = scriptedHub({ [`${LOCAL}/api/v1/hub`]: HUB });
    await capture(["test"], "piped", {
      ...invocation({}),
      fetch: () => hub.fetch,
    });
    expect(hub.requests.map((r) => r.url)).toEqual([`${LOCAL}${CHECK}`]);
  });

  it("help", async () => {
    await snapshot(
      "commands/test.help",
      ["test", "--help"],
      invocation({}),
      MODES,
    );
  });

  it("is in koopla --help, under Contracts (spec §8)", async () => {
    const { host } = await capture(["--help"], "piped", { commands });
    expect(host.text("stdout")).toMatch(
      /\n {2}Contracts\n {4}test {13}Check this app against its live contract\n/u,
    );
  });
});

/** The add_row input type in the budget fixture's src/rows.ts. */
const ADD_ROW_TYPE =
  "typed<{ amount: string; category: Category; note?: string }>()";

/**
 * The budget fixture after koopla init --yes, so koopla.json matches its
 * code. An SDK-only app needs a koopla.json to start from: a first run asks
 * for a framework (ADR-0014 §2). before changes the code first, as if
 * koopla.json had been written from an older version of it.
 */
async function budget(
  version: string,
  before?: (app: string) => void,
): Promise<string> {
  const app = copyApp("budget");
  editPackage(app, (pkg) => {
    pkg["version"] = version;
  });
  write(
    app,
    "koopla.json",
    `${JSON.stringify({ ...manifest(version, {}), events: {} }, null, 2)}\n`,
  );
  const code = read(app, "src/rows.ts");
  before?.(app);
  expect(await runInit(app, ["--yes", "--no-install"])).toBe(0);
  write(app, "src/rows.ts", code);
  return app;
}

/** Adds a shared schema to koopla.json that nothing uses. */
function unusedSchema(app: string, name: string): void {
  const document = JSON.parse(read(app, "koopla.json")) as {
    schemas: Record<string, unknown>;
  };
  document.schemas[name] = { type: "object", properties: {} };
  write(app, "koopla.json", `${JSON.stringify(document, null, 2)}\n`);
}

/** The event the code declares after koopla.json was written (§10.6). */
const EVENTS_TS = [
  'import { app } from "./koopla.js";',
  'import { typed } from "./typed.js";',
  "",
  "/** A row was archived at the end of its month. */",
  'export const archived = app.event("row.archived", typed<{ id: string }>());',
  "",
].join("\n");

/** A folder with a package.json and no actions or events, and koopla.json. */
function noActions(): string {
  const dir = tempDir();
  write(dir, "package.json", '{ "name": "budget", "version": "3.0.2" }\n');
  write(dir, "index.js", "export const rows = [];\n");
  write(dir, "koopla.json", `${JSON.stringify(manifest("3.0.2"), null, 2)}\n`);
  return dir;
}

const NO_CHANGE = checked(contractCheck("3.0.2", { publish: "unchanged" }));

// Each drift state scans a copy of the app with TypeScript once per mode,
// which takes 4 to 5 s on a CI runner: the same limit as init's and drift's.
describe("koopla test: drift, koopla.json behind the code (spec §10)", () => {
  let current: string;
  let behind: string;
  let behindFailing: string;
  let behindMany: string;

  beforeAll(async () => {
    current = await budget("3.1.0");
    // §10.6: add_row took a number and no note, and row.archived is new.
    behind = await budget("3.0.2", (app) => {
      edit(
        app,
        "src/rows.ts",
        ADD_ROW_TYPE,
        "typed<{ amount: number; category: Category }>()",
      );
    });
    write(behind, "src/events.ts", EVENTS_TS);
    // §10.7: the board's contract, and Category gained icon.
    behindFailing = copyApp(current);
    edit(
      behindFailing,
      "src/rows.ts",
      "  name: string;\n",
      "  name: string;\n  icon?: string;\n",
    );
    // Five details on add_row, and a schema nothing uses.
    behindMany = copyApp(current);
    edit(
      behindMany,
      "src/rows.ts",
      ADD_ROW_TYPE,
      "typed<{ amount: number; category: Category; note?: string; currency: string; memo?: string; paidAt: string; tags: string[] }>()",
    );
    unusedSchema(behindMany, "Tag");
  }, 120_000);

  it("drift-current: the board's failing contract, koopla.json up to date", async () => {
    await state("drift-current", { app: () => copyApp(current) });
  });

  it("drift-behind: a passing contract hides a change (§10.6)", async () => {
    await state("drift-behind", {
      app: () => copyApp(behind),
      check: NO_CHANGE,
    });
  });

  it("drift-behind-failing: the board's failing contract, one schema behind (§10.7)", async () => {
    await state("drift-behind-failing", { app: () => copyApp(behindFailing) });
  });

  it("drift-behind-many: +3 more, and a schema nothing uses", async () => {
    await state("drift-behind-many", {
      app: () => copyApp(behindMany),
      check: checked(contractCheck("3.1.0", { publish: "unchanged" })),
    });
  });

  it("drift-skipped-no-project: koopla.json and no package.json", async () => {
    await state("drift-skipped-no-project", {
      manifest: manifest("3.0.2"),
      check: NO_CHANGE,
    });
  });

  it("drift-skipped-not-installed: the dependencies aren't installed", async () => {
    await state("drift-skipped-not-installed", {
      app: () => {
        const app = copyApp(current);
        remove(app, "node_modules");
        return app;
      },
      check: checked(contractCheck("3.1.0", { publish: "unchanged" })),
    });
  });

  it("drift-skipped-nothing-found: init finds no actions or events", async () => {
    await state("drift-skipped-nothing-found", {
      app: noActions,
      check: NO_CHANGE,
    });
  });

  it("drift-skipped-scan-failed: the scan throws, and the run goes on", async () => {
    scan.fails = "Unexpected token (3:14)";
    try {
      await state("drift-skipped-scan-failed", {
        app: () => {
          const dir = noActions();
          write(
            dir,
            "package.json",
            '{ "name": "budget", "version": "3.0.2" }\n',
          );
          return dir;
        },
        check: NO_CHANGE,
      });
    } finally {
      scan.fails = undefined;
    }
  });

  it("github drift-behind: one warning per change, after the contract's (§10.8)", async () => {
    const stdout = await github("drift-behind", {
      app: () => {
        const app = copyApp(behind);
        unusedSchema(app, "Tag");
        return app;
      },
      check: NO_CHANGE,
    });
    const warnings = stdout
      .split("\n")
      .filter((line) => line.startsWith("::warning "));
    expect(warnings).toHaveLength(3);
  });

  it("re-running koopla init clears it", async () => {
    const app = copyApp(behind);
    const json = async (): Promise<{ drift: { status: string } }> => {
      const { host } = await capture(["test", "--json"], "json", {
        ...invocation({ check: NO_CHANGE }),
        cwd: () => app,
      });
      return JSON.parse(host.text("stdout")) as { drift: { status: string } };
    };
    expect((await json()).drift.status).toBe("behind");
    expect(await runInit(app, ["--yes", "--no-install"])).toBe(0);
    expect((await json()).drift.status).toBe("current");
  });
}, 60_000);

describe("koopla test --format github (§7)", () => {
  it("failing: the run between the stop and resume commands, then the annotations", async () => {
    const stdout = await github("failing");
    const lines = stdout.trimEnd().split("\n");
    expect(lines[0]).toBe(`::stop-commands::${RANDOM_TOKEN}`);
    expect(lines).toContain(`::${RANDOM_TOKEN}::`);
  });

  it("annotates koopla.json's path from GITHUB_WORKSPACE", async () => {
    const { host } = await capture(["test", "--format", "github"], "piped", {
      ...invocation({}),
      env: { ...ENV, GITHUB_WORKSPACE: realpathSync(tmpdir()) },
    });
    const files = host
      .text("stdout")
      .split("\n")
      .filter((line) => line.startsWith("::error file="))
      .map((line) => /file=([^,]+),/u.exec(line)?.[1]);
    expect(files.length).toBeGreaterThan(0);
    for (const file of files)
      expect(file).toMatch(/^koopla-init-[^/]+\/koopla\.json$/u);
  });

  it("version-conflict", async () => {
    await github("version-conflict", {
      manifest: manifest("3.0.2"),
      check: checked(
        contractCheck("3.0.2", {
          publish: "conflict",
          findings: [finding(ADD_ROW_OUT, ["created"], "field_added", "added")],
        }),
      ),
    });
  });

  it("unused-breaking", async () => {
    await github("unused-breaking", {
      check: checked(
        contractCheck("3.1.0", {
          nextVersion: "4.0.0",
          findings: [
            finding(ADD_ROW_OUT, ["currency"], "field_removed", "removed"),
          ],
        }),
      ),
    });
  });

  it("token-missing", async () => {
    await github("token-missing", { env: { npm_command: "exec" } });
  });

  it("data-injection: workflow commands in the data stay data", async () => {
    const field = "::error::x";
    const stdout = await github("data-injection", {
      manifest: manifest("3.1.0", {
        add_row: {
          input: object({ [field]: STRING }),
          output: object({}),
        },
      }),
      check: checked(
        contractCheck("3.1.0", {
          nextVersion: "4.0.0",
          findings: [
            finding(ADD_ROW_IN, [field], "type_changed", "number → string", {
              "invoice-to-budget": [field],
            }),
          ],
          rules: [
            {
              ...INVOICE,
              map: { [field]: "$.note\n::warning file=x::owned" },
            },
          ],
        }),
      ),
    });
    const [, ...after] = stdout.split(`::${RANDOM_TOKEN}::\n`);
    const commands = after.join("").trimEnd().split("\n");
    for (const line of commands) expect(line).toMatch(/^::(error|warning) /u);
    expect(commands).toHaveLength(2);
  });
});

// BORG-408's "done when", end to end on real processes (ADR-0022 §12): the
// invoicer ships 2.0.0 without currency, which the quickstart rule sets. The
// hub pauses the rule and holds the shop's events, and once the rule is
// fixed and applied they run, each once.
import { cp, mkdir, readFile, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { EventDetail } from "@koopla/spec/types";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  apps,
  invoices,
  pairApp,
  startApp,
  untilReady,
  type AppName,
} from "../src/apps.ts";
import type { Child } from "../src/child.ts";
import { koopla } from "../src/cli.ts";
import { Hub } from "../src/hub.ts";
import { examples } from "../src/paths.ts";
import { freePort } from "../src/ports.ts";
import { Run } from "../src/run.ts";
import { until } from "../src/wait.ts";

const RULE = "invoice-on-order";
/** Two of the shop's unpaid test orders (examples/shop/AGENTS.md). */
const ORDERS = ["ord_1001", "ord_1002"] as const;

const pauseMs = 15_000;
const deliveryMs = 15_000;

/** What the invoicer's 2.0.0 drops from create_invoice's input. */
const currencyLine = "  currency: z.string().regex(/^[A-Z]{3}$/),\n";

interface Schema {
  properties: Record<string, unknown>;
  required: string[];
}

/** Takes currency out of a schema's properties and required. */
function dropCurrency(schema: Schema): void {
  delete schema.properties["currency"];
  schema.required = schema.required.filter((name) => name !== "currency");
}

/**
 * Writes the invoicer at 2.0.0 into dir: a copy of examples/invoicer whose
 * code and koopla.json no longer have currency, as its developer would ship
 * it. It runs on the example's node_modules.
 */
async function invoicerWithoutCurrency(dir: string): Promise<void> {
  const from = join(examples, "invoicer");
  await mkdir(dir);
  await cp(join(from, "src"), join(dir, "src"), { recursive: true });
  await cp(join(from, "package.json"), join(dir, "package.json"));
  await symlink(join(from, "node_modules"), join(dir, "node_modules"));

  const code = join(dir, "src/invoices.ts");
  const source = await readFile(code, "utf8");
  if (!source.includes(currencyLine)) {
    throw new Error(
      "examples/invoicer/src/invoices.ts no longer declares currency as this test expects (examples/invoicer/AGENTS.md).",
    );
  }
  await writeFile(code, source.replace(currencyLine, ""));

  const manifest = JSON.parse(
    await readFile(join(from, "koopla.json"), "utf8"),
  ) as {
    version: string;
    actions: { create_invoice: { input: Schema } };
    schemas: { Invoice: Schema };
  };
  manifest.version = "2.0.0";
  dropCurrency(manifest.actions.create_invoice.input);
  dropCurrency(manifest.schemas.Invoice);
  await writeFile(
    join(dir, "koopla.json"),
    `${JSON.stringify(manifest, null, 2)}\n`,
  );
}

describe("a breaking change pauses the rule until it is fixed", () => {
  let run: Run;
  let hub: Hub;
  let broken = false;
  const base = {} as Record<AppName, string>;
  const tokens = {} as Record<AppName, string>;
  const running = {} as Record<AppName, Child>;
  const events: string[] = [];

  beforeAll(async () => {
    run = await Run.create();
    for (const app of apps) {
      base[app] = `http://127.0.0.1:${String(await freePort())}`;
    }
  });

  afterAll(async () => {
    await run.close();
  });

  beforeEach(({ skip, onTestFailed }) => {
    if (broken) skip();
    run.beginStep();
    onTestFailed(() => {
      broken = true;
      console.error(run.report());
    });
  });

  it("1. runs the quickstart: the hub, both apps paired and the rule applied", async () => {
    hub = await Hub.start(run.dir);
    run.track(hub.child);
    for (const app of apps) {
      const code = await hub.createPairingCode();
      const { pair, token } = await pairApp(run, hub, app, base[app], code);
      expect(pair.result).toMatchObject({ ok: true, app });
      tokens[app] = token;
    }

    const apply = run.cli(
      await koopla(["rules", "apply", "../rules", "--hub", hub.url, "--yes"], {
        cwd: join(examples, "shop"),
        env: { KOOPLA_OPERATOR_TOKEN: hub.operatorToken },
      }),
    );
    expect(apply.result).toMatchObject({ ok: true, applied: true });

    running.shop = run.track(
      startApp({
        app: "shop",
        cwd: join(examples, "shop"),
        command: ["pnpm", "start"],
        base: base.shop,
        hub,
        token: tokens.shop,
      }),
    );
    expect(await untilReady("shop", base.shop, running.shop)).toBe(200);
  });

  it("2. the invoicer ships 2.0.0 without currency, and the hub pauses the rule", async () => {
    const dir = join(run.dir, "invoicer-2.0.0");
    await invoicerWithoutCurrency(dir);
    // Its start publishes koopla.json, as every start of the SDK does.
    running.invoicer = run.track(
      startApp({
        app: "invoicer",
        cwd: dir,
        command: [process.execPath, "src/server.ts"],
        base: base.invoicer,
        hub,
        token: tokens.invoicer,
      }),
    );
    expect(await untilReady("invoicer", base.invoicer, running.invoicer)).toBe(
      200,
    );

    const state = await until(
      "pause the rule",
      pauseMs,
      async () => {
        const { rules } = await hub.ruleStates();
        const rule = rules.find((r) => r.rule === RULE);
        return rule?.state === "paused"
          ? { done: true, value: rule }
          : { done: false, seen: `the rule is ${String(rule?.state)}` };
      },
      [hub.child, running.invoicer],
    );
    expect(state.pauses).toMatchObject([
      {
        cause: "contract",
        app: "invoicer",
        good: "1.2.0",
        broken: "2.0.0",
        findings: [
          {
            code: "field_removed",
            effect: "breaking",
            at: "/actions/create_invoice/input",
            path: ["currency"],
          },
        ],
        by: null,
      },
    ]);
  });

  it("3. two orders are paid, and their deliveries wait, with no call made", async () => {
    for (const order of ORDERS) {
      const res = await fetch(`${base.shop}/orders/${order}/pay`, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: "",
        redirect: "manual",
      });
      expect(res.status).toBe(303);
      const location = new URL(res.headers.get("Location") ?? "", base.shop);
      events.push(location.searchParams.get("event") ?? "");
    }

    for (const id of events) {
      const detail = await hub.event(id);
      expect(detail).toMatchObject<Partial<EventDetail>>({ status: "paused" });
      expect(detail.deliveries).toMatchObject([
        { rule: RULE, state: "paused", attempts: 0, calls: [] },
      ]);
      // Not mapped yet: it runs with the rule as it is when it resumes.
      expect(detail.deliveries[0]).not.toHaveProperty("input");
    }
    expect(await invoices(base.invoicer)).toEqual([]);
    const { rules } = await hub.ruleStates();
    expect(rules).toMatchObject([{ rule: RULE, held: 2 }]);
  });

  it("4. koopla rules apply without the currency entry resumes the rule, and both invoices are created once", async () => {
    const rules = join(run.dir, "rules");
    await cp(join(examples, "rules"), rules, { recursive: true });
    const file = join(rules, `${RULE}.yaml`);
    const yaml = await readFile(file, "utf8");
    expect(yaml).toContain("  currency: $.currency\n");
    await writeFile(file, yaml.replace("  currency: $.currency\n", ""));

    const apply = run.cli(
      await koopla(["rules", "apply", rules, "--hub", hub.url, "--yes"], {
        cwd: join(examples, "shop"),
        env: { KOOPLA_OPERATOR_TOKEN: hub.operatorToken },
      }),
    );
    expect(apply.result).toMatchObject({
      ok: true,
      applied: true,
      rules: [{ rule: RULE, change: "changed", resumes: true, held: 2 }],
    });

    const details = await until(
      "run the held events",
      deliveryMs,
      async () => {
        const details = await Promise.all(events.map((id) => hub.event(id)));
        const states = details.map((d) => d.deliveries[0]?.state);
        return states.every((s) => s === "delivered")
          ? { done: true, value: details }
          : { done: false, seen: `deliveries ${states.join(", ")}` };
      },
      [hub.child, running.shop, running.invoicer],
    );

    const created = await invoices(base.invoicer);
    expect(created).toHaveLength(2);
    for (const detail of details) {
      const payload = detail.payload as {
        customer: { email: string };
        total: number;
      };
      const [delivery] = detail.deliveries;
      // The new map, run at release: no currency.
      expect(delivery?.input).toEqual({
        billTo: payload.customer.email,
        amount: payload.total,
      });
      expect(delivery?.calls).toHaveLength(1);
      expect(
        created.filter((i) => i.billTo === payload.customer.email),
      ).toEqual([
        {
          id: expect.stringMatching(/^inv_/) as string,
          status: "open",
          billTo: payload.customer.email,
          amount: payload.total,
        },
      ]);
    }

    // The pause and the resume are in the audit log (ADR-0022 §9).
    const { entries } = await hub.audit("?kind=rule");
    expect(entries.map((e) => e.action)).toEqual([
      "rule.resumed",
      "rule.applied",
      "rule.paused",
      "rule.applied",
    ]);
    expect(entries[0]).toMatchObject({
      actor: "operator",
      detail: { rules: [RULE], cause: "changed", released: 2 },
    });
  });
});

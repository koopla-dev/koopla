// The quickstart in examples/README.md, end to end, on real processes: the
// hub, the koopla CLI, the shop and the invoicer (ADR-0018 §4). Each step
// names the README step it stands for. A PR that changes one changes the
// other.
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

/** The shop's first test order (examples/shop/AGENTS.md). */
const FIRST_ORDER = "ord_1001";
/** The order step 8 pays while the invoicer is stopped. */
const SECOND_ORDER = "ord_1002";
const RULE = "invoice-on-order";
/** The Invoice interface in examples/invoicer/src/invoices.ts. */
const invoiceLine = "export interface Invoice {\n";

const deliveryMs = 15_000;

describe("the quickstart", () => {
  let run: Run;
  let hub: Hub;
  let broken = false;
  const codes = {} as Record<AppName, string>;
  const base = {} as Record<AppName, string>;
  const tokens = {} as Record<AppName, string>;
  const running = {} as Record<AppName, Child>;
  let event = "";

  beforeAll(async () => {
    run = await Run.create();
    for (const app of apps) {
      base[app] = `http://127.0.0.1:${String(await freePort())}`;
    }
  });

  afterAll(async () => {
    await run.close();
  });

  // A step runs only when every step before it passed. When one fails, the
  // log gets the last lines of each process and the step's CLI result.
  beforeEach(({ skip, onTestFailed }) => {
    if (broken) skip();
    run.beginStep();
    onTestFailed(() => {
      broken = true;
      console.error(run.report());
    });
  });

  it("0. (koopla init) each committed koopla.json is what init writes from the code", async () => {
    for (const app of apps) {
      const init = run.cli(
        await koopla(["init", "--dry-run", "--yes"], {
          cwd: join(examples, app),
        }),
      );

      expect(init.result).toMatchObject({ ok: true, app, changes: [] });
    }
  });

  it("1. runs the hub", async () => {
    hub = await Hub.start(run.dir);
    run.track(hub.child);

    expect(hub.operatorToken).toMatch(/^kpl_op_/);
  });

  it("2. creates a pairing code for each app", async () => {
    for (const app of apps) {
      codes[app] = await hub.createPairingCode();
    }

    expect(Object.values(codes)).toEqual([
      expect.stringMatching(/^KPL-/),
      expect.stringMatching(/^KPL-/),
    ]);
  });

  it("3. pairs each app", async () => {
    for (const app of apps) {
      const { pair, token } = await pairApp(
        run,
        hub,
        app,
        base[app],
        codes[app],
      );

      expect(pair.result).toMatchObject({ ok: true, app });
      expect(token).toMatch(/^kpl_live_/);
      tokens[app] = token;
    }
  });

  it("4. applies the rule", async () => {
    const apply = run.cli(
      await koopla(["rules", "apply", "../rules", "--hub", hub.url, "--yes"], {
        cwd: join(examples, "shop"),
        env: { KOOPLA_OPERATOR_TOKEN: hub.operatorToken },
      }),
    );

    expect(apply.result).toMatchObject({
      ok: true,
      applied: true,
      rules: [
        {
          rule: RULE,
          change: "added",
          from: "shop@2.4.1",
          to: "invoicer@1.2.0",
        },
      ],
    });
    // The apply's audit entry (ADR-0017 §7, ADR-0019 §2).
    const { entries } = await hub.audit("?kind=rule");
    expect(entries[0]).toMatchObject({
      actor: "operator",
      action: "rule.applied",
      apps: ["invoicer", "shop"],
      detail: { added: [RULE], changed: [], removed: [] },
    });
  });

  it("5. starts both apps", async () => {
    for (const app of apps) {
      running[app] = run.track(
        startApp({
          app,
          cwd: join(examples, app),
          command: ["pnpm", "start"],
          base: base[app],
          hub,
          token: tokens[app],
        }),
      );
    }

    for (const app of apps) {
      expect(await untilReady(app, base[app], running[app])).toBe(200);
    }
  });

  /** Pays an order in the shop and returns the event it published. */
  async function pay(order: string): Promise<string> {
    const res = await fetch(`${base.shop}/orders/${order}/pay`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: "",
      redirect: "manual",
    });

    expect(res.status).toBe(303);
    const location = new URL(res.headers.get("Location") ?? "", base.shop);
    expect(location.pathname).toBe("/");
    expect(location.searchParams.get("paid")).toBe(order);
    const paid = location.searchParams.get("event") ?? "";
    expect(paid).toMatch(/^evt_/);
    return paid;
  }

  it("6. pays a test order", async () => {
    event = await pay(FIRST_ORDER);
  });

  it("7. watches it run: the invoicer bills the customer", async () => {
    const { invoice, detail } = await until(
      "watch it run",
      deliveryMs,
      async () => {
        const created = await invoices(base.invoicer);
        const detail = await hub.event(event);
        const delivery = detail.deliveries.find((d) => d.rule === RULE);
        const invoice = created[0];
        if (invoice === undefined || delivery?.state !== "delivered") {
          return {
            done: false,
            seen: `${String(created.length)} invoices; event ${detail.status}, delivery ${String(delivery?.state)}`,
          };
        }
        return { done: true, value: { invoice, detail } };
      },
      [hub.child, running.shop, running.invoicer],
    );

    const payload = detail.payload as {
      customer: { email: string };
      total: number;
      currency: string;
    };
    expect(invoice).toEqual({
      id: expect.stringMatching(/^inv_/) as string,
      status: "open",
      billTo: payload.customer.email,
      amount: payload.total,
      currency: payload.currency,
    });

    // The hub's record of the event, which the Events page shows.
    expect(detail).toMatchObject<Partial<EventDetail>>({
      id: event,
      app: "shop",
      event: "order.paid",
      valid: true,
      status: "delivered",
    });
    expect(detail.deliveries).toHaveLength(1);
    const [delivery] = detail.deliveries;
    expect(delivery).toMatchObject({
      rule: RULE,
      app: "invoicer",
      action: "create_invoice",
      state: "delivered",
      input: {
        billTo: payload.customer.email,
        amount: payload.total,
        currency: payload.currency,
      },
    });
    // The invoicer's JSON-RPC answer, as the hub recorded it.
    expect(delivery?.calls[0]).toMatchObject({
      attempt: 1,
      outcome: "ok",
      response: { jsonrpc: "2.0", id: delivery?.call, result: invoice },
    });
    // Exactly one invoice: the order sent one event, and the call wasn't
    // repeated.
    expect(await invoices(base.invoicer)).toEqual([invoice]);
  });

  it("8. (koopla replay) a call failed by a stopped invoicer succeeds on replay", async () => {
    // With the example's 5 attempts, a stopped app's call is held until it
    // comes back and never fails (ADR-0024 §12). The rule with 1 goes in the
    // run's folder, so examples/rules/ doesn't change.
    const rules = join(run.dir, "rules");
    await mkdir(rules);
    const yaml = await readFile(
      join(examples, "rules", `${RULE}.yaml`),
      "utf8",
    );
    expect(yaml).toContain("attempts: 5");
    await writeFile(
      join(rules, `${RULE}.yaml`),
      yaml.replace("attempts: 5", "attempts: 1"),
    );
    const apply = run.cli(
      await koopla(["rules", "apply", rules, "--hub", hub.url, "--yes"], {
        cwd: run.dir,
        env: { KOOPLA_OPERATOR_TOKEN: hub.operatorToken },
      }),
    );
    expect(apply.result).toMatchObject({
      ok: true,
      applied: true,
      rules: [{ rule: RULE, change: "changed" }],
    });

    await running.invoicer.stop();
    const failed = await pay(SECOND_ORDER);
    const before = await until(
      "the call to the stopped invoicer fails",
      deliveryMs,
      async () => {
        const detail = await hub.event(failed);
        const delivery = detail.deliveries.find((d) => d.rule === RULE);
        return delivery?.state === "failed"
          ? { done: true, value: delivery }
          : { done: false, seen: `delivery ${String(delivery?.state)}` };
      },
      [hub.child, running.shop],
    );
    expect(before).toMatchObject({
      reason: "attempts_exhausted",
      attempts: 1,
      replay: null,
    });

    running.invoicer = run.track(
      startApp({
        app: "invoicer",
        cwd: join(examples, "invoicer"),
        command: ["pnpm", "start"],
        base: base.invoicer,
        hub,
        token: tokens.invoicer,
      }),
    );
    expect(await untilReady("invoicer", base.invoicer, running.invoicer)).toBe(
      200,
    );
    const replay = run.cli(
      await koopla(["replay", failed, "--hub", hub.url, "--yes"], {
        cwd: run.dir,
        env: { KOOPLA_OPERATOR_TOKEN: hub.operatorToken },
      }),
    );
    expect(replay.result).toMatchObject({
      ok: true,
      against: "original",
      replay: expect.stringMatching(/^rpl_/) as string,
      replayed: 1,
      calls: [{ call: before.call, event: failed, skip: null }],
      missing: [],
      progress: { delivered: 1, failed: 0 },
    });

    // The same call id, its second attempt, and one invoice for the order.
    const detail = await hub.event(failed);
    expect(detail.status).toBe("delivered");
    const [after] = detail.deliveries;
    expect(after).toMatchObject({
      call: before.call,
      state: "delivered",
      replay: { id: replay.result["replay"], against: "original" },
    });
    expect(after?.calls.map((c) => [c.attempt, c.outcome])).toEqual([
      [1, "unreachable"],
      [2, "ok"],
    ]);
    const payload = detail.payload as { customer: { email: string } };
    const billed = (await invoices(base.invoicer)).filter(
      (i) => i.billTo === payload.customer.email,
    );
    expect(billed).toHaveLength(1);
    expect(after?.calls[1]).toMatchObject({
      response: { id: before.call, result: billed[0] },
    });

    // Nothing is left to replay, and the invoicer still has one.
    const again = run.cli(
      await koopla(["replay", failed, "--hub", hub.url, "--yes"], {
        cwd: run.dir,
        env: { KOOPLA_OPERATOR_TOKEN: hub.operatorToken },
      }),
    );
    expect(again.result).toMatchObject({
      ok: true,
      replay: null,
      replayed: 0,
      missing: [failed],
    });
    expect(
      (await invoices(base.invoicer)).filter(
        (i) => i.billTo === payload.customer.email,
      ),
    ).toHaveLength(1);
  });

  it("9. (koopla audit verify) the audit log is intact and holds each step", async () => {
    const verify = run.cli(
      await koopla(["audit", "verify", "--hub", hub.url], {
        cwd: run.dir,
        env: { KOOPLA_OPERATOR_TOKEN: hub.operatorToken },
      }),
    );

    expect(verify.result).toMatchObject({ ok: true, intact: true, breaks: [] });
    // Oldest first: the operator token, a code and a pairing (its contract
    // and app.paired) per app, the rule, the rule with 1 attempt, and the
    // replay.
    const oldest = (await hub.audit()).entries.toReversed();
    expect(oldest.map((e) => e.action)).toEqual([
      "token.operator_created",
      "token.code_created",
      "token.code_created",
      "contract.published",
      "app.paired",
      "contract.published",
      "app.paired",
      "rule.applied",
      "rule.applied",
      "replay.started",
    ]);
    expect(
      oldest.filter((e) => e.action === "app.paired").map((e) => e.app),
    ).toEqual([...apps]);
  });

  it("10. (koopla test) a change a rule uses fails the contract test", async () => {
    // The invoicer's paired copy: its .env.local holds the app token, and its
    // koopla.json is the live contract apart from transport (ADR-0021 §2).
    const copy = join(run.dir, "invoicer");
    const test = async () =>
      run.cli(await koopla(["test", "--hub", hub.url], { cwd: copy }));

    const same = await test();
    expect(same.exitCode).toBe(0);
    expect(same.result).toMatchObject({
      ok: true,
      app: "invoicer",
      live: "1.2.0",
      publish: "unchanged",
      findings: [],
      rules: { using: 1, affected: [] },
      // The copy holds only koopla.json: there's no code to compare.
      drift: { status: "skipped", reason: "no_project" },
    });

    // Remove currency, which the rule maps, from create_invoice's input.
    const file = join(copy, "koopla.json");
    const manifest = JSON.parse(await readFile(file, "utf8")) as {
      actions: Record<
        string,
        { input: { properties: Record<string, unknown>; required: string[] } }
      >;
    };
    const input = manifest.actions["create_invoice"]?.input;
    expect(input).toBeDefined();
    if (input !== undefined) {
      delete input.properties["currency"];
      input.required = input.required.filter((f) => f !== "currency");
    }
    await writeFile(file, JSON.stringify(manifest, null, 2));

    const broken = await test();
    expect(broken.exitCode).toBe(1);
    expect(broken.result).toMatchObject({
      ok: false,
      publish: "conflict",
      next_version: "2.0.0",
      rules: {
        using: 1,
        affected: [{ rule: RULE, map: { currency: "$.currency" } }],
      },
      findings: [
        {
          code: "field_removed",
          effect: "breaking",
          at: "/actions/create_invoice/input",
          path: ["currency"],
          rules: [{ rule: RULE, fields: ["currency"] }],
        },
      ],
      error: { code: "E-RULES-INCOMPATIBLE" },
    });
  });

  it("11. (koopla test) a type changed in the code is drift, and koopla init clears it", async () => {
    // A copy of the invoicer with its code and the committed koopla.json, on
    // the example's node_modules, and the paired copy's app token.
    const from = join(examples, "invoicer");
    const copy = join(run.dir, "invoicer-code");
    await mkdir(copy);
    await cp(join(from, "src"), join(copy, "src"), { recursive: true });
    for (const file of ["package.json", "tsconfig.json", "koopla.json"])
      await cp(join(from, file), join(copy, file));
    await symlink(join(from, "node_modules"), join(copy, "node_modules"));
    await cp(join(run.dir, "invoicer", ".env.local"), join(copy, ".env.local"));
    const test = async () =>
      run.cli(await koopla(["test", "--hub", hub.url], { cwd: copy }));

    const current = await test();
    expect(current.exitCode).toBe(0);
    expect(current.result).toMatchObject({
      ok: true,
      drift: { status: "current", changes: [] },
      warnings: [],
    });

    // A field added to the Invoice interface, and no koopla init.
    const code = join(copy, "src/invoices.ts");
    const source = await readFile(code, "utf8");
    if (!source.includes(invoiceLine)) {
      throw new Error(
        "examples/invoicer/src/invoices.ts no longer declares the Invoice interface as this test expects (examples/invoicer/AGENTS.md).",
      );
    }
    await writeFile(
      code,
      source.replace(invoiceLine, `${invoiceLine}  dueDate: string;\n`),
    );
    const behind = await test();
    expect(behind.exitCode).toBe(0);
    expect(behind.result).toMatchObject({
      ok: true,
      drift: {
        status: "behind",
        changes: [{ kind: "schema", name: "Invoice", change: "changed" }],
      },
      warnings: [{ code: "W-MANIFEST-DRIFT" }],
      next: ["koopla init"],
    });

    // koopla init brings koopla.json up to the code, with a new version.
    const init = run.cli(
      await koopla(["init", "--yes", "--no-install"], { cwd: copy }),
    );
    expect(init.result).toMatchObject({ ok: true });
    const file = join(copy, "koopla.json");
    const manifest = JSON.parse(await readFile(file, "utf8")) as {
      version: string;
    };
    manifest.version = "1.3.0";
    await writeFile(file, `${JSON.stringify(manifest, null, 2)}\n`);
    const cleared = await test();
    expect(cleared.exitCode).toBe(0);
    expect(cleared.result).toMatchObject({
      ok: true,
      publish: "new",
      drift: { status: "current", changes: [] },
      findings: [{ effect: "safe" }],
    });
    expect((cleared.result as { findings: unknown[] }).findings).toHaveLength(
      1,
    );
  });
});

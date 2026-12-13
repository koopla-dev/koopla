// BORG-422's second "done when", end to end on real processes (ADR-0033
// §13): the FastAPI invoicer in examples/invoicer-py, on the Python SDK,
// takes the shop's order through the hub exactly as the Express one does.
import { join } from "node:path";
import type { App, EventDetail } from "@koopla/spec/types";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  invoices,
  pairApp,
  startApp,
  untilReady,
  type AppName,
} from "../src/apps.ts";
import type { Child } from "../src/child.ts";
import { koopla } from "../src/cli.ts";
import { Hub } from "../src/hub.ts";
import { examples, python } from "../src/paths.ts";
import { freePort } from "../src/ports.ts";
import { Run } from "../src/run.ts";
import { until } from "../src/wait.ts";

/** The shop's first test order (examples/shop/AGENTS.md). */
const ORDER = "ord_1001";
const RULE = "invoice-on-order";
/** Where each app runs from, in examples/. */
const folder: Record<AppName, string> = {
  invoicer: "invoicer-py",
  shop: "shop",
};

const presenceMs = 30_000;
const deliveryMs = 15_000;

describe("the FastAPI invoicer", () => {
  let run: Run;
  let hub: Hub;
  let broken = false;
  const base = {} as Record<AppName, string>;
  const tokens = {} as Record<AppName, string>;
  const running = {} as Record<AppName, Child>;

  beforeAll(async () => {
    run = await Run.create();
    for (const app of ["invoicer", "shop"] as const) {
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

  it("1. pairs the shop and the Python invoicer, and applies the rule", async () => {
    hub = await Hub.start(run.dir);
    run.track(hub.child);

    for (const app of ["shop", "invoicer"] as const) {
      const code = await hub.createPairingCode();
      const { pair, token } = await pairApp(
        run,
        hub,
        app,
        base[app],
        code,
        folder[app],
      );

      expect(pair.result).toMatchObject({ ok: true, app });
      expect(token).toMatch(/^kpl_live_/);
      tokens[app] = token;
    }

    const apply = run.cli(
      await koopla(["rules", "apply", "../rules", "--hub", hub.url, "--yes"], {
        cwd: join(examples, "shop"),
        env: { KOOPLA_OPERATOR_TOKEN: hub.operatorToken },
      }),
    );
    expect(apply.result).toMatchObject({
      ok: true,
      applied: true,
      rules: [{ rule: RULE, change: "added", to: "invoicer@1.2.0" }],
    });
  });

  it("2. starts the invoicer with uvicorn, and it shows online", async () => {
    const port = new URL(base.invoicer).port;
    running.invoicer = run.track(
      startApp({
        app: "invoicer",
        cwd: join(examples, folder.invoicer),
        command: [
          python,
          "-m",
          "uvicorn",
          "invoicer.main:api",
          "--host",
          "127.0.0.1",
          "--port",
          port,
        ],
        base: base.invoicer,
        hub,
        token: tokens.invoicer,
      }),
    );

    expect(await untilReady("invoicer", base.invoicer, running.invoicer)).toBe(
      200,
    );
    const app = await until(
      "wait until the invoicer is online",
      presenceMs,
      async () => {
        const found = await hub.app("invoicer");
        return found.presence.status === "online"
          ? { done: true, value: found }
          : { done: false, seen: found.presence.status };
      },
      [hub.child, running.invoicer],
    );
    expect(app).toMatchObject<Partial<App>>({ app: "invoicer" });
  });

  it("3. pays an order in the shop, and the Python invoicer bills it once", async () => {
    running.shop = run.track(
      startApp({
        app: "shop",
        cwd: join(examples, folder.shop),
        command: ["pnpm", "start"],
        base: base.shop,
        hub,
        token: tokens.shop,
      }),
    );
    expect(await untilReady("shop", base.shop, running.shop)).toBe(200);

    const res = await fetch(`${base.shop}/orders/${ORDER}/pay`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: "",
      redirect: "manual",
    });
    expect(res.status).toBe(303);
    const event =
      new URL(res.headers.get("Location") ?? "", base.shop).searchParams.get(
        "event",
      ) ?? "";
    expect(event).toMatch(/^evt_/);

    const { invoice, detail } = await until(
      "the invoicer bills the order",
      deliveryMs,
      async () => {
        const created = await invoices(base.invoicer);
        const detail = await hub.event(event);
        const delivery = detail.deliveries.find((d) => d.rule === RULE);
        const invoice = created[0];
        if (invoice === undefined || delivery?.state !== "delivered") {
          return {
            done: false,
            seen: `${String(created.length)} invoices; delivery ${String(delivery?.state)}`,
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
    expect(detail).toMatchObject<Partial<EventDetail>>({
      id: event,
      status: "delivered",
    });
    const [delivery] = detail.deliveries;
    expect(detail.deliveries).toHaveLength(1);
    expect(delivery?.calls).toHaveLength(1);
    expect(delivery?.calls[0]).toMatchObject({
      attempt: 1,
      outcome: "ok",
      response: { jsonrpc: "2.0", id: delivery?.call, result: invoice },
    });
    expect(await invoices(base.invoicer)).toEqual([invoice]);
  });

  it("4. koopla init reads the invoicer's code in its Python, and changes nothing", async () => {
    // The real scanner imports the real app: the committed koopla.json and
    // AGENTS.md are what init writes from its code (ADR-0033 §13).
    const init = run.cli(
      await koopla(["init", "--dry-run", "--yes"], {
        cwd: join(examples, folder.invoicer),
      }),
    );
    expect(init.exitCode).toBe(0);
    expect(init.result).toMatchObject({
      ok: true,
      app: "invoicer",
      version: "1.2.0",
      dry_run: true,
      frameworks: [{ id: "fastapi" }],
      package_manager: "uv",
      files: { "koopla.json": "unchanged", "AGENTS.md": "unchanged" },
      changes: [],
      sdk: "present",
      python: { environment: "../../.venv", target: "invoicer.main:api" },
    });
  });
});

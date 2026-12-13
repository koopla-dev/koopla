// BORG-424's "done when", end to end on real processes (ADR-0037 §9): the
// billing API, a FastAPI app with no Koopla code, takes the shop's order
// through the hub, by koopla-openapi serving it as an app.
import { cp, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { App, EventDetail } from "@koopla/spec/types";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  adapter,
  billed,
  billingKey,
  copyAdapter,
  received,
  startAdapter,
  startBillingApi,
  untilServing,
} from "../src/adapter.ts";
import { pairApp, startApp, untilReady } from "../src/apps.ts";
import type { Child } from "../src/child.ts";
import { koopla } from "../src/cli.ts";
import { Hub } from "../src/hub.ts";
import { examples } from "../src/paths.ts";
import { freePort } from "../src/ports.ts";
import { Run } from "../src/run.ts";
import { until } from "../src/wait.ts";

/** The shop's first test order (examples/shop/AGENTS.md). */
const ORDER = "ord_1001";
const RULE = "invoice-in-billing";

const presenceMs = 30_000;
const deliveryMs = 15_000;

describe("an app that can't run the SDK, through the OpenAPI adapter", () => {
  let run: Run;
  let hub: Hub;
  let broken = false;
  let api: string;
  let shopBase: string;
  let folder: string;
  let apiChild: Child;
  let adapterChild: Child;
  let shopToken = "";

  beforeAll(async () => {
    run = await Run.create();
    api = `http://127.0.0.1:${String(await freePort())}`;
    shopBase = `http://127.0.0.1:${String(await freePort())}`;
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

  it("1. starts the billing API, which has no Koopla code, and its OpenAPI document is served", async () => {
    apiChild = run.track(startBillingApi(new URL(api).port));
    await untilServing(api, apiChild);

    const document = (await (await fetch(`${api}/openapi.json`)).json()) as {
      openapi: string;
      paths: Record<string, unknown>;
    };
    expect(document.openapi).toMatch(/^3\.1/);
    expect(Object.keys(document.paths)).toContain("/invoices");
    // The API has no Koopla route, and no Koopla code (import-linter checks).
    expect((await fetch(`${api}/koopla`)).status).toBe(404);
  });

  it("2. koopla-openapi generate --check: the committed koopla.json matches FastAPI's live document", async () => {
    folder = await copyAdapter(run.dir, api);

    const check = await adapter(["generate", "--check"], folder);

    expect(check.stderr).toContain(
      "✓ koopla.json is up to date: billing 0.1.0, 2 actions from",
    );
    expect(check.stderr).toContain("  create_invoice  POST /invoices");
    expect(check.exitCode).toBe(0);
  });

  it("3. refuses to start when koopla.json no longer matches the document", async () => {
    // A copy whose koopla.json forgets an action, as it would after the API
    // gained a field: the adapter stops before it joins the hub.
    const stale = join(run.dir, "billing-stale");
    await cp(folder, stale, { recursive: true });
    const manifest = JSON.parse(
      await readFile(join(stale, "koopla.json"), "utf8"),
    ) as { actions: Record<string, unknown> };
    delete manifest.actions["get_invoice"];
    await writeFile(join(stale, "koopla.json"), JSON.stringify(manifest));

    const started = await adapter(["run"], stale, {
      BILLING_API_KEY: billingKey,
    });

    expect(started.exitCode).toBe(1);
    expect(started.stderr).toContain("✕ koopla.json no longer matches");
    expect(started.stderr).toContain("action get_invoice differ");
    expect(started.stderr).toContain("(koopla_json_stale)");
  });

  it("4. pairs the shop and the adapter, and applies the rule from the adapter's folder", async () => {
    hub = await Hub.start(run.dir);
    run.track(hub.child);

    const shop = await pairApp(
      run,
      hub,
      "shop",
      shopBase,
      await hub.createPairingCode(),
    );
    expect(shop.pair.result).toMatchObject({ ok: true, app: "shop" });
    shopToken = shop.token;

    const pair = run.cli(
      await koopla(
        ["pair", "--hub", hub.url, "--code", await hub.createPairingCode()],
        { cwd: folder },
      ),
    );
    expect(pair.result).toMatchObject({ ok: true, app: "billing" });

    const apply = run.cli(
      await koopla(["rules", "apply", "rules", "--hub", hub.url, "--yes"], {
        cwd: folder,
        env: { KOOPLA_OPERATOR_TOKEN: hub.operatorToken },
      }),
    );
    expect(apply.result).toMatchObject({
      ok: true,
      applied: true,
      rules: [{ rule: RULE, change: "added", to: "billing@0.1.0" }],
    });
  });

  it("5. starts the adapter, and billing shows online over its WebSocket", async () => {
    adapterChild = run.track(startAdapter(folder));

    const app = await until(
      "wait until billing is online",
      presenceMs,
      async () => {
        const found = await hub.app("billing");
        return found.presence.status === "online"
          ? { done: true, value: found }
          : { done: false, seen: found.presence.status };
      },
      [hub.child, adapterChild],
    );

    expect(app).toMatchObject<Partial<App>>({
      app: "billing",
      transport: { kind: "websocket" },
    });
  });

  it("6. pays an order in the shop, and the billing API takes the mapped invoice once", async () => {
    const shopChild = run.track(
      startApp({
        app: "shop",
        cwd: join(examples, "shop"),
        command: ["pnpm", "start"],
        base: shopBase,
        hub,
        token: shopToken,
      }),
    );
    expect(await untilReady("shop", shopBase, shopChild)).toBe(200);

    const res = await fetch(`${shopBase}/orders/${ORDER}/pay`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: "",
      redirect: "manual",
    });
    expect(res.status).toBe(303);
    const event =
      new URL(res.headers.get("Location") ?? "", shopBase).searchParams.get(
        "event",
      ) ?? "";
    expect(event).toMatch(/^evt_/);

    const detail = await until(
      "the billing API takes the invoice",
      deliveryMs,
      async () => {
        const found = await hub.event(event);
        const delivery = found.deliveries.find((d) => d.rule === RULE);
        return delivery?.state === "delivered"
          ? { done: true, value: found }
          : { done: false, seen: `delivery ${String(delivery?.state)}` };
      },
      [hub.child, shopChild, adapterChild, apiChild],
    );

    const payload = detail.payload as {
      customer: { email: string };
      total: number;
      currency: string;
    };
    const invoice = {
      id: expect.stringMatching(/^inv_/) as string,
      status: "open",
      billTo: payload.customer.email,
      amount: payload.total,
      currency: payload.currency,
    };
    // What the API took: the mapped body, with the key the adapter's config
    // reads from its environment.
    expect(await received(api)).toEqual([
      {
        method: "POST",
        path: "/invoices",
        apiKey: billingKey,
        body: {
          billTo: payload.customer.email,
          amount: payload.total,
          currency: payload.currency,
        },
      },
    ]);
    expect(await billed(api)).toEqual([invoice]);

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
      response: {
        jsonrpc: "2.0",
        id: delivery?.call,
        result: invoice,
      },
    });
  });
});

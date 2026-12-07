// BORG-414's "done when", end to end on real processes (ADR-0025 §9): a
// rule calls a tool on examples/mailer, an MCP server, over stdio and over
// streamable HTTP, and a removed tool is a breaking change that pauses the
// rule that calls it.
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { EventDetail } from "@koopla/spec/types";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { koopla } from "../src/cli.ts";
import { Hub } from "../src/hub.ts";
import {
  mailerTools,
  outbox,
  startHttpMailer,
  writeMcpConfig,
  type HttpMailer,
  type OutboxEntry,
} from "../src/mailer.ts";
import { examples } from "../src/paths.ts";
import { freePort } from "../src/ports.ts";
import { Run } from "../src/run.ts";
import { until } from "../src/wait.ts";

/** The paired mailer, over HTTP, and the hub's own, over stdio. */
const HTTP_APP = "mailer";
const STDIO_APP = "mailer-local";
const RULE = "receipt-on-order";
const LOCAL_RULE = "receipt-on-order-local";

const syncMs = 15_000;
const deliveryMs = 15_000;

/** A shop.order.paid payload, as examples/shop/koopla.json declares it. */
function orderPaid(order: string, email: string) {
  return {
    order: { id: order },
    customer: { email },
    total: 42.5,
    currency: "EUR",
  };
}

/** A rule from shop.order.paid to app's send_receipt. */
function receiptRule(rule: string, app: string): string {
  return [
    `rule: ${rule}`,
    "on: shop.order.paid",
    `call: ${app}.send_receipt`,
    "map:",
    "  to: $.customer.email",
    "  order: $.order.id",
    "  amount: $.total",
    "  currency: $.currency",
    "",
  ].join("\n");
}

describe("MCP servers as apps", () => {
  let run: Run;
  let hub: Hub;
  let http: HttpMailer;
  let httpPort = 0;
  let broken = false;
  const outboxes = { http: "", stdio: "" };

  beforeAll(async () => {
    run = await Run.create();
    httpPort = await freePort();
    outboxes.http = join(run.dir, "outbox-http.jsonl");
    outboxes.stdio = join(run.dir, "outbox-stdio.jsonl");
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

  /** Waits until every delivery of the event to the given rules is settled. */
  async function settled(
    event: string,
    want: Readonly<Record<string, string>>,
  ): Promise<EventDetail> {
    return until(
      "deliver the event",
      deliveryMs,
      async () => {
        const detail = await hub.event(event);
        const states = Object.keys(want).map(
          (rule) => detail.deliveries.find((d) => d.rule === rule)?.state,
        );
        return Object.values(want).every((state, i) => states[i] === state)
          ? { done: true, value: detail }
          : { done: false, seen: `deliveries ${states.join(", ")}` };
      },
      [hub.child, http.child],
    );
  }

  /** Checks the receipt an outbox holds for a delivery of the event. */
  function expectReceipt(
    entry: OutboxEntry | undefined,
    detail: EventDetail,
    rule: string,
  ): void {
    const payload = detail.payload as ReturnType<typeof orderPaid>;
    const delivery = detail.deliveries.find((d) => d.rule === rule);
    expect(entry).toMatchObject({
      tool: "send_receipt",
      arguments: {
        to: payload.customer.email,
        order: payload.order.id,
        amount: payload.total,
        currency: payload.currency,
      },
      // The hub's call id reaches the server in _meta (ADR-0025 §6).
      meta: { id: delivery?.call, attempt: 1, rule, event: detail.id },
    });
  }

  it("1. runs the hub with a stdio MCP server in its config, which it publishes as an app", async () => {
    const config = await writeMcpConfig(run.dir, STDIO_APP, outboxes.stdio);
    hub = await Hub.start(run.dir, ["--mcp-config", config]);
    run.track(hub.child);

    const app = await until(
      `publish ${STDIO_APP}`,
      syncMs,
      async () => {
        const app = await hub.app(STDIO_APP);
        return app.current.actions === mailerTools.length &&
          app.presence.status === "online"
          ? { done: true, value: app }
          : {
              done: false,
              seen: `${String(app.current.actions)} actions, ${app.presence.status}`,
            };
      },
      [hub.child],
    );
    expect(app).toMatchObject({
      app: STDIO_APP,
      transport: { kind: "mcp" },
      current: { version: "1.0.0", actions: 2, events: 0 },
    });
    expect(app.transport).not.toHaveProperty("url");
  });

  it("2. (koopla pair --mcp) pairs the mailer over streamable HTTP", async () => {
    http = await startHttpMailer(
      "mailer",
      httpPort,
      outboxes.http,
      mailerTools,
      run.dir,
    );
    run.track(http.child);
    const code = await hub.createPairingCode();
    const pair = run.cli(
      await koopla(
        [
          "pair",
          "--mcp",
          http.url,
          "--app",
          HTTP_APP,
          "--hub",
          hub.url,
          "--code",
          code,
          "--yes",
        ],
        { cwd: run.dir },
      ),
    );

    expect(pair.exitCode).toBe(0);
    expect(pair.result).toMatchObject({
      ok: true,
      app: HTTP_APP,
      version: "1.0.0",
      published: { actions: 2, events: 0 },
      token: { scopes: ["actions:serve"] },
      env_file: null,
      gitignore: null,
      mcp: {
        url: http.url,
        outcome: "published",
        previous: null,
        tools: 2,
        skipped: [],
      },
    });
  });

  it("3. publishes the shop and applies a rule to each mailer", async () => {
    const shop = JSON.parse(
      await readFile(join(examples, "shop/koopla.json"), "utf8"),
    ) as unknown;
    expect(await hub.publishManifest(shop)).toMatchObject({
      app: "shop",
      version: "2.4.1",
    });

    const rules = join(run.dir, "rules");
    await mkdir(rules);
    await writeFile(join(rules, `${RULE}.yaml`), receiptRule(RULE, HTTP_APP));
    await writeFile(
      join(rules, `${LOCAL_RULE}.yaml`),
      receiptRule(LOCAL_RULE, STDIO_APP),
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
      rules: [
        { rule: RULE, change: "added", to: `${HTTP_APP}@1.0.0` },
        { rule: LOCAL_RULE, change: "added", to: `${STDIO_APP}@1.0.0` },
      ],
    });
  });

  it("4. an order.paid event calls send_receipt on both mailers", async () => {
    const { id } = await hub.publishEvent(
      "shop",
      "order.paid",
      orderPaid("ord_2001", "ada@example.com"),
    );
    const detail = await settled(id, {
      [RULE]: "delivered",
      [LOCAL_RULE]: "delivered",
    });

    for (const rule of [RULE, LOCAL_RULE]) {
      const delivery = detail.deliveries.find((d) => d.rule === rule);
      expect(delivery?.calls.map((c) => [c.attempt, c.outcome])).toEqual([
        [1, "ok"],
      ]);
    }
    const [sent] = await outbox(outboxes.http);
    const [local] = await outbox(outboxes.stdio);
    expect(await outbox(outboxes.http)).toHaveLength(1);
    expect(await outbox(outboxes.stdio)).toHaveLength(1);
    expectReceipt(sent, detail, RULE);
    expectReceipt(local, detail, LOCAL_RULE);
  });

  it("5. the mailer ships without send_receipt: the sync publishes 2.0.0 and pauses its rule", async () => {
    await http.child.stop();
    http = await startHttpMailer(
      "mailer-2",
      httpPort,
      outboxes.http,
      ["send_email"],
      run.dir,
    );
    run.track(http.child);

    // The 30-second list may have published 2.0.0 just before this sync.
    const sync = await hub.sync(HTTP_APP);
    expect(sync).toMatchObject({ app: HTTP_APP, version: "2.0.0", tools: 1 });
    expect(sync.previous).toBe(
      sync.outcome === "published" ? "1.0.0" : "2.0.0",
    );

    const { rules } = await hub.ruleStates();
    expect(rules.find((r) => r.rule === RULE)).toMatchObject({
      state: "paused",
      pauses: [
        {
          cause: "contract",
          app: HTTP_APP,
          good: "1.0.0",
          broken: "2.0.0",
          findings: [{ effect: "breaking", at: "/actions/send_receipt" }],
        },
      ],
    });
    expect(rules.find((r) => r.rule === LOCAL_RULE)).toMatchObject({
      state: "running",
      pauses: [],
    });

    const { id } = await hub.publishEvent(
      "shop",
      "order.paid",
      orderPaid("ord_2002", "grace@example.com"),
    );
    const detail = await settled(id, {
      [RULE]: "paused",
      [LOCAL_RULE]: "delivered",
    });

    expect(detail.deliveries.find((d) => d.rule === RULE)).toMatchObject({
      state: "paused",
      attempts: 0,
      calls: [],
    });
    expect(await outbox(outboxes.http)).toHaveLength(1);
    const local = await outbox(outboxes.stdio);
    expect(local).toHaveLength(2);
    expectReceipt(local[1], detail, LOCAL_RULE);
  });

  it("6. (koopla audit verify) the audit log is intact and holds the hub's publish and the pause", async () => {
    const verify = run.cli(
      await koopla(["audit", "verify", "--hub", hub.url], {
        cwd: run.dir,
        env: { KOOPLA_OPERATOR_TOKEN: hub.operatorToken },
      }),
    );
    expect(verify.result).toMatchObject({ ok: true, intact: true, breaks: [] });

    const { entries } = await hub.audit();
    expect(
      entries.filter(
        (e) =>
          e.action === "contract.published" &&
          e.actor === "hub" &&
          e.apps.includes(HTTP_APP),
      ),
    ).toMatchObject([
      {
        token: null,
        detail: { version: "2.0.0", previous: "1.0.0", breaking: 1 },
      },
    ]);
    expect(entries.filter((e) => e.action === "rule.paused")).toMatchObject([
      { apps: expect.arrayContaining([HTTP_APP]) as string[] },
    ]);
  });
});

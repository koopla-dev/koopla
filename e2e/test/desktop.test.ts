// BORG-420's "done when", end to end on real processes (ADR-0031 §10): the
// Electron notifier takes the shop's orders over WebSocket, and calls made
// while it is closed wait at the hub, unfailed, until it opens again.
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { App, EventDetail } from "@koopla/spec/types";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { Child } from "../src/child.ts";
import { koopla } from "../src/cli.ts";
import { Hub } from "../src/hub.ts";
import {
  notifierApp,
  outbox,
  pairNotifier,
  startNotifier,
} from "../src/notifier.ts";
import { examples } from "../src/paths.ts";
import { Run } from "../src/run.ts";
import { until } from "../src/wait.ts";

const RULE = "notify-on-order";

/** Electron's first start can be slow on a cold CI runner. */
const presenceMs = 60_000;
const deliveryMs = 15_000;

/** A shop.order.paid payload, as examples/shop/koopla.json declares it. */
function orderPaid(order: string) {
  return {
    order: { id: order },
    customer: { email: "ada@example.com" },
    total: 42.5,
    currency: "EUR",
  };
}

/** What the rule maps that payload to. */
function notification(order: string) {
  return {
    title: `Order ${order} paid`,
    body: "ada@example.com paid 42.5 EUR",
  };
}

describe("a desktop app over WebSocket", () => {
  let run: Run;
  let hub: Hub;
  let notifier: Child;
  let token = "";
  let box = "";
  let broken = false;
  /** The events published while the notifier was closed. */
  const held: string[] = [];

  beforeAll(async () => {
    run = await Run.create();
    box = join(run.dir, "outbox.jsonl");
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

  /** Waits until the notifier's presence is status. */
  function presence(status: App["presence"]["status"]): Promise<App> {
    return until(
      `wait until the notifier is ${status}`,
      presenceMs,
      async () => {
        const app = await hub.app(notifierApp);
        return app.presence.status === status
          ? { done: true, value: app }
          : { done: false, seen: app.presence.status };
      },
      status === "online" ? [hub.child, notifier] : [hub.child],
    );
  }

  /** Waits until the event's delivery to the notifier is in state. */
  function delivery(
    event: string,
    state: EventDetail["deliveries"][number]["state"],
  ): Promise<EventDetail["deliveries"][number]> {
    return until(
      `wait until ${event}'s delivery is ${state}`,
      deliveryMs,
      async () => {
        const detail = await hub.event(event);
        const found = detail.deliveries.find((d) => d.rule === RULE);
        return found?.state === state
          ? { done: true, value: found }
          : { done: false, seen: String(found?.state) };
      },
      [hub.child],
    );
  }

  function start(): Child {
    notifier = run.track(
      startNotifier(run.dir, { hub: hub.url, token, outbox: box }),
    );
    return notifier;
  }

  it("1. pairs the notifier, publishes the shop and applies the rule", async () => {
    hub = await Hub.start(run.dir);
    run.track(hub.child);

    const shop = JSON.parse(
      await readFile(join(examples, "shop/koopla.json"), "utf8"),
    ) as unknown;
    expect(await hub.publishManifest(shop)).toMatchObject({ app: "shop" });

    const paired = await pairNotifier(
      run.dir,
      hub.url,
      await hub.createPairingCode(),
    );
    run.cli(paired.pair);
    expect(paired.pair.exitCode).toBe(0);
    expect(paired.token).toMatch(/^kpl_live_/);
    token = paired.token;

    const apply = run.cli(
      await koopla(
        [
          "rules",
          "apply",
          join(examples, "notifier/rules"),
          "--hub",
          hub.url,
          "--yes",
        ],
        {
          cwd: run.dir,
          env: { KOOPLA_OPERATOR_TOKEN: hub.operatorToken },
        },
      ),
    );
    expect(apply.result).toMatchObject({
      ok: true,
      applied: true,
      rules: [{ rule: RULE, change: "added", to: `${notifierApp}@1.0.0` }],
    });
  });

  it("2. starts the notifier, which comes online over its WebSocket", async () => {
    start();
    const app = await presence("online");

    expect(app.transport).toEqual({ kind: "websocket" });
  });

  it("3. an order.paid event reaches the notifier as attempt 1", async () => {
    const { id } = await hub.publishEvent(
      "shop",
      "order.paid",
      orderPaid("ord_3001"),
    );
    const delivered = await delivery(id, "delivered");

    expect(delivered.calls.map((c) => [c.attempt, c.outcome])).toEqual([
      [1, "ok"],
    ]);
    expect(await outbox(box)).toEqual([
      { id: delivered.call, attempt: 1, input: notification("ord_3001") },
    ]);
  });

  it("4. quits the notifier, which goes offline", async () => {
    await notifier.stop();
    await presence("offline");
  });

  it("5. calls made while it is closed wait at the hub, unsent and unfailed", async () => {
    for (const order of ["ord_3002", "ord_3003"]) {
      const { id } = await hub.publishEvent(
        "shop",
        "order.paid",
        orderPaid(order),
      );
      held.push(id);
    }
    for (const id of held) {
      const detail = await hub.event(id);
      expect(detail.deliveries).toMatchObject([
        { rule: RULE, state: "pending", attempts: 0, calls: [] },
      ]);
    }
    const traffic = await hub.traffic();
    expect(traffic.apps.find((a) => a.app === notifierApp)).toMatchObject({
      failingCalls: 0,
      lastFailure: null,
    });
    const { rules } = await hub.ruleStates();
    expect(rules).toMatchObject([{ rule: RULE, state: "running", held: 0 }]);
    expect(await outbox(box)).toHaveLength(1);
  });

  it("6. opened again, it receives both calls, each as attempt 1", async () => {
    start();
    await presence("online");

    const calls: string[] = [];
    for (const id of held) {
      const delivered = await delivery(id, "delivered");
      expect(delivered.calls.map((c) => [c.attempt, c.outcome])).toEqual([
        [1, "ok"],
      ]);
      calls.push(delivered.call);
    }
    const lines = await outbox(box);
    expect(lines).toHaveLength(3);
    expect(lines.slice(1)).toEqual(
      expect.arrayContaining([
        { id: calls[0], attempt: 1, input: notification("ord_3002") },
        { id: calls[1], attempt: 1, input: notification("ord_3003") },
      ]),
    );
  });
});

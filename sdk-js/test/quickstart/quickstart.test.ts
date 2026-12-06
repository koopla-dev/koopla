// The first "done when" of BORG-398: the Docs quickstart's shop works using
// only the SDK (ADR-0011 §10). The end-to-end test with the real hub and two
// example apps is BORG-406.
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { FakeHub } from "../support/hub.js";

let hub: FakeHub;
const shopDir = fileURLToPath(new URL("shop/", import.meta.url));

beforeAll(async () => {
  hub = await FakeHub.start();
  vi.stubEnv("KOOPLA_TOKEN", "kpl_live_shop");
  vi.stubEnv("KOOPLA_HUB", hub.url);
  vi.stubEnv("KOOPLA_APP_URL", "");
  vi.spyOn(process, "cwd").mockReturnValue(shopDir);
});
afterAll(async () => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  const { app } = await import("./shop/koopla.js");
  app.close();
  await hub.stop();
});

describe("the quickstart's shop", () => {
  it("publishes koopla.json when it connects", async () => {
    await import("./shop/koopla.js");
    const file: unknown = JSON.parse(
      await readFile(`${shopDir}koopla.json`, "utf8"),
    );

    expect(hub.requests("manifests")).toEqual([
      expect.objectContaining({
        authorization: "Bearer kpl_live_shop",
        body: file,
      }),
    ]);
  });

  it("answers the hub's signed refund_order call", async () => {
    const { POST } = await import("./shop/koopla.js");
    const { refunds } = await import("./shop/refunds.js");

    const response = await POST(
      await hub.call(
        "shop",
        "refund_order",
        { orderId: "ord_1", reason: "damaged" },
        { rule: "refund-on-return", event: "evt_01M95W1M3YKGZ538QGFD6HHSN1" },
      ),
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      jsonrpc: "2.0",
      id: "call_8f2k1",
      result: { refundId: "rf_1" },
    });
    expect(refunds.created).toEqual([{ orderId: "ord_1", reason: "damaged" }]);
  });

  it("publishes order.paid", async () => {
    const { app } = await import("./shop/koopla.js");
    const payload = {
      order: { id: "ord_1" },
      customer: { email: "ana@example.com" },
      total: 129.9,
      currency: "EUR",
    };

    const receipt = await app.publish("order.paid", payload);

    expect(receipt.id).toMatch(/^evt_/);
    expect(hub.requests("events")).toEqual([
      expect.objectContaining({
        path: "/api/v1/apps/shop/events",
        body: { event: "order.paid", payload },
      }),
    ]);
  });
});

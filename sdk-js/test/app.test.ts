import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { heartbeatMs } from "../src/app.js";
import {
  ConfigError,
  DeclarationError,
  HubUnreachableError,
  koopla,
  ManifestMismatchError,
  PayloadInvalidError,
  UnauthenticatedError,
  type App,
  type ConnectionState,
  type KooplaError,
} from "../src/index.js";
import {
  anything,
  catchError,
  shopApp,
  shopManifest,
  standard,
  type RecordingLogger,
} from "./support/app.js";
import { FakeHub, problem } from "./support/hub.js";

let hub: FakeHub;
let app: App;
let logger: RecordingLogger;

beforeEach(async () => {
  hub = await FakeHub.start();
  ({ app, logger } = shopApp(hub));
});
afterEach(async () => {
  app.close();
  vi.useRealTimers();
  await hub.stop();
});

describe("connect()", () => {
  it("publishes koopla.json, then fetches the keys", async () => {
    await app.connect();

    expect(hub.sequence()).toEqual(["manifests", "call-keys"]);
    expect(hub.requests("manifests")[0]).toMatchObject({
      authorization: "Bearer kpl_test_token",
      body: shopManifest(),
    });
  });

  it("publishes KOOPLA_APP_URL as transport.url", async () => {
    app.close();
    ({ app } = shopApp(hub, { url: "https://shop.prod.example/koopla" }));

    await app.connect();

    expect(hub.requests("manifests")[0]?.body).toEqual({
      ...shopManifest(),
      transport: { kind: "http", url: "https://shop.prod.example/koopla" },
    });
  });

  it("runs one attempt at a time, which every caller shares", async () => {
    hub.answers.set("call-keys", { status: 503 });

    const results = await Promise.allSettled([app.connect(), app.connect()]);

    expect(results.map((r) => r.status)).toEqual(["rejected", "rejected"]);
    expect(
      results.map((r) => (r as PromiseRejectedResult).reason as unknown),
    ).toEqual([
      expect.any(HubUnreachableError),
      expect.any(HubUnreachableError),
    ]);
    expect(hub.requests("manifests")).toHaveLength(1);
  });

  it("resolves at once when connected", async () => {
    await app.connect();
    await app.connect();

    expect(hub.requests("manifests")).toHaveLength(1);
  });

  it("checks the manifest before it calls the hub", async () => {
    app.close();
    app = koopla({
      name: "shop",
      manifest: shopManifest(),
      hub: hub.url,
      token: "kpl_t",
    });
    app.action("refund_order", anything(), () => null);

    const error = await app.connect().catch((e: unknown) => e);

    expect(error).toBeInstanceOf(ManifestMismatchError);
    expect(hub.received).toEqual([]);
  });

  it("rejects with a typed error and is tried again by the next call", async () => {
    hub.answers.set("call-keys", { status: 503 });

    await expect(app.connect()).rejects.toBeInstanceOf(HubUnreachableError);
    hub.answers.delete("call-keys");
    await app.connect();

    expect(hub.sequence()).toEqual([
      "manifests",
      "call-keys",
      "manifests",
      "call-keys",
    ]);
  });

  it("reads koopla.json once it has passed, and keeps it", async () => {
    const dir = await mkdtemp(join(tmpdir(), "koopla-sdk-"));
    const cwd = vi.spyOn(process, "cwd").mockReturnValue(dir);
    try {
      await writeFile(join(dir, "koopla.json"), JSON.stringify(shopManifest()));
      app.close();
      app = koopla({ name: "shop", hub: hub.url, token: "kpl_t" });
      app.action("refund_order", anything(), () => null);
      app.event("order.paid", anything());
      hub.answers.set("manifests", { status: 503 });

      await expect(app.connect()).rejects.toBeInstanceOf(HubUnreachableError);
      await rm(join(dir, "koopla.json"));
      hub.answers.delete("manifests");
      await app.connect();

      expect(hub.requests("manifests")[1]?.body).toEqual(shopManifest());
    } finally {
      cwd.mockRestore();
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("is a ConfigError for a missing token", async () => {
    app.close();
    app = koopla({ name: "shop", manifest: shopManifest(), hub: hub.url });

    await expect(app.connect()).rejects.toBeInstanceOf(ConfigError);
  });
});

describe("connecting lazily", () => {
  it("connects from fetch", async () => {
    const response = await app.fetch(
      await hub.call("shop", "refund_order", { orderId: "o" }),
    );

    expect(response.status).toBe(200);
    expect(hub.sequence().slice(0, 2)).toEqual(["manifests", "call-keys"]);
  });

  it("connects from publish", async () => {
    await app.publish("order.paid", { order: { id: "ord_1" } });

    expect(hub.sequence()).toEqual(["manifests", "call-keys", "events"]);
  });

  it("rethrows the connection's error from publish", async () => {
    hub.answers.set("manifests", {
      status: 409,
      body: problem(409, "version_conflict", { app: "shop", version: "2.4.1" }),
    });

    await expect(
      app.publish("order.paid", { order: { id: "ord_1" } }),
    ).rejects.toMatchObject({ code: "version_conflict" });
  });
});

describe("the heartbeat", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
  });

  it("beats every 30 seconds", async () => {
    await app.connect();

    await vi.advanceTimersByTimeAsync(heartbeatMs);
    await vi.waitFor(() => {
      expect(hub.requests("heartbeat")).toHaveLength(1);
    });
    await vi.advanceTimersByTimeAsync(heartbeatMs);
    await vi.waitFor(() => {
      expect(hub.requests("heartbeat")).toHaveLength(2);
    });

    expect(heartbeatMs).toBe(30_000);
    expect(hub.requests("heartbeat")[0]).toMatchObject({
      path: "/api/v1/apps/shop/heartbeat",
      authorization: "Bearer kpl_test_token",
    });
  });

  it("stops on a 401 and says to pair again", async () => {
    hub.answers.set("heartbeat", {
      status: 401,
      body: problem(401, "unauthenticated"),
    });
    await app.connect();

    await vi.advanceTimersByTimeAsync(heartbeatMs);
    await vi.waitFor(() => {
      expect(logger.errors).toHaveLength(1);
    });
    await vi.advanceTimersByTimeAsync(heartbeatMs * 3);

    expect(hub.requests("heartbeat")).toHaveLength(1);
    expect(logger.errors[0]?.message).toContain("koopla pair");
  });

  it("publishes again after a 404 app_not_found", async () => {
    hub.answers.set("heartbeat", {
      status: 404,
      body: problem(404, "app_not_found"),
    });
    await app.connect();

    await vi.advanceTimersByTimeAsync(heartbeatMs);
    await vi.waitFor(() => {
      expect(hub.requests("heartbeat")).toHaveLength(1);
    });
    await vi.waitFor(() => {
      expect(logger.warnings).toHaveLength(1);
    });
    await app.publish("order.paid", { order: { id: "ord_1" } });

    expect(hub.sequence()).toEqual([
      "manifests",
      "call-keys",
      "heartbeat",
      "manifests",
      "call-keys",
      "events",
    ]);
  });

  it("logs any other failure and beats again", async () => {
    hub.answers.set("heartbeat", { status: 502, raw: "Bad Gateway" });
    await app.connect();

    await vi.advanceTimersByTimeAsync(heartbeatMs);
    await vi.waitFor(() => {
      expect(logger.warnings).toHaveLength(1);
    });
    await vi.advanceTimersByTimeAsync(heartbeatMs);
    await vi.waitFor(() => {
      expect(hub.requests("heartbeat")).toHaveLength(2);
    });
  });

  it("stops on close(), which also disconnects", async () => {
    await app.connect();
    app.close();

    await vi.advanceTimersByTimeAsync(heartbeatMs * 2);
    expect(hub.requests("heartbeat")).toHaveLength(0);

    await app.connect();
    expect(hub.requests("manifests")).toHaveLength(2);
  });
});

describe("the connection's state for an http app", () => {
  let states: [ConnectionState, KooplaError | undefined][];
  beforeEach(() => {
    states = [];
    app.onConnection((state, error) => {
      states.push([state, error]);
    });
  });

  it("is idle, connecting, online, then closed", async () => {
    expect(app.connection).toBe("idle");

    await app.connect();
    app.close();

    expect(states).toEqual([
      ["connecting", undefined],
      ["online", undefined],
      ["closed", undefined],
    ]);
    expect(app.connection).toBe("closed");
  });

  it("is offline with the error after a failed attempt, and online after the next", async () => {
    hub.answers.set("manifests", { status: 502, raw: "Bad Gateway" });
    await app.connect().catch(() => undefined);
    hub.answers.delete("manifests");
    await app.connect();

    expect(states.map(([s]) => s)).toEqual([
      "connecting",
      "offline",
      "connecting",
      "online",
    ]);
    expect(states[1]?.[1]).toBeInstanceOf(HubUnreachableError);
  });

  it("is offline after a local failure, before the hub", async () => {
    app.close();
    states = [];
    app = koopla({
      name: "store",
      manifest: shopManifest(),
      hub: hub.url,
      token: "kpl_t",
      logger,
    });
    app.onConnection((state, error) => {
      states.push([state, error]);
    });

    await app.connect().catch(() => undefined);

    expect(states).toEqual([["offline", expect.any(ManifestMismatchError)]]);
  });

  it("connects lazily from a call, so a call moves it too", async () => {
    await app.publish("order.paid", { order: { id: "ord_1" } });

    expect(app.connection).toBe("online");
  });

  it("stops calling a listener once it is removed", async () => {
    const seen: ConnectionState[] = [];
    const off = app.onConnection((state) => {
      seen.push(state);
    });
    off();

    await app.connect();

    expect(seen).toEqual([]);
  });

  it("logs a listener that throws, and calls the others", async () => {
    app.onConnection(() => {
      throw new Error("boom");
    });

    await app.connect();

    expect(states.map(([s]) => s)).toEqual(["connecting", "online"]);
    expect(logger.errors.map((e) => e.message)).toContainEqual(
      expect.stringContaining("onConnection"),
    );
  });

  it("is offline after the heartbeat's 401, and connects again on the next call", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    hub.answers.set("heartbeat", {
      status: 401,
      body: problem(401, "unauthenticated"),
    });
    await app.connect();

    await vi.advanceTimersByTimeAsync(heartbeatMs);
    await vi.waitFor(() => {
      expect(app.connection).toBe("offline");
    });

    expect(states.at(-1)?.[1]).toBeInstanceOf(UnauthenticatedError);
  });
});

describe("declarations", () => {
  it("refuses a duplicate action or event", () => {
    expect(
      catchError(() => {
        app.action("refund_order", anything(), () => null);
      }),
    ).toBeInstanceOf(DeclarationError);
    expect(
      catchError(() => {
        app.event("order.paid", anything());
      }),
    ).toMatchObject({ code: "declaration_invalid", declared: "order.paid" });
  });

  it("refuses a schema without ~standard", () => {
    const fresh = koopla({ name: "shop", manifest: shopManifest() });

    expect(
      catchError(() => {
        fresh.action(
          "refund_order",
          { type: "object" } as unknown as z.ZodType,
          () => null,
        );
      }),
    ).toBeInstanceOf(DeclarationError);
  });

  it("refuses declarations once connect has started", async () => {
    const connecting = app.connect();

    expect(
      catchError(() => {
        app.action("cancel_order", anything(), () => null);
      }),
    ).toMatchObject({ declared: "cancel_order" });
    expect(
      catchError(() => {
        app.event("order.shipped", anything());
      }),
    ).toBeInstanceOf(DeclarationError);
    await connecting;
  });

  it("refuses to publish an undeclared event, sending nothing", async () => {
    const error = await app
      .publish("order.shipped", {})
      .catch((e: unknown) => e);

    expect(error).toBeInstanceOf(DeclarationError);
    expect(hub.received).toEqual([]);
  });

  it("keeps the app's name", () => {
    expect(app.name).toBe("shop");
  });
});

describe("publish", () => {
  it("returns the hub's receipt", async () => {
    const receipt = await app.publish("order.paid", {
      order: { id: "ord_1" },
    });

    expect(receipt).toEqual({
      id: "evt_01M95W1M3YKGZ538QGFD6HHSN1",
      receivedAt: "2026-12-06T14:27:37.214Z",
    });
    expect(hub.requests("events")[0]).toMatchObject({
      path: "/api/v1/apps/shop/events",
      authorization: "Bearer kpl_test_token",
      body: { event: "order.paid", payload: { order: { id: "ord_1" } } },
    });
  });

  it("publishes the code schema's output, through the typed handle", async () => {
    app.close();
    app = koopla({
      name: "shop",
      manifest: shopManifest(),
      hub: hub.url,
      token: "kpl_t",
    });
    app.action("refund_order", anything(), () => null);
    const orderPaid = app.event(
      "order.paid",
      z.object({
        order: z.object({ id: z.string() }),
        paidAt: z.date().transform((d) => d.toISOString()),
      }),
    );

    await orderPaid.publish({
      order: { id: "ord_1" },
      paidAt: new Date("2026-12-06T10:00:00.000Z"),
    });

    expect(orderPaid.name).toBe("order.paid");
    expect(hub.requests("events")[0]?.body).toEqual({
      event: "order.paid",
      payload: { order: { id: "ord_1" }, paidAt: "2026-12-06T10:00:00.000Z" },
    });
  });

  it("refuses a payload the code's schema refuses, sending nothing", async () => {
    app.close();
    app = koopla({
      name: "shop",
      manifest: shopManifest(),
      hub: hub.url,
      token: "kpl_t",
    });
    app.action("refund_order", anything(), () => null);
    app.event(
      "order.paid",
      standard(() => ({ issues: [{ message: "no", path: ["order"] }] })),
    );
    await app.connect();

    const error = await app.publish("order.paid", {}).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(PayloadInvalidError);
    expect(error).toMatchObject({
      event: "order.paid",
      problems: [{ code: "schema", at: "/order", message: "no" }],
      id: undefined,
    });
    expect(hub.requests("events")).toEqual([]);
  });

  it("refuses a payload the contract refuses, sending nothing", async () => {
    await app.connect();

    const error = await app
      .publish("order.paid", { order: { id: 7 } })
      .catch((e: unknown) => e);

    expect(error).toBeInstanceOf(PayloadInvalidError);
    expect(error).toMatchObject({
      problems: [expect.objectContaining({ code: "schema", at: "/order/id" })],
    });
    expect(hub.requests("events")).toEqual([]);
  });

  it("refuses a payload that isn't JSON, sending nothing", async () => {
    await app.connect();

    const error = await app
      .publish("order.paid", { order: { id: 1n } })
      .catch((e: unknown) => e);

    expect(error).toBeInstanceOf(PayloadInvalidError);
    expect(hub.requests("events")).toEqual([]);
  });
});

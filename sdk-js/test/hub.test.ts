import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HubClient, requestTimeoutMs } from "../src/hub.js";
import {
  ForbiddenError,
  HubError,
  HubUnreachableError,
  KooplaError,
  ManifestInvalidError,
  PayloadInvalidError,
  UnauthenticatedError,
  VersionConflictError,
} from "../src/index.js";
import { FakeHub, problem } from "./support/hub.js";

let hub: FakeHub;
let client: HubClient;
beforeEach(async () => {
  hub = await FakeHub.start();
  client = new HubClient({
    hub: new URL(hub.url),
    token: "kpl_t",
    hubFromDefault: false,
  });
});
afterEach(async () => {
  vi.useRealTimers();
  await hub.stop();
});

describe("HubClient", () => {
  it("publishes a manifest with the token", async () => {
    await client.publishManifest({ app: "shop" });

    expect(hub.requests("manifests")).toEqual([
      expect.objectContaining({
        authorization: "Bearer kpl_t",
        contentType: "application/json",
        body: { app: "shop" },
      }),
    ]);
  });

  it.each([200, 201])("takes %i for a publish", async (status) => {
    hub.answers.set("manifests", { status, body: {} });

    await expect(client.publishManifest({})).resolves.toBeUndefined();
  });

  it("reads the call keys", async () => {
    hub.publicKeys = ["whpk_a", "whpk_b"];

    await expect(client.callKeys()).resolves.toEqual(["whpk_a", "whpk_b"]);
  });

  it("sends a heartbeat as JSON for the app", async () => {
    await client.heartbeat("shop");

    expect(hub.requests("heartbeat")).toEqual([
      expect.objectContaining({
        path: "/api/v1/apps/shop/heartbeat",
        contentType: "application/json",
        authorization: "Bearer kpl_t",
      }),
    ]);
  });

  it("publishes an event and returns the receipt", async () => {
    const receipt = await client.publishEvent("shop", "order.paid", { a: 1 });

    expect(receipt).toEqual({
      id: "evt_01M95W1M3YKGZ538QGFD6HHSN1",
      receivedAt: "2026-12-06T14:27:37.214Z",
    });
    expect(hub.requests("events")).toEqual([
      expect.objectContaining({
        path: "/api/v1/apps/shop/events",
        body: { event: "order.paid", payload: { a: 1 } },
      }),
    ]);
  });
});

describe("the hub's problems", () => {
  it.each([
    [401, "unauthenticated", UnauthenticatedError, {}],
    [403, "forbidden", ForbiddenError, { scope: "events:publish" }],
    [
      409,
      "version_conflict",
      VersionConflictError,
      { app: "shop", version: "2.4.1" },
    ],
    [
      422,
      "manifest_invalid",
      ManifestInvalidError,
      { problems: [{ code: "schema", at: "/app", message: "bad" }] },
    ],
  ] as [
    number,
    string,
    new (...args: never[]) => Error,
    Record<string, unknown>,
  ][])("%i %s → its class", async (status, code, type, extra) => {
    hub.answers.set("manifests", {
      status,
      body: problem(status, code, extra),
    });

    const error = await client.publishManifest({}).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(type);
    expect(error).toBeInstanceOf(KooplaError);
    expect(error).toMatchObject({ code, ...extra });
  });

  it("names koopla pair for a 401", async () => {
    hub.answers.set("call-keys", {
      status: 401,
      body: problem(401, "unauthenticated"),
    });

    const error = await client.callKeys().catch((e: unknown) => e);

    expect((error as Error).message).toContain("koopla pair");
  });

  it("says to bump the version for version_conflict", async () => {
    hub.answers.set("manifests", {
      status: 409,
      body: problem(409, "version_conflict", { app: "shop", version: "2.4.1" }),
    });

    const error = await client.publishManifest({}).catch((e: unknown) => e);

    expect((error as Error).message).toMatch(/version/);
  });

  it("maps event_invalid to PayloadInvalidError with the event's id", async () => {
    const problems = [
      { code: "schema", at: "/payload/order", message: "required" },
    ];
    hub.answers.set("events", {
      status: 422,
      body: problem(422, "event_invalid", { problems, id: "evt_1" }),
    });

    const error = await client
      .publishEvent("shop", "order.paid", {})
      .catch((e: unknown) => e);

    expect(error).toBeInstanceOf(PayloadInvalidError);
    expect(error).toMatchObject({
      code: "payload_invalid",
      event: "order.paid",
      id: "evt_1",
      problems,
    });
  });

  it("maps an unknown code to HubError with the problem", async () => {
    const body = problem(404, "app_not_found");
    hub.answers.set("heartbeat", { status: 404, body });

    const error = await client.heartbeat("shop").catch((e: unknown) => e);

    expect(error).toBeInstanceOf(HubError);
    expect(error).toMatchObject({
      code: "hub_error",
      status: 404,
      problem: body,
    });
  });

  it("maps by code, never by status", async () => {
    hub.answers.set("manifests", {
      status: 401,
      body: problem(401, "something_new"),
    });

    const error = await client.publishManifest({}).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(HubError);
  });
});

describe("an unreachable hub", () => {
  it("is a 5xx, even with a problem", async () => {
    hub.answers.set("manifests", {
      status: 503,
      body: problem(503, "unavailable"),
    });

    const error = await client.publishManifest({}).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(HubUnreachableError);
    expect(error).toMatchObject({
      code: "hub_unreachable",
      hub: hub.url,
      status: 503,
    });
  });

  it("is a 502 with HTML", async () => {
    hub.answers.set("call-keys", {
      status: 502,
      raw: "<html><body>Bad Gateway</body></html>",
    });

    const error = await client.callKeys().catch((e: unknown) => e);

    expect(error).toBeInstanceOf(HubUnreachableError);
    expect(error).toMatchObject({ status: 502 });
  });

  it("is an answer that isn't the expected JSON", async () => {
    hub.answers.set("call-keys", { status: 200, raw: "<html></html>" });

    const error = await client.callKeys().catch((e: unknown) => e);

    expect(error).toBeInstanceOf(HubUnreachableError);
  });

  it("is a 4xx without a problem", async () => {
    hub.answers.set("events", { status: 404, raw: "Not Found" });

    const error = await client
      .publishEvent("shop", "order.paid", {})
      .catch((e: unknown) => e);

    expect(error).toBeInstanceOf(HubUnreachableError);
    expect(error).toMatchObject({ status: 404 });
  });

  it("is a refused connection", async () => {
    const port = await freePort();
    const refused = new HubClient({
      hub: new URL(`http://127.0.0.1:${String(port)}`),
      token: "kpl_t",
      hubFromDefault: false,
    });

    const error = await refused.callKeys().catch((e: unknown) => e);

    expect(error).toBeInstanceOf(HubUnreachableError);
    expect(error).toMatchObject({ status: undefined });
    expect((error as Error).cause).toBeDefined();
  });

  it("names KOOPLA_HUB when the hub is the default", async () => {
    const port = await freePort();
    const refused = new HubClient({
      hub: new URL(`http://127.0.0.1:${String(port)}`),
      token: "kpl_t",
      hubFromDefault: true,
    });

    const error = await refused.callKeys().catch((e: unknown) => e);

    expect((error as Error).message).toContain("KOOPLA_HUB");
  });

  it("is a request that takes 10 seconds", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    hub.answers.set("call-keys", "hang");

    const pending = client.callKeys().catch((e: unknown) => e);
    await vi.waitFor(() => {
      expect(hub.requests("call-keys")).toHaveLength(1);
    });
    await vi.advanceTimersByTimeAsync(requestTimeoutMs);

    const error = await pending;
    expect(requestTimeoutMs).toBe(10_000);
    expect(error).toBeInstanceOf(HubUnreachableError);
    expect((error as Error).message).toMatch(/10 seconds/);
  });
});

async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", resolve);
  });
  const { port } = server.address() as AddressInfo;
  await new Promise<void>((resolve) => {
    server.close(() => {
      resolve();
    });
  });
  return port;
}

// A websocket app on the fake hub (ADR-0031 §7, §10): the handshake, calls
// on the connection, the keep-alive, close codes, reconnecting and the
// connection's states. The timers are shortened through createApp, so the
// fake hub's real sockets run on real time.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  backoffMs,
  createApp,
  type ConnectionState,
  type Timers,
} from "../src/app.js";
import {
  ConfigError,
  ForbiddenError,
  HubUnreachableError,
  KooplaError,
  UnauthenticatedError,
  VersionConflictError,
  type App,
  type Call,
  type KooplaOptions,
} from "../src/index.js";
import { timing } from "../src/socket.js";
import {
  anything,
  deskManifest,
  recordingLogger,
  type RecordingLogger,
} from "./support/app.js";
import { FakeHub, problem, type FakeSocket } from "./support/hub.js";

let hub: FakeHub;
let app: App;
let logger: RecordingLogger;
let failures: number[];
let states: [ConnectionState, KooplaError | undefined][];

const fast: Omit<Timers, "backoffMs"> = {
  pingMs: 40,
  pingTimeoutMs: 40,
  openTimeoutMs: 2_000,
};

function deskApp(
  options: Partial<KooplaOptions> & {
    readonly refund?: (input: unknown, call: Call) => unknown;
  } = {},
  timers: Omit<Timers, "backoffMs"> = { ...fast, pingMs: 60_000 },
): App {
  const { refund, ...rest } = options;
  const made = createApp(
    {
      name: "shop",
      manifest: deskManifest(),
      hub: hub.url,
      token: "kpl_test_token",
      logger,
      ...rest,
    },
    {
      ...timers,
      backoffMs: (n) => {
        failures.push(n);
        return 10;
      },
    },
  );
  made.action(
    "refund_order",
    anything(),
    refund ?? (() => ({ refundId: "rf_1" })),
  );
  made.event("order.paid", anything());
  made.onConnection((state, error) => {
    states.push([state, error]);
  });
  return made;
}

/** Connects, and returns the hub's side of the first connection. */
async function connected(): Promise<FakeSocket> {
  const socket = hub.nextSocket();
  await app.connect();
  return socket;
}

function request(id: string, method: string, params: unknown, attempt = 1) {
  return JSON.stringify({
    jsonrpc: "2.0",
    id,
    method,
    params,
    meta: { rule: "refund-on-cancel", event: "evt_1", attempt },
  });
}

beforeEach(async () => {
  hub = await FakeHub.start();
  logger = recordingLogger();
  failures = [];
  states = [];
  app = deskApp();
});
afterEach(async () => {
  app.close();
  vi.unstubAllGlobals();
  await hub.stop();
});

describe("connect() for a websocket app", () => {
  it("publishes koopla.json, then opens the socket with the token and koopla.v1", async () => {
    const socket = await connected();

    expect(hub.sequence()).toEqual(["manifests"]);
    expect(hub.requests("manifests")[0]?.body).toEqual(deskManifest());
    expect(hub.upgrades).toEqual([
      {
        path: "/api/v1/apps/shop/socket",
        authorization: "Bearer kpl_test_token",
        protocols: ["koopla.v1"],
      },
    ]);
    expect(socket.path).toBe("/api/v1/apps/shop/socket");
    expect(app.connection).toBe("online");
  });

  it("fetches no call keys and sends no heartbeat", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    try {
      app.close();
      app = deskApp({}, { ...fast, pingMs: 60_000 });
      await connected();
      await vi.advanceTimersByTimeAsync(120_000);
    } finally {
      vi.useRealTimers();
    }

    expect(hub.requests("call-keys")).toHaveLength(0);
    expect(hub.requests("heartbeat")).toHaveLength(0);
  });

  it("ignores KOOPLA_APP_URL with one warning, publishing no url", async () => {
    app.close();
    app = deskApp({ url: "https://shop.example/koopla" });
    await connected();

    expect(hub.requests("manifests")[0]?.body).toEqual(deskManifest());
    expect(logger.warnings.map((w) => w.message)).toEqual([
      expect.stringContaining("KOOPLA_APP_URL"),
    ]);
  });

  it("resolves at once when it is online", async () => {
    await connected();
    await app.connect();

    expect(hub.upgrades).toHaveLength(1);
  });

  it("is a ConfigError for transport when there is no global WebSocket", async () => {
    vi.stubGlobal("WebSocket", undefined);

    const error: unknown = await app.connect().catch((e: unknown) => e);

    expect(error).toBeInstanceOf(ConfigError);
    expect(error).toMatchObject({ setting: "transport" });
    expect(app.connection).toBe("closed");
  });

  it("rejects with the first attempt's error, and keeps trying", async () => {
    hub.refuseUpgrades = 503;

    const error: unknown = await app.connect().catch((e: unknown) => e);

    expect(error).toBeInstanceOf(HubUnreachableError);
    expect(app.connection).toBe("offline");
    const socket = hub.nextSocket();
    hub.refuseUpgrades = undefined;
    await socket;
    await vi.waitFor(() => {
      expect(app.connection).toBe("online");
    });
    expect(hub.requests("manifests").length).toBeGreaterThanOrEqual(2);
  });

  it.each([
    [401, "unauthenticated", UnauthenticatedError],
    [403, "forbidden", ForbiddenError],
    [409, "version_conflict", VersionConflictError],
  ] as const)(
    "stops on a %s %s from the publish",
    async (status, code, type) => {
      hub.answers.set("manifests", { status, body: problem(status, code) });

      const error: unknown = await app.connect().catch((e: unknown) => e);

      expect(error).toBeInstanceOf(type);
      expect(app.connection).toBe("closed");
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(hub.requests("manifests")).toHaveLength(1);
      expect(hub.upgrades).toHaveLength(0);
    },
  );

  it("stops on a manifest that doesn't match the code, before the hub", async () => {
    app.close();
    app = deskApp({ name: "store" });

    await expect(app.connect()).rejects.toMatchObject({
      code: "manifest_mismatch",
    });
    expect(app.connection).toBe("closed");
    expect(hub.received).toHaveLength(0);
  });
});

describe("calls on the connection", () => {
  it("runs a call and answers it on its socket", async () => {
    const calls: Call[] = [];
    app.close();
    app = deskApp({
      refund: (_input, call) => {
        calls.push(call);
        return { refundId: "rf_9" };
      },
    });
    const socket = await connected();

    const answer = await socket.send(
      request("call_1", "refund_order", { orderId: "ord_1" }),
    );

    expect(answer).toEqual({
      jsonrpc: "2.0",
      id: "call_1",
      result: { refundId: "rf_9" },
    });
    expect(calls[0]).toMatchObject({
      id: "call_1",
      attempt: 1,
      rule: "refund-on-cancel",
      event: "evt_1",
    });
  });

  it("checks the input against the contract", async () => {
    const socket = await connected();

    const answer = await socket.send(request("call_2", "refund_order", {}));

    expect(answer).toMatchObject({
      id: "call_2",
      error: { code: -32602 },
    });
  });

  it("treats every request from the hub as a call, even one named ping", async () => {
    const socket = await connected();

    const answer = await socket.send(request("call_3", "ping", {}));

    expect(answer).toMatchObject({ id: "call_3", error: { code: -32601 } });
  });

  it("answers a frame that isn't JSON with -32700 and a null id", async () => {
    const socket = await connected();

    const answer = await socket.send("{not json");

    expect(answer).toMatchObject({ id: null, error: { code: -32700 } });
  });

  it("answers several calls in flight, each with its own id", async () => {
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    app.close();
    app = deskApp({
      refund: async (input) => {
        if ((input as { orderId: string }).orderId === "slow") await held;
        return { refundId: (input as { orderId: string }).orderId };
      },
    });
    const socket = await connected();

    socket.sendOnly(request("call_slow", "refund_order", { orderId: "slow" }));
    socket.sendOnly(request("call_fast", "refund_order", { orderId: "fast" }));
    await vi.waitFor(() => {
      expect(socket.answers()).toHaveLength(1);
    });
    release();
    await vi.waitFor(() => {
      expect(socket.answers()).toHaveLength(2);
    });

    expect(socket.answers()).toEqual([
      expect.objectContaining({
        id: "call_fast",
        result: { refundId: "fast" },
      }),
      expect.objectContaining({
        id: "call_slow",
        result: { refundId: "slow" },
      }),
    ]);
  });

  it("drops a replayed attempt with a warning, answering nothing", async () => {
    const socket = await connected();
    await socket.send(request("call_4", "refund_order", { orderId: "ord_1" }));

    socket.sendOnly(request("call_4", "refund_order", { orderId: "ord_1" }));
    await vi.waitFor(() => {
      expect(logger.warnings.map((w) => w.message)).toContainEqual(
        expect.stringContaining("already run"),
      );
    });
    expect(socket.answers()).toHaveLength(1);
  });

  it("aborts a call's signal and drops its answer when the connection closes", async () => {
    let signal: AbortSignal | undefined;
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    app.close();
    app = deskApp({
      refund: async (_input, call) => {
        signal = call.signal;
        await held;
        return { refundId: "rf_1" };
      },
    });
    const socket = await connected();
    socket.sendOnly(request("call_5", "refund_order", { orderId: "ord_1" }));
    await vi.waitFor(() => {
      expect(signal).toBeDefined();
    });

    socket.close(4008);
    await vi.waitFor(() => {
      expect(signal?.aborted).toBe(true);
    });
    release();

    await vi.waitFor(() => {
      expect(logger.warnings.map((w) => w.message)).toContainEqual(
        expect.stringContaining("answer was dropped"),
      );
    });
    expect(socket.answers()).toHaveLength(0);
  });
});

describe("the keep-alive", () => {
  it("uses the spec's timers by default", () => {
    expect(timing).toEqual({
      pingMs: 30_000,
      pingTimeoutMs: 10_000,
      openTimeoutMs: 10_000,
    });
  });

  it("pings the hub every pingMs", async () => {
    app.close();
    app = deskApp({}, fast);
    const socket = await connected();

    await vi.waitFor(() => {
      expect(socket.pings().length).toBeGreaterThanOrEqual(2);
    });
    expect(socket.pings()[0]).toEqual({
      jsonrpc: "2.0",
      id: "ping_1",
      method: "ping",
    });
    expect(app.connection).toBe("online");
  });

  it("reconnects when a ping gets no answer", async () => {
    hub.answerPings = false;
    app.close();
    app = deskApp({}, fast);
    const first = await connected();
    const second = hub.nextSocket();

    expect(await first.closed).toMatchObject({ code: 1000 });
    hub.answerPings = true;
    await second;

    await vi.waitFor(() => {
      expect(app.connection).toBe("online");
    });
    const offline = states.find(([s]) => s === "offline");
    expect(offline?.[1]).toBeInstanceOf(HubUnreachableError);
    expect(offline?.[1]?.message).toContain("ping");
  });
});

describe("reconnecting", () => {
  it("backs off from 1 s, doubling to 60 s, times 0.5 to 1", () => {
    expect([0, 1, 2, 5, 6, 10].map((n) => backoffMs(n, () => 1))).toEqual([
      1_000, 2_000, 4_000, 32_000, 60_000, 60_000,
    ]);
    expect(backoffMs(0, () => 0)).toBe(500);
    expect(backoffMs(6, () => 0)).toBe(30_000);
  });

  it.each([1001, 1011, 4008, 4009])(
    "reconnects after the hub closes with %s, publishing again",
    async (code) => {
      const first = await connected();
      const second = hub.nextSocket();

      first.close(code);
      await second;
      await vi.waitFor(() => {
        expect(app.connection).toBe("online");
      });

      expect(hub.sequence()).toEqual(["manifests", "manifests"]);
      expect(states.map(([s]) => s)).toEqual([
        "connecting",
        "online",
        "offline",
        "connecting",
        "online",
      ]);
    },
  );

  it("reconnects when the connection is lost", async () => {
    const first = await connected();
    const second = hub.nextSocket();

    first.drop();
    await second;

    expect(states.find(([s]) => s === "offline")?.[1]).toBeInstanceOf(
      HubUnreachableError,
    );
  });

  it.each([1002, 1003, 1009])(
    "logs an error after %s, and reconnects",
    async (code) => {
      const first = await connected();
      const second = hub.nextSocket();

      first.close(code);
      await second;

      expect(logger.errors.map((e) => e.message)).toEqual([
        expect.stringContaining(String(code)),
      ]);
    },
  );

  it("counts failures in a row, and starts over once a session answered a ping", async () => {
    app.close();
    app = deskApp({}, fast);
    hub.refuseUpgrades = 503;
    await app.connect().catch(() => undefined);
    await vi.waitFor(() => {
      expect(failures.length).toBeGreaterThanOrEqual(3);
    });
    expect(failures.slice(0, 3)).toEqual([0, 1, 2]);

    const socket = hub.nextSocket();
    hub.refuseUpgrades = undefined;
    const open = await socket;
    await vi.waitFor(() => {
      expect(open.pings().length).toBeGreaterThanOrEqual(1);
    });
    await new Promise((resolve) => setTimeout(resolve, 20));
    const before = failures.length;
    open.close(4008);
    await vi.waitFor(() => {
      expect(failures.length).toBe(before + 1);
    });

    expect(failures.at(-1)).toBe(0);
  });

  it.each([
    [4001, UnauthenticatedError],
    [4003, ForbiddenError],
  ] as const)("stops after %s, closed with its error", async (code, type) => {
    const socket = await connected();

    socket.close(code, "gone");
    await vi.waitFor(() => {
      expect(app.connection).toBe("closed");
    });
    await new Promise((resolve) => setTimeout(resolve, 50));

    expect(states.at(-1)?.[1]).toBeInstanceOf(type);
    expect(hub.upgrades).toHaveLength(1);
  });

  it("connects anew after a fatal stop when connect() runs again", async () => {
    const socket = await connected();
    socket.close(4001);
    await vi.waitFor(() => {
      expect(app.connection).toBe("closed");
    });

    const next = hub.nextSocket();
    await app.connect();
    await next;

    expect(app.connection).toBe("online");
  });
});

describe("close()", () => {
  it("closes the socket with 1000 and stops reconnecting", async () => {
    const socket = await connected();

    app.close();

    expect(await socket.closed).toMatchObject({ code: 1000 });
    expect(app.connection).toBe("closed");
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(hub.upgrades).toHaveLength(1);
  });

  it("stops a backoff at once", async () => {
    hub.refuseUpgrades = 503;
    await app.connect().catch(() => undefined);

    app.close();
    await new Promise((resolve) => setTimeout(resolve, 50));

    expect(app.connection).toBe("closed");
    expect(hub.upgrades).toHaveLength(1);
  });

  it("rejects a connect() still waiting", async () => {
    hub.answers.set("manifests", "hang");

    const pending = app.connect();
    await vi.waitFor(() => {
      expect(hub.requests("manifests")).toHaveLength(1);
    });
    app.close();

    await expect(pending).rejects.toBeInstanceOf(HubUnreachableError);
  });
});

describe("publish for a websocket app", () => {
  it("publishes koopla.json once, then the event, without the socket", async () => {
    await app.publish("order.paid", { order: { id: "ord_1" } });
    await app.publish("order.paid", { order: { id: "ord_2" } });

    expect(hub.sequence()).toEqual(["manifests", "events", "events"]);
    expect(hub.upgrades).toHaveLength(0);
    expect(app.connection).toBe("idle");
  });

  it("doesn't publish koopla.json again once connected", async () => {
    await connected();

    await app.publish("order.paid", { order: { id: "ord_1" } });

    expect(hub.sequence()).toEqual(["manifests", "events"]);
  });
});

describe("app.fetch for a websocket app", () => {
  it("refuses with 503, since calls come on the connection", async () => {
    const response = await app.fetch(
      new Request("https://shop.example/koopla", {
        method: "POST",
        body: "{}",
      }),
    );

    expect(response.status).toBe(503);
    expect(hub.received).toHaveLength(0);
  });
});

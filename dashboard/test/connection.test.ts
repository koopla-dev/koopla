// @vitest-environment node
// The connection state machine, through every row of ADR-0008 §6's table,
// on fake timers with a fake hub behind fetch.
import type { Hub, Topic } from "@koopla/spec/types";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type Mock,
} from "vitest";
import { Connection, TIMING, type HubStatus } from "../src/live/connection.js";

const hub: Hub = {
  name: "hub.local",
  version: "0.1.0",
  health: { status: "ok", checks: [{ name: "store", status: "ok" }] },
  you: { kind: "operator", role: "owner", member: null },
};
const hubData = `data: ${JSON.stringify({ type: "hub", hub })}\n\n`;

/** One request the connection made, and controls for the fake hub's answer. */
interface Call {
  at: number;
  /** Answers with headers and an open body. */
  open(status?: number): void;
  /** Writes to the open body. */
  send(text: string): void;
  /** Ends the body, as the hub does on shutdown. */
  end(): void;
  /** Fails the request before any answer, as a refused connection does. */
  refuse(): void;
  aborted: boolean;
}

class FakeNetwork {
  online = true;
  private listener: ((online: boolean) => void) | undefined;
  isOnline = () => this.online;
  subscribe = (fn: (online: boolean) => void) => {
    this.listener = fn;
    return () => (this.listener = undefined);
  };
  set(online: boolean) {
    this.online = online;
    this.listener?.(online);
  }
}

let calls: Call[];
let network: FakeNetwork;
let conn: Connection;
let onHub: Mock<(hub: Hub, first: boolean) => void>;
let onInvalidate: Mock<(topics: Topic[]) => void>;
const t0 = Date.UTC(2026, 11, 6, 14, 27, 0);

function fakeFetch(
  _url: string | URL | Request,
  init?: RequestInit,
): Promise<Response> {
  return new Promise((resolve, reject) => {
    let controller: ReadableStreamDefaultController<Uint8Array> | undefined;
    const enc = new TextEncoder();
    const call: Call = {
      at: Date.now(),
      aborted: false,
      open(status = 200) {
        const body = new ReadableStream<Uint8Array>({
          start: (c) => (controller = c),
        });
        resolve(
          new Response(body, {
            status,
            headers: { "Content-Type": "text/event-stream" },
          }),
        );
      },
      send: (text) => controller?.enqueue(enc.encode(text)),
      end: () => controller?.close(),
      refuse: () => {
        reject(new TypeError("Failed to fetch"));
      },
    };
    init?.signal?.addEventListener("abort", () => {
      call.aborted = true;
      const err = new DOMException("aborted", "AbortError");
      reject(err);
      try {
        controller?.error(err);
      } catch {
        // already closed
      }
    });
    calls.push(call);
  });
}

const last = () => {
  const call = calls.at(-1);
  if (!call) throw new Error("no request was made");
  return call;
};
const status = (): HubStatus => conn.getStatus();
const tick = (ms: number) => vi.advanceTimersByTimeAsync(ms);
/** Answers the latest request with a working stream and the hub message. */
async function connect() {
  last().open();
  last().send(hubData);
  await tick(0);
}
/** Drops the open stream and returns when it happened. */
async function drop(): Promise<number> {
  last().end();
  await tick(0);
  return Date.now();
}

beforeEach(() => {
  vi.useFakeTimers({ now: t0 });
  calls = [];
  network = new FakeNetwork();
  onHub = vi.fn();
  onInvalidate = vi.fn();
  conn = new Connection({
    url: "/api/v1/stream",
    fetch: fakeFetch,
    network,
    onHub,
    onInvalidate,
  });
});

afterEach(() => {
  conn.stop();
  vi.useRealTimers();
});

describe("the first connection", () => {
  it("is connecting until the first hub message", async () => {
    conn.start();
    expect(status().phase).toBe("connecting");
    last().open();
    await tick(0);
    expect(status().phase).toBe("connecting");
    last().send(hubData);
    await tick(0);
    expect(status()).toMatchObject({
      phase: "online",
      hub,
      lastReceivedAt: t0,
      attempting: false,
    });
    expect(onHub).toHaveBeenCalledWith(hub, true);
  });

  it("counts a 5 s wait for headers as a failed attempt", async () => {
    conn.start();
    await tick(5000);
    expect(calls[0]?.aborted).toBe(true);
    expect(status()).toMatchObject({
      phase: "connecting",
      attempting: false,
      nextAttemptAt: t0 + 5000 + 1000,
    });
  });

  it("is lost after 3 failed attempts", async () => {
    conn.start();
    last().refuse();
    await tick(0);
    await tick(1000);
    last().refuse();
    await tick(0);
    expect(status().phase).toBe("connecting");
    await tick(2000);
    last().refuse();
    await tick(0);
    expect(status().phase).toBe("lost");
  });
});

describe("messages", () => {
  it("passes on later hub messages and invalidations, and ignores what it doesn't know", async () => {
    conn.start();
    await connect();
    last().send('data: {"type":"invalidate","topics":["apps"]}\n\n');
    last().send('data: {"type":"replay","x":1}\n\ndata: not json\n\n');
    const degraded = { ...hub, health: { status: "degraded", checks: [] } };
    last().send(`data: ${JSON.stringify({ type: "hub", hub: degraded })}\n\n`);
    await tick(0);
    expect(onInvalidate).toHaveBeenCalledExactlyOnceWith(["apps"]);
    expect(onHub).toHaveBeenLastCalledWith(degraded, false);
    expect(status().hub).toEqual(degraded);
  });

  it("hands activity rows and gaps to every activity listener", async () => {
    const a = vi.fn();
    const b = vi.fn();
    conn.subscribeActivity(a);
    const stop = conn.subscribeActivity(b);
    conn.start();
    await connect();
    const row = { id: "evt_1", changes: 2 };
    last().send(
      `data: ${JSON.stringify({ type: "activity", events: [row] })}\n\n`,
    );
    await tick(0);
    stop();
    last().send('data: {"type":"activity","gap":true,"events":[]}\n\n');
    last().send('data: {"type":"activity"}\n\n');
    await tick(0);
    expect(a.mock.calls).toEqual([
      [[row], false],
      [[], true],
    ]);
    expect(b).toHaveBeenCalledExactlyOnceWith([row], false);
  });

  it("records the last time anything arrived, keep-alives included", async () => {
    conn.start();
    await connect();
    await tick(15_000);
    last().send(": keep-alive\n\n");
    await tick(0);
    expect(status().lastReceivedAt).toBe(t0 + 15_000);
  });
});

describe("after a drop", () => {
  it("shows nothing for a blip shorter than 2 s", async () => {
    conn.start();
    await connect();
    const seen = new Set<string>();
    conn.subscribe(() => seen.add(status().phase));
    await drop();
    await tick(1000);
    await connect();
    expect([...seen]).not.toContain("reconnecting");
    expect(status()).toMatchObject({ phase: "online", restored: false });
    expect(onHub).toHaveBeenLastCalledWith(hub, true);
  });

  it("is reconnecting after 2 s down, with when it went down and the next try", async () => {
    conn.start();
    await connect();
    const downAt = await drop();
    await tick(1000);
    last().refuse();
    await tick(1000);
    expect(status()).toMatchObject({
      phase: "reconnecting",
      downSince: downAt,
      nextAttemptAt: downAt + 1000 + 2000,
      lastReceivedAt: t0,
    });
  });

  it("is lost after 15 s down even while attempts hang", async () => {
    conn.start();
    await connect();
    const downAt = await drop();
    await tick(14_999);
    expect(status().phase).toBe("reconnecting");
    await tick(1);
    expect(status()).toMatchObject({ phase: "lost", downSince: downAt });
  });

  it("treats 40 s without a byte as a drop", async () => {
    conn.start();
    await connect();
    await tick(39_999);
    expect(calls).toHaveLength(1);
    last().send(": keep-alive\n\n");
    await tick(39_999);
    expect(last().aborted).toBe(false);
    await tick(1);
    expect(calls[0]?.aborted).toBe(true);
    await tick(1000);
    expect(calls).toHaveLength(2);
  });

  it("treats a 5xx as a failed attempt", async () => {
    conn.start();
    await connect();
    await drop();
    await tick(1000);
    last().open(503);
    await tick(0);
    expect(status()).toMatchObject({
      attempting: false,
      nextAttemptAt: Date.now() + 2000,
    });
  });

  it("shows Back online for 4 s after it had shown a problem", async () => {
    conn.start();
    await connect();
    await drop();
    await tick(3000);
    expect(status().phase).toBe("reconnecting");
    await connect();
    expect(status()).toMatchObject({
      phase: "online",
      restored: true,
      downSince: undefined,
    });
    await tick(4000);
    expect(status().restored).toBe(false);
  });
});

describe("the delays between attempts", () => {
  it("follow 1, 2, 4, 8, 16, 30, 30 s", async () => {
    conn.start();
    await connect();
    await drop();
    const want = [1000, 2000, 4000, 8000, 16_000, 30_000, 30_000];
    for (const delay of want) {
      const before = calls.length;
      await tick(delay - 1);
      expect(calls).toHaveLength(before);
      await tick(1);
      expect(calls).toHaveLength(before + 1);
      last().refuse();
      await tick(0);
    }
  });
});

describe("retryNow", () => {
  it("cancels the wait and tries at once, attempting until that try ends", async () => {
    conn.start();
    await connect();
    await drop();
    await tick(1000);
    last().refuse();
    await tick(0);
    expect(calls).toHaveLength(2);
    conn.retryNow();
    expect(calls).toHaveLength(3);
    expect(status()).toMatchObject({
      attempting: true,
      nextAttemptAt: undefined,
    });
    conn.retryNow(); // ignored while attempting
    expect(calls).toHaveLength(3);
    last().refuse();
    await tick(0);
    expect(status().attempting).toBe(false);
  });
});

describe("retryNow, detached from the connection", () => {
  it("works when passed around as a callback, as the banner's button does", async () => {
    conn.start();
    await connect();
    await drop();
    const { retryNow } = conn;
    retryNow();
    expect(calls).toHaveLength(2);
  });
});

describe("the browser's network", () => {
  it("is lost at once when the browser goes offline, and tries nothing until it is back", async () => {
    conn.start();
    await connect();
    network.set(false);
    await tick(0);
    expect(status()).toMatchObject({
      phase: "lost",
      browserOffline: true,
      nextAttemptAt: undefined,
      downSince: t0,
    });
    await tick(120_000);
    expect(calls).toHaveLength(1);
    network.set(true);
    expect(calls).toHaveLength(2);
    expect(status().browserOffline).toBe(false);
  });

  it("starts lost when the browser is offline", () => {
    network.online = false;
    conn.start();
    expect(status()).toMatchObject({ phase: "lost", browserOffline: true });
    expect(calls).toHaveLength(0);
  });
});

describe("settling the first attempt", () => {
  it("is unsettled until the first attempt ends", async () => {
    conn.start();
    expect(status().settled).toBe(false);
    await tick(TIMING.connectTimeoutMs - 1);
    expect(status().settled).toBe(false);
    await tick(1);
    expect(status()).toMatchObject({ settled: true, phase: "connecting" });
  });

  it.each([
    ["a hub message", connect],
    [
      "a refusal",
      async () => {
        last().open(401);
        await tick(0);
      },
    ],
    [
      "a failure",
      async () => {
        last().refuse();
        await tick(0);
      },
    ],
  ])("settles on %s", async (_, end) => {
    conn.start();
    await end();
    expect(status().settled).toBe(true);
  });

  it("settles at once when the browser starts offline", () => {
    network.online = false;
    conn.start();
    expect(status().settled).toBe(true);
  });
});

describe("signing out and in (BORG-445 sign-in spec §2)", () => {
  it.each([401, 403])(
    "is signed out on a %i, and retries nothing",
    async (code) => {
      conn.start();
      last().open(code);
      await tick(120_000);
      expect(calls).toHaveLength(1);
      expect(status()).toMatchObject({
        phase: "signedOut",
        sessionEnded: false,
        downSince: undefined,
        nextAttemptAt: undefined,
      });
    },
  );

  it("ends the session when a signed-in stream is refused, and keeps the hub's name", async () => {
    conn.start();
    await connect();
    // ADR-0007 §7: the hub closes the stream, and the next attempt gets 401.
    await drop();
    await tick(TIMING.retryDelaysMs[0]);
    last().open(401);
    await tick(0);
    expect(status()).toMatchObject({
      phase: "signedOut",
      sessionEnded: true,
      hub,
    });
    await tick(120_000);
    expect(calls).toHaveLength(2);
  });

  it("is never Reconnecting or lost on the way out after a short drop", async () => {
    conn.start();
    await connect();
    await drop();
    await tick(TIMING.retryDelaysMs[0]);
    last().open(401);
    await tick(TIMING.lostAfterMs * 2);
    expect(status().phase).toBe("signedOut");
  });

  it("is signed out by an API 401, which ends the open stream", async () => {
    conn.start();
    await connect();
    conn.signOut();
    expect(last().aborted).toBe(true);
    expect(status()).toMatchObject({ phase: "signedOut", sessionEnded: true });
    await tick(120_000);
    expect(calls).toHaveLength(1);
  });

  it("connects again at once after signing in, as on a first load", async () => {
    conn.start();
    last().open(401);
    await tick(0);
    conn.signedIn();
    expect(calls).toHaveLength(2);
    expect(status()).toMatchObject({ phase: "connecting", attempting: true });
    await connect();
    expect(status()).toMatchObject({
      phase: "online",
      restored: false,
      sessionEnded: false,
    });
  });

  it("is lost as usual when the hub can't be reached after signing in", async () => {
    conn.start();
    last().open(401);
    await tick(0);
    conn.signedIn();
    last().refuse();
    await tick(TIMING.lostAfterMs);
    expect(status().phase).toBe("lost");
  });

  it("ignores signedIn and recheck while signed in", async () => {
    conn.start();
    await connect();
    conn.signedIn();
    conn.recheck();
    expect(calls).toHaveLength(1);
    expect(status().phase).toBe("online");
  });

  it("rechecks silently: a refusal or a failure changes nothing", async () => {
    conn.start();
    await connect();
    conn.signOut();
    const before = status();
    conn.recheck();
    expect(calls).toHaveLength(2);
    last().open(401);
    await tick(0);
    expect(status()).toEqual({ ...before, attempting: false });
    conn.recheck();
    last().refuse();
    await tick(120_000);
    expect(status()).toEqual({ ...before, attempting: false });
    expect(calls).toHaveLength(3);
  });

  it("comes back online when a recheck finds a session from another tab", async () => {
    conn.start();
    last().open(401);
    await tick(0);
    conn.recheck();
    await connect();
    expect(status()).toMatchObject({ phase: "online", sessionEnded: false });
  });

  it("doesn't recheck while an attempt is under way", () => {
    conn.start();
    conn.signOut();
    conn.recheck();
    conn.recheck();
    expect(calls).toHaveLength(2);
  });

  it("stays signed out when the browser goes offline and back", async () => {
    conn.start();
    last().open(401);
    await tick(0);
    network.set(false);
    network.set(true);
    expect(status()).toMatchObject({
      phase: "signedOut",
      browserOffline: false,
    });
    expect(calls).toHaveLength(1);
  });
});

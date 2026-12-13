// The live stream (ADR-0036 §5) and the reads koopla dev needs, on a fake
// fetch. Every message and body here is checked against hub-api.schema.json.
import type {
  EventSummary,
  EventStats,
  Hub,
  RuleStates,
  SignInLink,
} from "@koopla/spec/types";
import { checkHubAPI } from "@koopla/spec/validate";
import { describe, expect, it } from "vitest";
import {
  HubClient,
  SseParser,
  StreamDecoder,
  TokenRefusedError,
  streamEventsOf,
  type StreamEvent,
} from "../../src/hub/index.js";
import { HubUnreachableError } from "../../src/kit/index.js";
import type { Fetch } from "../../src/router/index.js";
import { problem, scriptedHub } from "../support/hub.js";

const HUB_URL = "http://localhost:7400";
const hub: Hub = {
  name: "koopla dev",
  version: "0.2.0",
  health: { status: "ok", checks: [] },
  you: { kind: "operator", role: "owner", member: null },
};
const row: EventSummary = {
  id: "evt_01KC2D4F6H8J0K2M4N6P8Q0R2S",
  app: "shop",
  event: "order.paid",
  receivedAt: "2026-12-12T14:28:03.214Z",
  valid: true,
  status: "unmatched",
  changes: 0,
  deliveries: [],
};

const data = (message: object): string =>
  `data: ${JSON.stringify(message)}\n\n`;

describe("SseParser", () => {
  it("joins data lines, skips comments and waits for the blank line", () => {
    const parser = new SseParser();
    expect(parser.push(": keep-alive\n\ndata: a\ndata:b\n")).toEqual([]);
    expect(parser.push("\n")).toEqual(["a\nb"]);
  });

  it("handles any line ending, even \\r\\n split across two reads", () => {
    const parser = new SseParser();
    expect(parser.push("data: one\r")).toEqual([]);
    expect(parser.push("\n\r\ndata: two\r\r")).toEqual(["one", "two"]);
  });
});

describe("streamEventsOf", () => {
  it("reads hub, invalidate and activity messages", () => {
    expect(streamEventsOf(JSON.stringify({ type: "hub", hub }))).toEqual([
      { kind: "hub", hub },
    ]);
    expect(
      streamEventsOf(
        JSON.stringify({ type: "invalidate", topics: ["apps", "rules"] }),
      ),
    ).toEqual([{ kind: "invalidate", topics: ["apps", "rules"] }]);
    expect(
      streamEventsOf(JSON.stringify({ type: "activity", events: [row] })),
    ).toEqual([{ kind: "activity", events: [row] }]);
  });

  it("puts a gap before the rows that came with it, and alone when there are none", () => {
    expect(
      streamEventsOf(
        JSON.stringify({ type: "activity", gap: true, events: [row] }),
      ),
    ).toEqual([{ kind: "gap" }, { kind: "activity", events: [row] }]);
    expect(
      streamEventsOf(
        JSON.stringify({ type: "activity", gap: true, events: [] }),
      ),
    ).toEqual([{ kind: "gap" }]);
  });

  it("ignores types it doesn't know, broken JSON and messages that break the schema", () => {
    expect(streamEventsOf(JSON.stringify({ type: "later" }))).toEqual([]);
    expect(streamEventsOf("{")).toEqual([]);
    expect(streamEventsOf("null")).toEqual([]);
    expect(
      streamEventsOf(JSON.stringify({ type: "invalidate", topics: [] })),
    ).toEqual([]);
  });
});

describe("StreamDecoder", () => {
  it("decodes bytes split anywhere, a multi-byte character included", () => {
    const named = { ...row, event: "commande.payée" };
    const bytes = new TextEncoder().encode(
      data({ type: "hub", hub }) + data({ type: "activity", events: [named] }),
    );
    const decoder = new StreamDecoder();
    const out: StreamEvent[] = [];
    for (let i = 0; i < bytes.length; i += 7)
      out.push(...decoder.push(bytes.slice(i, i + 7)));
    expect(out).toEqual([
      { kind: "hub", hub },
      { kind: "activity", events: [named] },
    ]);
  });
});

/** A fetch whose GET /api/v1/stream answers with a body the test writes. */
function streamingHub(): {
  readonly fetch: Fetch;
  readonly write: (text: string) => void;
  readonly end: () => void;
  readonly fail: () => void;
  readonly init: () => RequestInit | undefined;
} {
  let controller: ReadableStreamDefaultController<Uint8Array> | undefined;
  let seen: RequestInit | undefined;
  const body = new ReadableStream<Uint8Array>({
    start(c) {
      controller = c;
    },
  });
  return {
    fetch: (url, init) => {
      expect(url).toBe(`${HUB_URL}/api/v1/stream`);
      seen = init;
      return Promise.resolve(
        new Response(body, {
          status: 200,
          headers: { "content-type": "text/event-stream" },
        }),
      );
    },
    write: (text) => controller?.enqueue(new TextEncoder().encode(text)),
    end: () => controller?.close(),
    fail: () => controller?.error(new TypeError("terminated")),
    init: () => seen,
  };
}

const client = (fetch: Fetch, signal = new AbortController().signal) =>
  new HubClient(HUB_URL, {
    fetch,
    signal,
    command: "dev",
    token: "kpl_op_secret",
  });

const timeout = { timeout: 5000 };

describe("HubClient.stream", () => {
  it("yields the stream's messages with the operator token, until the hub ends it", async () => {
    const fake = streamingHub();
    const messages = await client(fake.fetch).stream(
      new AbortController().signal,
      timeout,
    );
    fake.write(data({ type: "hub", hub }) + ": keep-alive\n\n");
    fake.write(data({ type: "invalidate", topics: ["apps"] }));
    fake.end();
    const got: StreamEvent[] = [];
    for await (const message of messages) got.push(message);
    expect(got).toEqual([
      { kind: "hub", hub },
      { kind: "invalidate", topics: ["apps"] },
    ]);
    const headers = fake.init()?.headers as Record<string, string>;
    expect(headers["authorization"]).toBe("Bearer kpl_op_secret");
    expect(headers["accept"]).toBe("text/event-stream");
  });

  it("ends quietly when the caller aborts it", async () => {
    const fake = streamingHub();
    const stop = new AbortController();
    const messages = await client(fake.fetch).stream(stop.signal, timeout);
    fake.write(data({ type: "hub", hub }));
    const got: StreamEvent[] = [];
    for await (const message of messages) {
      got.push(message);
      stop.abort();
    }
    expect(got).toEqual([{ kind: "hub", hub }]);
  });

  it("fails with HubUnreachableError when the body breaks off", async () => {
    const fake = streamingHub();
    const messages = await client(fake.fetch).stream(
      new AbortController().signal,
      timeout,
    );
    fake.fail();
    const read = async () => {
      for await (const message of messages) expect(message).toBeDefined();
    };
    await expect(read()).rejects.toBeInstanceOf(HubUnreachableError);
  });

  it("refuses the stream with TokenRefusedError on 401", async () => {
    const { fetch } = scriptedHub({
      [`${HUB_URL}/api/v1/stream`]: {
        status: 401,
        body: problem(401, "unauthenticated", "Send a token."),
      },
    });
    await expect(
      client(fetch).stream(new AbortController().signal, timeout),
    ).rejects.toBeInstanceOf(TokenRefusedError);
  });

  it("is unreachable when nothing answers", async () => {
    const { fetch } = scriptedHub({});
    await expect(
      client(fetch).stream(new AbortController().signal, timeout),
    ).rejects.toBeInstanceOf(HubUnreachableError);
  });
});

describe("koopla dev's reads", () => {
  const stats: EventStats = {
    at: "2026-12-12T14:40:07.000Z",
    range: "15m",
    bucketSeconds: 15,
    buckets: [],
    events: 1204,
    failed: 41,
    deliveredFirstTry: null,
  };
  const states: RuleStates = {
    rules: [
      {
        rule: "invoice-on-order",
        state: "running",
        pauses: [],
        pins: [],
        held: 0,
      },
    ],
  };
  const link: SignInLink = {
    secret: `kpl_link_${"a".repeat(64)}`,
    expiresAt: "2026-12-12T14:41:07.000Z",
  };

  it("bodies used here pass the schema", () => {
    expect(checkHubAPI("EventStats", stats)).toEqual([]);
    expect(checkHubAPI("RuleStates", states)).toEqual([]);
    expect(checkHubAPI("SignInLink", link)).toEqual([]);
  });

  it("asks for a page with only the parameters given", async () => {
    const { fetch, requests } = scriptedHub({
      [`${HUB_URL}/api/v1/events?on=shop.order.paid&limit=1`]: {
        status: 200,
        body: { events: [row], next: null },
      },
      [`${HUB_URL}/api/v1/event-stats?range=15m`]: { status: 200, body: stats },
      [`${HUB_URL}/api/v1/rules/state`]: { status: 200, body: states },
      [`${HUB_URL}/api/v1/apps`]: { status: 200, body: { apps: [] } },
    });
    const c = client(fetch);
    expect(
      await c.events({ on: "shop.order.paid", limit: 1 }, timeout),
    ).toEqual({ events: [row], next: null });
    expect(await c.eventStats({ range: "15m" }, timeout)).toEqual(stats);
    expect(await c.ruleStates(timeout)).toEqual(states);
    expect(await c.apps(timeout)).toEqual({ apps: [] });
    expect(requests.map((r) => r.method)).toEqual(["GET", "GET", "GET", "GET"]);
  });

  it("creates a sign-in link with a POST", async () => {
    const { fetch, requests } = scriptedHub({
      [`${HUB_URL}/api/v1/sign-in-links`]: { status: 201, body: link },
    });
    expect(
      await client(fetch).signInLink({ ...timeout, failed: "Couldn't open" }),
    ).toEqual(link);
    expect(requests[0]?.method).toBe("POST");
  });

  it("refuses a sign-in link that isn't one", async () => {
    const { fetch } = scriptedHub({
      [`${HUB_URL}/api/v1/sign-in-links`]: { status: 201, body: { no: 1 } },
    });
    await expect(
      client(fetch).signInLink({ ...timeout, failed: "Couldn't open" }),
    ).rejects.toThrow("Couldn't open");
  });
});

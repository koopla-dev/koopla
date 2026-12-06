// Every row of ADR-0011 §5, through app.fetch against the fake hub.
import { readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ActionError, koopla, type App, type Call } from "../src/index.js";
import { maxBodyBytes } from "../src/serve.js";
import {
  anything,
  json,
  recordingLogger,
  shopApp,
  shopManifest,
  standard,
  type RecordingLogger,
} from "./support/app.js";
import { FakeHub, newKeyPair, problem } from "./support/hub.js";

let hub: FakeHub;
let app: App;
let logger: RecordingLogger;
let refund: (input: unknown) => unknown;

beforeEach(async () => {
  hub = await FakeHub.start();
  refund = () => ({ refundId: "rf_1" });
  ({ app, logger } = shopApp(hub, { refund: (input) => refund(input) }));
});
afterEach(async () => {
  app.close();
  vi.useRealTimers();
  await hub.stop();
});

const params = { orderId: "ord_1" };

describe("step 1: the method", () => {
  it.each(["GET", "PUT"])("answers %s with 405 and Allow", async (method) => {
    const response = await app.fetch(
      new Request("https://shop.example/koopla", { method }),
    );

    expect(response.status).toBe(405);
    expect(response.headers.get("allow")).toBe("POST");
  });
});

describe("step 2: the connection", () => {
  it("connects on the first call", async () => {
    const response = await app.fetch(
      await hub.call("shop", "refund_order", params),
    );

    expect(response.status).toBe(200);
    expect(hub.sequence().slice(0, 2)).toEqual(["manifests", "call-keys"]);
  });

  it("answers 503 not_connected when it can't connect, and logs why", async () => {
    hub.answers.set("manifests", { status: 503 });

    const response = await app.fetch(
      await hub.call("shop", "refund_order", params),
    );

    expect(response.status).toBe(503);
    expect(response.headers.get("content-type")).toBe(
      "application/problem+json",
    );
    expect(await json(response)).toMatchObject({
      status: 503,
      code: "not_connected",
    });
    expect(logger.errors).toHaveLength(1);
  });
});

describe("step 3: the body's size", () => {
  it("takes a body of exactly 1 MiB", async () => {
    const response = await app.fetch(
      await hub.signedRequest("shop", callOfSize(maxBodyBytes)),
    );

    expect(maxBodyBytes).toBe(1024 * 1024);
    expect(response.status).toBe(200);
  });

  it("answers 413 for one byte more", async () => {
    const response = await app.fetch(
      await hub.signedRequest("shop", callOfSize(maxBodyBytes + 1)),
    );

    expect(response.status).toBe(413);
    expect(await json(response)).toMatchObject({ code: "too_large" });
  });
});

describe("step 4: the signature", () => {
  /** A fixed clock, so a timestamp's distance from it can't drift. */
  const now = 1_796_570_415;
  const frozen = () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(now * 1000);
  };

  it("answers 401 signature_invalid for each VerifyCode", async () => {
    frozen();
    await app.connect();
    const body = callBody("refund_order", params);
    const good = await hub.signedRequest("shop", body);
    const cases: [string, Request][] = [
      ["missing_header", withHeader(good, body, "webhook-signature", null)],
      ["invalid_timestamp", withHeader(good, body, "webhook-timestamp", "01")],
      [
        "timestamp_too_old",
        await hub.signedRequest("shop", body, { timestamp: now - 301 }),
      ],
      [
        "timestamp_too_new",
        await hub.signedRequest("shop", body, { timestamp: now + 301 }),
      ],
      [
        "no_matching_signature",
        await hub.signedRequest("shop", body, { endpoint: "invoicer" }),
      ],
    ];

    for (const [reason, request] of cases) {
      const response = await app.fetch(request);

      expect(response.status, reason).toBe(401);
      expect(await json(response)).toMatchObject({
        status: 401,
        code: "signature_invalid",
        reason,
      });
    }
  });

  it.each([
    ["5 minutes old", now - 300],
    ["5 minutes ahead", now + 300],
  ])("takes a timestamp %s", async (_name, timestamp) => {
    frozen();
    await app.connect();

    const response = await app.fetch(
      await hub.signedRequest("shop", callBody("refund_order", params), {
        timestamp,
      }),
    );

    expect(response.status).toBe(200);
  });

  it("checks the signature before it parses the body", async () => {
    await app.connect();
    const request = await hub.signedRequest("shop", "not json", {
      endpoint: "invoicer",
    });

    const response = await app.fetch(request);

    expect(response.status).toBe(401);
  });

  it("fetches the keys again for an unknown key, and not twice within a minute", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    await app.connect();
    const rotated = await newKeyPair();
    hub.publicKeys = [rotated.publicKey];
    const signed = () =>
      hub.call("shop", "refund_order", params, {
        secretKey: rotated.secretKey,
        id: `call_${String(Math.random()).slice(2)}`,
      });

    expect((await app.fetch(await signed())).status).toBe(200);
    expect(hub.requests("call-keys")).toHaveLength(2);

    hub.publicKeys = [(await newKeyPair()).publicKey];
    const unknown = await hub.call("shop", "refund_order", params, {
      secretKey: (await newKeyPair()).secretKey,
      id: "call_unknown_1",
    });
    expect((await app.fetch(unknown)).status).toBe(401);
    expect(hub.requests("call-keys")).toHaveLength(2);

    vi.advanceTimersByTime(60_000);
    const later = await hub.call("shop", "refund_order", params, {
      secretKey: (await newKeyPair()).secretKey,
      id: "call_unknown_2",
    });
    expect((await app.fetch(later)).status).toBe(401);
    expect(hub.requests("call-keys")).toHaveLength(3);
  });

  it("answers 401 when the keys can't be fetched again", async () => {
    await app.connect();
    hub.answers.set("call-keys", { status: 503 });
    const other = await newKeyPair();

    const response = await app.fetch(
      await hub.call("shop", "refund_order", params, {
        secretKey: other.secretKey,
      }),
    );

    expect(response.status).toBe(401);
    expect(logger.warnings).toHaveLength(1);
  });
});

describe("step 5: JSON", () => {
  it("answers -32700 with a null id", async () => {
    const response = await app.fetch(await hub.signedRequest("shop", "{nope"));

    expect(response.status).toBe(200);
    expect(await json(response)).toEqual({
      jsonrpc: "2.0",
      id: null,
      error: { code: -32700, message: expect.any(String) as string },
    });
  });

  it("answers -32700 for bytes that aren't UTF-8", async () => {
    const response = await app.fetch(
      await hub.signedRequest("shop", Uint8Array.of(0x7b, 0xff, 0x7d)),
    );

    expect(await json(response)).toMatchObject({ error: { code: -32700 } });
  });
});

describe("step 6: a request", () => {
  it("answers -32600 with the problems and the id", async () => {
    const body = JSON.stringify({
      jsonrpc: "2.0",
      id: "call_1",
      method: "refund_order",
      params,
    });

    const response = await app.fetch(await hub.signedRequest("shop", body));

    expect(await json(response)).toEqual({
      jsonrpc: "2.0",
      id: "call_1",
      error: {
        code: -32600,
        message: expect.any(String) as string,
        data: {
          problems: expect.arrayContaining([
            expect.objectContaining({ code: "schema", at: "" }),
          ]) as unknown,
        },
      },
    });
  });

  it("answers -32600 with a null id when the id isn't a string", async () => {
    const body = JSON.stringify({ jsonrpc: "2.0", id: 7, method: "x" });

    const response = await app.fetch(await hub.signedRequest("shop", body));

    expect(await json(response)).toMatchObject({
      id: null,
      error: { code: -32600 },
    });
  });

  it("answers -32600 for a response", async () => {
    const body = JSON.stringify({
      jsonrpc: "2.0",
      id: "call_1",
      result: {},
    });

    const response = await app.fetch(await hub.signedRequest("shop", body));

    expect(await json(response)).toMatchObject({
      id: "call_1",
      error: { code: -32600, data: { problems: [{ at: "" }] } },
    });
  });
});

describe("step 7: replays", () => {
  it("answers 409 call_replayed for the same id and attempt", async () => {
    const first = await app.fetch(
      await hub.call("shop", "refund_order", params),
    );
    const again = await app.fetch(
      await hub.call("shop", "refund_order", params),
    );
    const retry = await app.fetch(
      await hub.call("shop", "refund_order", params, { attempt: 2 }),
    );

    expect(first.status).toBe(200);
    expect(again.status).toBe(409);
    expect(await json(again)).toMatchObject({ code: "call_replayed" });
    expect(retry.status).toBe(200);
  });

  it("forgets a call after 10 minutes", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    await app.fetch(await hub.call("shop", "refund_order", params));
    vi.advanceTimersByTime(10 * 60_000 + 1);

    const later = await app.fetch(
      await hub.call("shop", "refund_order", params),
    );

    expect(later.status).toBe(200);
  });

  it("doesn't count a call whose input was refused", async () => {
    const bad = await app.fetch(
      await hub.call("shop", "refund_order", { orderId: 1 }),
    );
    const good = await app.fetch(
      await hub.call("shop", "refund_order", params),
    );

    expect(await json(bad)).toMatchObject({ error: { code: -32602 } });
    expect(good.status).toBe(200);
  });
});

describe("step 8: the action", () => {
  it("answers -32601 for an action it doesn't have", async () => {
    const response = await app.fetch(
      await hub.call("shop", "cancel_order", {}),
    );

    expect(await json(response)).toMatchObject({
      id: "call_8f2k1",
      error: { code: -32601 },
    });
  });
});

describe("step 9: the input", () => {
  it("answers -32602 when the contract refuses it", async () => {
    const response = await app.fetch(
      await hub.call("shop", "refund_order", { orderId: 7 }),
    );

    expect(await json(response)).toMatchObject({
      error: {
        code: -32602,
        data: { problems: [{ code: "schema", at: "/orderId" }] },
      },
    });
    expect(logger.warnings).toEqual([]);
  });

  it("answers -32602 and warns when only the code's schema refuses it", async () => {
    const appWithStrictSchema = strictApp(hub);

    const response = await appWithStrictSchema.app.fetch(
      await hub.call("shop", "refund_order", { orderId: "ord_1" }),
    );

    expect(await json(response)).toMatchObject({
      error: {
        code: -32602,
        data: {
          problems: [{ code: "schema", at: "/reason", message: "required" }],
        },
      },
    });
    expect(appWithStrictSchema.logger.warnings).toEqual([
      {
        message: expect.stringContaining("contract") as string,
        details: {
          call: "call_8f2k1",
          action: "refund_order",
          problems: [{ at: "/reason", code: "schema" }],
        },
      },
    ]);
    appWithStrictSchema.app.close();
  });

  it("gives the handler the code schema's output and a Call", async () => {
    const seen: unknown[] = [];
    const { app: parsing } = strictApp(hub, (input, call) => {
      seen.push(input, call);
      return { refundId: "rf_2" };
    });

    await parsing.fetch(
      await hub.call(
        "shop",
        "refund_order",
        { orderId: "ord_1", reason: "late" },
        { attempt: 3, rule: "refund-on-cancel", event: "evt_9" },
      ),
    );

    expect(seen[0]).toEqual({ orderId: "ord_1", reason: "LATE" });
    expect(seen[1]).toMatchObject({
      id: "call_8f2k1",
      attempt: 3,
      rule: "refund-on-cancel",
      event: "evt_9",
    });
    expect((seen[1] as { signal: unknown }).signal).toBeInstanceOf(AbortSignal);
    parsing.close();
  });
});

describe("step 10: the handler", () => {
  it.each(validResponses())(
    "rebuilds calls/valid/$name",
    async ({ fixture, answer }) => {
      refund = answer;

      const response = await app.fetch(
        await hub.call("shop", "refund_order", params, { id: fixture.id }),
      );

      expect(response.status).toBe(200);
      expect(response.headers.get("content-type")).toBe("application/json");
      expect(await response.json()).toEqual(fixture);
    },
  );

  it("sends null for undefined", async () => {
    refund = () => undefined;

    const response = await app.fetch(
      await hub.call("shop", "refund_order", params),
    );

    expect(await json(response)).toEqual({
      jsonrpc: "2.0",
      id: "call_8f2k1",
      result: null,
    });
  });

  it("answers -32603 for a thrown Error, without its message, and logs it", async () => {
    const thrown = new Error("db password is hunter2");
    refund = () => {
      throw thrown;
    };

    const response = await app.fetch(
      await hub.call("shop", "refund_order", params, { attempt: 2 }),
    );
    const text = await response.text();

    expect(JSON.parse(text)).toMatchObject({ error: { code: -32603 } });
    expect(text).not.toContain("hunter2");
    expect(logger.errors).toEqual([
      {
        message: expect.any(String) as string,
        details: {
          call: "call_8f2k1",
          action: "refund_order",
          attempt: 2,
          error: thrown,
        },
      },
    ]);
  });

  it("refuses reserved ActionError codes with a RangeError", () => {
    expect(() => new ActionError(-32000, "reserved")).toThrow(RangeError);
    expect(() => new ActionError(-32768, "reserved")).toThrow(RangeError);
    expect(() => new ActionError(1.5, "fraction")).toThrow(RangeError);
    for (const code of [-32700, -32600, -32601, -32602, -32603, -31999, 4090]) {
      expect(new ActionError(code, "ok").code).toBe(code);
    }
  });
});

describe("step 11: the output", () => {
  it("sends an invalid output, with one warning and no body in any log", async () => {
    refund = () => ({ refundId: 42, secret: "card 4242" });

    const response = await app.fetch(
      await hub.call("shop", "refund_order", params),
    );

    expect(await json(response)).toMatchObject({
      result: { refundId: 42, secret: "card 4242" },
    });
    expect(logger.warnings).toEqual([
      {
        message: expect.stringContaining("output") as string,
        details: {
          call: "call_8f2k1",
          action: "refund_order",
          problems: [{ at: "/refundId", code: "schema" }],
        },
      },
    ]);
    expect(JSON.stringify(logger.warnings)).not.toContain("4242");
  });

  it("answers -32603 for a result it can't serialise", async () => {
    refund = () => ({ refundId: 1n });

    const response = await app.fetch(
      await hub.call("shop", "refund_order", params),
    );

    expect(await json(response)).toMatchObject({ error: { code: -32603 } });
    expect(logger.errors).toHaveLength(1);
  });

  it("answers -32603 for a result over 1 MiB", async () => {
    refund = () => ({ refundId: "x".repeat(maxBodyBytes) });

    const response = await app.fetch(
      await hub.call("shop", "refund_order", params),
    );

    expect(await json(response)).toMatchObject({ error: { code: -32603 } });
    expect(logger.errors).toHaveLength(1);
    expect(JSON.stringify(logger.errors)).not.toContain("xxxx");
  });
});

describe("the hub hanging up", () => {
  it("aborts call.signal", async () => {
    const controller = new AbortController();
    let signal: AbortSignal | undefined;
    refund = () =>
      new Promise((resolve) => {
        controller.abort();
        resolve({ refundId: "rf_1" });
      });
    const { app: watching } = strictApp(hub, (_input, call) => {
      signal = call.signal;
      return refund(_input);
    });

    await watching.fetch(
      await hub.call(
        "shop",
        "refund_order",
        { orderId: "o", reason: "r" },
        { signal: controller.signal },
      ),
    );

    expect(signal?.aborted).toBe(true);
    watching.close();
  });
});

describe("hub problems while connecting", () => {
  it("answers 503 for a revoked token", async () => {
    hub.answers.set("manifests", {
      status: 401,
      body: problem(401, "unauthenticated"),
    });

    const response = await app.fetch(
      await hub.call("shop", "refund_order", params),
    );

    expect(response.status).toBe(503);
  });
});

/** A shop app whose refund_order schema requires reason and upper-cases it. */
function strictApp(
  fake: FakeHub,
  handler: (input: unknown, call: Call) => unknown = () => ({
    refundId: "rf_1",
  }),
): { app: App; logger: RecordingLogger } {
  const logger = recordingLogger();
  const strict = koopla({
    name: "shop",
    manifest: shopManifest(),
    hub: fake.url,
    token: "kpl_test_token",
    logger,
  });
  strict.action(
    "refund_order",
    standard((value) => {
      const v = value as { orderId: string; reason?: string };
      return v.reason === undefined
        ? { issues: [{ message: "required", path: ["reason"] }] }
        : { value: { ...v, reason: v.reason.toUpperCase() } };
    }),
    handler,
  );
  strict.event("order.paid", anything());
  return { app: strict, logger };
}

function callBody(action: string, input: unknown, id = "call_8f2k1"): string {
  return JSON.stringify({
    jsonrpc: "2.0",
    id,
    method: action,
    params: input,
    meta: { attempt: 1 },
  });
}

/** A valid call of refund_order whose body is exactly size bytes. */
function callOfSize(size: number): string {
  const empty = callBody("refund_order", { orderId: "ord_1", reason: "" });
  return callBody("refund_order", {
    orderId: "ord_1",
    reason: "x".repeat(size - empty.length),
  });
}

/** A copy of a signed request with one header changed, or removed for null. */
function withHeader(
  request: Request,
  body: string,
  name: string,
  value: string | null,
): Request {
  const headers = new Headers(request.headers);
  if (value === null) headers.delete(name);
  else headers.set(name, value);
  return new Request(request.url, { method: "POST", headers, body });
}

/**
 * Each valid response fixture, and a handler that makes the SDK answer with
 * it (ADR-0011 §9): the SDK writes responses, so its tests rebuild them.
 */
function validResponses(): {
  name: string;
  fixture: { id: string } & Record<string, unknown>;
  answer: () => unknown;
}[] {
  const dir = join(
    dirname(
      createRequire(import.meta.url).resolve("@koopla/spec/package.json"),
    ),
    "fixtures/calls/valid",
  );
  return readdirSync(dir)
    .map((name) => ({
      name,
      fixture: JSON.parse(readFileSync(join(dir, name), "utf8")) as {
        id: string | null;
      } & Record<string, unknown>,
    }))
    .filter(({ fixture }) => !("method" in fixture) && fixture.id !== null)
    .map(({ name, fixture }) => {
      const error = fixture["error"] as
        { code: number; message: string; data?: unknown } | undefined;
      return {
        name,
        fixture: fixture as { id: string } & Record<string, unknown>,
        answer: error
          ? () => {
              throw new ActionError(error.code, error.message, error.data);
            }
          : () => fixture["result"],
      };
    });
}

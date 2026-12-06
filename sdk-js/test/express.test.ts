import express from "express";
import { createServer, request as httpRequest, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { expressHandler } from "../src/express.js";
import { BodyConsumedError, koopla, type App } from "../src/index.js";
import { maxBodyBytes } from "../src/serve.js";
import { anything, shopManifest } from "./support/app.js";
import { FakeHub } from "./support/hub.js";

let hub: FakeHub;
let app: App;
let server: Server | undefined;
let refund: (input: unknown, signal: AbortSignal) => unknown;

beforeEach(async () => {
  hub = await FakeHub.start();
  refund = () => ({ refundId: "rf_1" });
  app = withSignal();
});
afterEach(async () => {
  app.close();
  if (server) {
    server.closeAllConnections();
    await new Promise((resolve) => server?.close(resolve));
    server = undefined;
  }
  await hub.stop();
});

/** The shop app, with a refund_order handler that sees call.signal. */
function withSignal(): App {
  const made = koopla({
    name: "shop",
    manifest: shopManifest(),
    hub: hub.url,
    token: "kpl_t",
    logger: { warn: () => undefined, error: () => undefined },
  });
  made.action("refund_order", anything(), (input, call) =>
    refund(input, call.signal),
  );
  made.event("order.paid", anything());
  return made;
}

async function listen(
  handler: Parameters<typeof createServer>[1],
): Promise<string> {
  server = createServer(handler);
  await new Promise<void>((resolve) => server?.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return `http://127.0.0.1:${String(port)}/koopla`;
}

async function send(url: string, signed: Request): Promise<Response> {
  return fetch(url, {
    method: "POST",
    headers: signed.headers,
    body: await signed.arrayBuffer(),
  });
}

const params = { orderId: "ord_1" };

describe("expressHandler", () => {
  it("serves a signed call end to end in Express", async () => {
    const server = express();
    server.post("/koopla", expressHandler(app));
    const url = await listen(server);

    const response = await send(
      url,
      await hub.call("shop", "refund_order", params),
    );

    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("application/json");
    expect(await response.json()).toEqual({
      jsonrpc: "2.0",
      id: "call_8f2k1",
      result: { refundId: "rf_1" },
    });
  });

  it("serves a signed call with http.createServer", async () => {
    const url = await listen(expressHandler(app));

    const response = await send(
      url,
      await hub.call("shop", "refund_order", params),
    );

    expect(response.status).toBe(200);
  });

  it("passes the status and headers of every answer", async () => {
    const url = await listen(expressHandler(app));

    const response = await fetch(url);

    expect(response.status).toBe(405);
    expect(response.headers.get("allow")).toBe("POST");
  });

  it("calls next with BodyConsumedError after express.json()", async () => {
    let seen: unknown;
    const server = express();
    server.use(express.json());
    server.post("/koopla", expressHandler(app));
    server.use(
      (
        error: unknown,
        _req: express.Request,
        res: express.Response,
        // eslint-disable-next-line @typescript-eslint/no-unused-vars -- Express knows an error handler by its four parameters
        _next: express.NextFunction,
      ) => {
        seen = error;
        res.status(500).end();
      },
    );
    const url = await listen(server);

    const response = await send(
      url,
      await hub.call("shop", "refund_order", params),
    );

    expect(response.status).toBe(500);
    expect(seen).toBeInstanceOf(BodyConsumedError);
    expect(seen).toMatchObject({ code: "body_consumed" });
    expect((seen as Error).message).toContain("express.json()");
  });

  it("answers 500 for a consumed body without next", async () => {
    const handler = expressHandler(app);
    const url = await listen((req, res) => {
      req.on("data", () => undefined);
      req.on("end", () => {
        handler(req, res);
      });
    });

    const response = await send(
      url,
      await hub.call("shop", "refund_order", params),
    );

    expect(response.status).toBe(500);
  });

  it("takes 1 MiB, and answers 413 for one byte more", async () => {
    const url = await listen(expressHandler(app));
    const body = (size: number): string => {
      const call = (reason: string): string =>
        JSON.stringify({
          jsonrpc: "2.0",
          id: `call_${String(size)}`,
          method: "refund_order",
          params: { orderId: "o", reason },
          meta: { attempt: 1 },
        });
      return call("x".repeat(size - call("").length));
    };

    const fits = await send(
      url,
      await hub.signedRequest("shop", body(maxBodyBytes), {
        id: `call_${String(maxBodyBytes)}`,
      }),
    );
    const tooLarge = await send(
      url,
      await hub.signedRequest("shop", body(maxBodyBytes + 1), {
        id: `call_${String(maxBodyBytes + 1)}`,
      }),
    );

    expect(fits.status).toBe(200);
    expect(tooLarge.status).toBe(413);
  });

  it("aborts call.signal when the client hangs up", async () => {
    let started!: () => void;
    const running = new Promise<void>((resolve) => (started = resolve));
    const aborted = new Promise<boolean>((resolve) => {
      refund = (_input, signal) => {
        started();
        signal.addEventListener("abort", () => {
          resolve(true);
        });
        return new Promise(() => undefined);
      };
    });
    const url = await listen(expressHandler(app));
    const signed = await hub.call("shop", "refund_order", params);
    const body = Buffer.from(await signed.arrayBuffer());

    const client = httpRequest(url, {
      method: "POST",
      headers: Object.fromEntries(signed.headers),
    });
    client.on("error", () => undefined);
    client.end(body);
    await running;
    client.destroy();

    await expect(aborted).resolves.toBe(true);
  });
});

// @vitest-environment node
import { QueryClient } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../src/api/errors.js";
import { connectToHub } from "../src/live/live.js";

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("connectToHub", () => {
  it("refetches everything on each connection, and a topic on its invalidate message", async () => {
    const enc = new TextEncoder();
    let send: (s: string) => void = () => undefined;
    vi.stubGlobal("navigator", { onLine: true });
    vi.stubGlobal("window", {
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(() =>
        Promise.resolve(
          new Response(
            new ReadableStream<Uint8Array>({
              start(c) {
                send = (s) => {
                  c.enqueue(enc.encode(s));
                };
              },
            }),
          ),
        ),
      ),
    );
    const client = new QueryClient();
    const invalidate = vi
      .spyOn(client, "invalidateQueries")
      .mockResolvedValue();
    const conn = connectToHub(client);
    conn.start();
    await vi.waitFor(() => {
      expect(fetch).toHaveBeenCalledOnce();
    });

    const hub = {
      name: "h",
      version: "dev",
      health: { status: "ok", checks: [] },
    };
    send(`data: ${JSON.stringify({ type: "hub", hub })}\n\n`);
    await vi.waitFor(() => {
      expect(invalidate).toHaveBeenCalledWith();
    });
    send(`data: ${JSON.stringify({ type: "hub", hub })}\n\n`);
    send('data: {"type":"invalidate","topics":["apps"]}\n\n');
    await vi.waitFor(() => {
      expect(invalidate).toHaveBeenCalledWith({ queryKey: ["apps"] });
    });
    expect(invalidate).toHaveBeenCalledTimes(2); // a later hub message refetches nothing
    conn.stop();
  });
});

describe("an API 401", () => {
  it("signs the dashboard out; a 403 doesn't", async () => {
    vi.stubGlobal("navigator", { onLine: true });
    vi.stubGlobal("window", {
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    });
    // The stream never answers; the queries get the status under test.
    vi.stubGlobal(
      "fetch",
      vi.fn(() => new Promise<Response>(() => undefined)),
    );
    const client = new QueryClient();
    const conn = connectToHub(client);
    conn.start();
    const fail = (status: number) =>
      client
        .query({
          queryKey: ["apps", String(status)],
          retry: false,
          queryFn: () => Promise.reject(new ApiError(status, undefined)),
        })
        .catch(() => undefined);

    await fail(403);
    expect(conn.getStatus().phase).toBe("connecting");
    await fail(401);
    expect(conn.getStatus().phase).toBe("signedOut");
    conn.stop();
  });

  it("from a mutation signs out too", async () => {
    vi.stubGlobal("navigator", { onLine: true });
    vi.stubGlobal("window", {
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(() => new Promise<Response>(() => undefined)),
    );
    const client = new QueryClient();
    const conn = connectToHub(client);
    conn.start();
    await client
      .getMutationCache()
      .build(client, {
        mutationFn: () => Promise.reject(new ApiError(401, undefined)),
      })
      .execute(undefined)
      .catch(() => undefined);
    expect(conn.getStatus().phase).toBe("signedOut");
    conn.stop();
  });
});

// @vitest-environment node
import { QueryClient } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";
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

import { afterEach, describe, expect, it, vi } from "vitest";
import { createSession, getJSON } from "../src/api/client.js";
import { ApiError, NetworkError } from "../src/api/errors.js";
import { newQueryClient } from "../src/api/queries.js";

afterEach(() => {
  vi.unstubAllGlobals();
});

const problem = {
  type: "https://koopla.dev/docs/errors/app-not-found",
  title: "App not found",
  status: 404,
  detail: 'No app with the id "x".',
  code: "app_not_found",
};

describe("getJSON", () => {
  it("returns the body", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(() => Promise.resolve(Response.json({ apps: [] }))),
    );
    await expect(getJSON("/api/v1/apps")).resolves.toEqual({ apps: [] });
  });

  it("turns a problem into an ApiError with its code", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(() =>
        Promise.resolve(
          new Response(JSON.stringify(problem), {
            status: 404,
            headers: { "Content-Type": "application/problem+json" },
          }),
        ),
      ),
    );
    const err = await getJSON("/api/v1/apps/x").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect(err).toMatchObject({
      status: 404,
      code: "app_not_found",
      message: problem.detail,
    });
  });

  it("turns a failed request into a NetworkError", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(() => Promise.reject(new TypeError("Failed to fetch"))),
    );
    await expect(getJSON("/api/v1/apps")).rejects.toBeInstanceOf(NetworkError);
  });
});

describe("the query client", () => {
  const retry = newQueryClient().getDefaultOptions().queries?.retry as (
    n: number,
    e: unknown,
  ) => boolean;

  it("retries a 5xx or network error once, and never a 4xx", () => {
    expect(retry(0, new ApiError(503, undefined))).toBe(true);
    expect(retry(0, new NetworkError(undefined))).toBe(true);
    expect(retry(1, new NetworkError(undefined))).toBe(false);
    expect(retry(0, new ApiError(404, undefined))).toBe(false);
  });

  it("keeps data until the stream says it changed", () => {
    expect(newQueryClient().getDefaultOptions().queries).toMatchObject({
      staleTime: Infinity,
      refetchOnWindowFocus: false,
      refetchOnReconnect: false,
    });
  });
});

describe("createSession", () => {
  it("posts the operator token as a bearer and resolves on 204", async () => {
    const fetch = vi.fn<
      (path: string, init?: RequestInit) => Promise<Response>
    >(() => Promise.resolve(new Response(null, { status: 204 })));
    vi.stubGlobal("fetch", fetch);
    await expect(createSession("kpl_op_x")).resolves.toBeUndefined();
    expect(fetch).toHaveBeenCalledOnce();
    const [path, init] = fetch.mock.calls[0] ?? [];
    expect(path).toBe("/api/v1/session");
    expect(init?.method).toBe("POST");
    expect(new Headers(init?.headers).get("Authorization")).toBe(
      "Bearer kpl_op_x",
    );
  });

  it("turns a refusal into an ApiError with its code", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(() =>
        Promise.resolve(
          new Response(
            JSON.stringify({
              title: "x",
              status: 401,
              code: "unauthenticated",
            }),
            {
              status: 401,
              headers: { "Content-Type": "application/problem+json" },
            },
          ),
        ),
      ),
    );
    const err = await createSession("kpl_op_x").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect(err).toMatchObject({ status: 401, code: "unauthenticated" });
  });

  it("turns no answer into a NetworkError", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(() => Promise.reject(new TypeError("Failed to fetch"))),
    );
    await expect(createSession("kpl_op_x")).rejects.toBeInstanceOf(
      NetworkError,
    );
  });
});

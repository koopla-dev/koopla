import { afterEach, describe, expect, it, vi } from "vitest";
import { getJSON } from "../src/api/client.js";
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

import { ActionError } from "@koopla/sdk";
import { describe, expect, it } from "vitest";
import { buildRequest } from "../src/request.js";
import type { Route } from "../src/translate.js";

const route = (over: Partial<Route> = {}): Route => ({
  operation: "GET /items/{id}",
  method: "GET",
  path: "/items/{id}",
  parameters: [
    { name: "id", in: "path", array: false },
    { name: "tag", in: "query", array: true },
    { name: "limit", in: "query", array: false },
  ],
  body: false,
  idempotent: true,
  timeoutMs: undefined,
  ...over,
});

const server = "https://api.example.com/v1";

describe("buildRequest", () => {
  it("joins the server and the path, and sends what the config says", () => {
    const request = buildRequest(route(), { id: "a1" }, server, {
      Authorization: "Bearer t",
    });
    expect(request).toEqual({
      url: "https://api.example.com/v1/items/a1",
      method: "GET",
      headers: { Authorization: "Bearer t", Accept: "application/json" },
      body: undefined,
      redirect: "manual",
    });
  });

  it("does not double a slash at the end of the server", () => {
    expect(buildRequest(route(), { id: "a" }, `${server}//`, {}).url).toBe(
      "https://api.example.com/v1/items/a",
    );
  });

  it.each([
    ["a/b", "a%2Fb"],
    ["a b", "a%20b"],
    ["a?x=1#y", "a%3Fx%3D1%23y"],
    ["ü", "%C3%BC"],
    ["%2e%2e", "%252e%252e"],
    [7, "7"],
  ])("percent-encodes the path parameter %j", (id, encoded) => {
    expect(buildRequest(route(), { id }, server, {}).url).toBe(
      `https://api.example.com/v1/items/${encoded}`,
    );
  });

  it.each([".", ".."])(
    "answers -32602 for the path parameter %j, before sending anything",
    (id) => {
      try {
        buildRequest(route(), { id }, server, {});
        expect.unreachable();
      } catch (error) {
        expect(error).toBeInstanceOf(ActionError);
        expect((error as ActionError).code).toBe(-32602);
      }
    },
  );

  it("sends each query parameter that is present, a list as repeated keys", () => {
    const request = buildRequest(
      route(),
      { id: "a", tag: ["x y", "z&w"], limit: 10 },
      server,
      {},
    );
    expect(request.url).toBe(
      "https://api.example.com/v1/items/a?tag=x%20y&tag=z%26w&limit=10",
    );
  });

  it("leaves out a query parameter that is absent or null", () => {
    expect(
      buildRequest(route(), { id: "a", limit: null }, server, {}).url,
    ).toBe("https://api.example.com/v1/items/a");
  });

  it("writes booleans as text, and a list in the path with commas", () => {
    const listed = route({
      path: "/items/{id}",
      parameters: [{ name: "id", in: "path", array: true }],
    });
    expect(buildRequest(listed, { id: ["a", "b/c"] }, server, {}).url).toBe(
      "https://api.example.com/v1/items/a,b%2Fc",
    );
    const flag = route({
      path: "/x",
      parameters: [{ name: "all", in: "query", array: false }],
    });
    expect(buildRequest(flag, { all: true }, server, {}).url).toBe(
      "https://api.example.com/v1/x?all=true",
    );
  });

  it("sends the input's body as JSON", () => {
    const post = route({
      method: "POST",
      path: "/invoices",
      parameters: [],
      body: true,
    });
    const request = buildRequest(
      post,
      { body: { billTo: "a@b.co", amount: 12.5 } },
      server,
      { "X-Api-Key": "k" },
    );
    expect(request.body).toBe('{"billTo":"a@b.co","amount":12.5}');
    expect(request.headers).toEqual({
      "X-Api-Key": "k",
      Accept: "application/json",
      "Content-Type": "application/json",
    });
  });

  it("sends no body for an optional body that is absent", () => {
    const post = route({
      method: "POST",
      path: "/jobs",
      parameters: [],
      body: true,
    });
    const request = buildRequest(post, {}, server, {});
    expect(request.body).toBeUndefined();
    expect(request.headers).not.toHaveProperty("Content-Type");
  });

  it("never follows a redirect", () => {
    expect(buildRequest(route(), { id: "a" }, server, {}).redirect).toBe(
      "manual",
    );
  });
});

// How finders name things (ADR-0014 §2) and which routes a first run
// suggests (spec cli-init §2).
import { describe, expect, it } from "vitest";
import {
  numbered,
  routeName,
  routeSuggested,
  singular,
  snakeCase,
  type Method,
  type Segment,
} from "../../src/manifest/finders/names.js";

/** "/api/orders/[id]/refund" → segments. */
function path(text: string): Segment[] {
  return text
    .split("/")
    .filter((part) => part !== "")
    .map((part) => {
      const param = /^\[(\.\.\.)?(\w+)\]$|^:(\w+)$/u.exec(part);
      if (param === null) return { kind: "static", text: part };
      return {
        kind: "param",
        name: param[2] ?? param[3] ?? "",
        rest: param[1] !== undefined,
      };
    });
}

describe("names", () => {
  it.each([
    ["createDiscount", "create_discount"],
    ["order-items", "order_items"],
    ["HTTPRequest", "http_request"],
    ["v2Orders", "v2_orders"],
    ["_private", "private"],
  ])("snakeCase(%s) is %s", (text, name) => {
    expect(snakeCase(text)).toBe(name);
  });

  it.each([
    ["orders", "order"],
    ["categories", "category"],
    ["boxes", "box"],
    ["addresses", "address"],
    ["status", "status"],
    ["health", "health"],
  ])("singular(%s) is %s", (word, one) => {
    expect(singular(word)).toBe(one);
  });

  it.each([
    ["GET", "/api/orders", "list_orders", false],
    ["POST", "/api/orders", "create_order", true],
    ["GET", "/api/orders/[id]", "get_order", true],
    ["PUT", "/api/orders/[id]", "update_order", true],
    ["PATCH", "/orders/:id", "update_order", true],
    ["DELETE", "/api/orders/[id]", "delete_order", false],
    ["POST", "/api/orders/[id]/refund", "refund_order", true],
    ["POST", "/api/orders/[id]", "post_orders", true],
    ["GET", "/api", "get", false],
    ["GET", "/api/docs/[...slug]", "get_doc", true],
  ] as const)(
    "%s %s is %s, suggested: %s",
    (method: Method, route, name, suggested) => {
      expect(routeName(method, path(route))).toBe(name);
      expect(routeSuggested(method, path(route))).toBe(suggested);
    },
  );

  it("numbers later candidates with a name already taken", () => {
    expect(
      numbered([{ name: "a" }, { name: "b" }, { name: "a" }, { name: "a" }]),
    ).toEqual([{ name: "a" }, { name: "b" }, { name: "a_2" }, { name: "a_3" }]);
  });
});

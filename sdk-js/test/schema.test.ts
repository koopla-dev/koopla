import type { StandardSchemaV1 } from "@standard-schema/spec";
import { describe, expect, expectTypeOf, it } from "vitest";
import { z } from "zod";
import { koopla, type Call, type EventReceipt } from "../src/index.js";
import { isStandardSchema, issueProblems, parse } from "../src/schema.js";
import { standard } from "./support/app.js";

describe("parse", () => {
  it("returns a synchronous schema's output", async () => {
    const schema = standard((value) => ({ value: { wrapped: value } }));

    await expect(parse(schema, 1)).resolves.toEqual({
      ok: true,
      value: { wrapped: 1 },
    });
  });

  it("awaits an asynchronous schema", async () => {
    const schema = standard((value) =>
      Promise.resolve({ value: String(value) }),
    );

    await expect(parse(schema, 2)).resolves.toEqual({ ok: true, value: "2" });
  });

  it("turns issues into problems", async () => {
    const schema = standard(() =>
      Promise.resolve({ issues: [{ message: "too small", path: ["n"] }] }),
    );

    await expect(parse(schema, { n: 0 })).resolves.toEqual({
      ok: false,
      problems: [{ code: "schema", at: "/n", message: "too small" }],
    });
  });
});

describe("issueProblems", () => {
  it("builds a JSON Pointer from nested, numeric and escaped paths", () => {
    const issues: StandardSchemaV1.Issue[] = [
      { message: "no path" },
      { message: "nested", path: ["order", "lines", 0, "sku"] },
      {
        message: "segments",
        path: [{ key: "a/b" }, { key: "c~d" }, { key: 3 }],
      },
    ];

    expect(issueProblems(issues)).toEqual([
      { code: "schema", at: "", message: "no path" },
      { code: "schema", at: "/order/lines/0/sku", message: "nested" },
      { code: "schema", at: "/a~1b/c~0d/3", message: "segments" },
    ]);
  });
});

describe("isStandardSchema", () => {
  it("knows a Standard Schema by its ~standard member", () => {
    expect(isStandardSchema(z.string())).toBe(true);
    expect(isStandardSchema(standard((value) => ({ value })))).toBe(true);
    expect(isStandardSchema({ type: "object" })).toBe(false);
    expect(isStandardSchema(null)).toBe(false);
    expect(isStandardSchema({ "~standard": { version: 2 } })).toBe(false);
  });
});

describe("a Zod 4 schema", () => {
  const RefundInput = z.object({
    orderId: z.string(),
    cents: z.string().transform((s) => Number(s)),
  });

  it("parses with its transforms, and reports its issues", async () => {
    await expect(
      parse(RefundInput, { orderId: "o1", cents: "250" }),
    ).resolves.toEqual({ ok: true, value: { orderId: "o1", cents: 250 } });

    const failed = await parse(RefundInput, { orderId: 7, cents: "1" });

    expect(failed).toMatchObject({
      ok: false,
      problems: [{ code: "schema", at: "/orderId" }],
    });
  });

  it("types the handler's input and the event's payload", () => {
    const app = koopla({ name: "shop", manifest: {} });
    app.action("refund_order", RefundInput, (input, call) => {
      expectTypeOf(input).toEqualTypeOf<{ orderId: string; cents: number }>();
      expectTypeOf(call).toEqualTypeOf<Call>();
      return null;
    });
    const orderPaid = app.event(
      "order.paid",
      z.object({ total: z.number().default(0) }),
    );

    expect(orderPaid.name).toBe("order.paid");
    type Publish = typeof orderPaid.publish;
    expectTypeOf<Parameters<Publish>[0]>().toEqualTypeOf<{
      total?: number | undefined;
    }>();
    expectTypeOf<ReturnType<Publish>>().toEqualTypeOf<Promise<EventReceipt>>();
  });
});

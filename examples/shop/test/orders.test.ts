import { describe, expect, it } from "vitest";
import { FIRST_ORDER, orderPaidPayload, orders } from "../src/orders";
import { OrderPaid } from "../src/schemas";

describe("the test orders", () => {
  it("start with the order the end-to-end test pays, unpaid", () => {
    const first = [...orders.values()][0];

    expect(first?.id).toBe(FIRST_ORDER);
    expect(first?.paidEvent).toBeUndefined();
  });

  it.each([...orders.values()])(
    "publish a payload that passes order.paid's schema: $id",
    (order) => {
      expect(OrderPaid.safeParse(orderPaidPayload(order)).success).toBe(true);
    },
  );

  it("map to what the rule reads: customer.email, total and currency", () => {
    const order = orders.get(FIRST_ORDER);
    if (order === undefined) throw new Error("no first order");

    expect(orderPaidPayload(order)).toEqual({
      order: { id: FIRST_ORDER },
      customer: { email: order.customer.email },
      total: order.total,
      currency: order.currency,
    });
  });
});

import { HubUnreachableError, type EventReceipt } from "@koopla/sdk";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { POST } from "../app/orders/[id]/pay/route";
import { orderPaid } from "../src/koopla";
import { orders } from "../src/orders";

const receipt: EventReceipt = {
  id: "evt_01M97R843S40ZX65J01PWDKST3",
  receivedAt: "2026-12-07T09:00:00.000Z",
};

function pay(id: string): Promise<Response> {
  return POST(
    new Request(`http://shop.test/orders/${id}/pay`, { method: "POST" }),
    {
      params: Promise.resolve({ id }),
    },
  );
}

beforeEach(() => {
  // The route logs a failed publish.
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("POST /orders/{id}/pay", () => {
  it("publishes order.paid once when Pay is pressed twice before the hub answers", async () => {
    let answer: (value: EventReceipt) => void = () => undefined;
    const publish = vi.spyOn(orderPaid, "publish").mockReturnValue(
      new Promise((resolve) => {
        answer = resolve;
      }),
    );

    const first = pay("ord_1002");
    const second = await pay("ord_1002");
    answer(receipt);

    expect(publish).toHaveBeenCalledTimes(1);
    expect(second.status).toBe(303);
    expect(second.headers.get("Location")).toBe("/");
    expect((await first).headers.get("Location")).toBe(
      `/?paid=ord_1002&event=${receipt.id}`,
    );
  });

  it("lets the order be paid again after a publish fails", async () => {
    const publish = vi
      .spyOn(orderPaid, "publish")
      .mockRejectedValueOnce(
        new HubUnreachableError("http://hub.test", undefined, "unreachable"),
      )
      .mockResolvedValueOnce(receipt);

    const failed = await pay("ord_1003");
    const retried = await pay("ord_1003");

    expect(failed.headers.get("Location")).toBe(
      "/?failed=ord_1003&reason=hub_unreachable",
    );
    expect(retried.headers.get("Location")).toBe(
      `/?paid=ord_1003&event=${receipt.id}`,
    );
    expect(publish).toHaveBeenCalledTimes(2);
    expect(orders.get("ord_1003")?.paidEvent).toBe(receipt.id);
  });

  it("answers 404 for an unknown order", async () => {
    expect((await pay("ord_0000")).status).toBe(404);
  });
});

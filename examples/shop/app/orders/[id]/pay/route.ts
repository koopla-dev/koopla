// What the Pay button's form sends. It publishes order.paid, then sends the
// browser back to the orders with the outcome in the address (ADR-0018 §3).
import { KooplaError } from "@koopla/sdk";
import { orderPaid } from "../../../../src/koopla";
import { orderPaidPayload, orders } from "../../../../src/orders";

export async function POST(
  _request: Request,
  { params }: { params: Promise<{ id: string }> },
): Promise<Response> {
  const { id } = await params;
  const order = orders.get(id);
  if (order === undefined) {
    return new Response(`There is no order ${id}.`, { status: 404 });
  }
  // Paid, or being paid by an earlier press of Pay: publish nothing, so one
  // order sends one event. The SDK's publish takes no idempotency key.
  if (order.paidEvent !== undefined || order.paying === true) {
    return seeOther("/");
  }
  order.paying = true;
  try {
    const receipt = await orderPaid.publish(orderPaidPayload(order));
    order.paidEvent = receipt.id;
    return seeOther(
      `/?${new URLSearchParams({ paid: id, event: receipt.id })}`,
    );
  } catch (error) {
    if (!(error instanceof KooplaError)) {
      throw error;
    }
    // The order stays unpaid, so it can be paid again once the hub is
    // running and the shop is paired. A real shop records the payment
    // anyway and keeps the event in an outbox.
    console.error(`order.paid for ${id} wasn't published: ${error.message}`);
    return seeOther(
      `/?${new URLSearchParams({ failed: id, reason: error.code })}`,
    );
  } finally {
    order.paying = false;
  }
}

function seeOther(location: string): Response {
  return new Response(null, { status: 303, headers: { Location: location } });
}
